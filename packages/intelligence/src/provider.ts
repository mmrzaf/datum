/**
 * Ceiling on one structured reply. A reasoning model spends this on hidden thinking as well as the
 * answer: hard notes have taken 10–19k tokens of thought before a 1–2k token extraction, so a
 * smaller ceiling cuts off exactly the readings that most need care. Only what is used is spent.
 */
export const REPLY_TOKEN_LIMIT = 32_768

export interface AiConfig {
  provider: 'none' | 'openai'
  baseUrl: string
  apiKey?: string
  headers?: Record<string, string>
  model: string
  embeddingModel?: string
  timeoutMs: number
  temperature: number
  maxOutputTokens?: number
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null
  tool_calls?: ToolCall[]
  tool_call_id?: string
}

export interface ToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface ToolDefinition {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

export interface ChatRequest {
  messages: ChatMessage[]
  tools?: ToolDefinition[]
  temperature?: number
  responseFormat?: 'json' | { type: 'json_schema'; name: string; schema: Record<string, unknown> }
  maxOutputTokens?: number
  signal?: AbortSignal
}

export interface ChatResponse {
  content: string
  toolCalls: ToolCall[]
  /** `length` when the answer was cut off at the output budget, which includes a reasoning model's hidden thinking. */
  finishReason?: string
  usage?: { promptTokens?: number; completionTokens?: number }
}

export interface AiProvider {
  readonly name: string
  readonly model: string
  readonly embeddingModel: string | null
  chat(request: ChatRequest): Promise<ChatResponse>
  /** Yields answer text as it is written and returns the complete response. */
  chatStream?(request: ChatRequest): AsyncGenerator<string, ChatResponse>
  embed(texts: readonly string[]): Promise<number[][]>
  probe(): Promise<boolean>
}

export class AiProviderError extends Error {
  readonly code: string
  readonly status: number | undefined
  /** When the endpoint said to come back. */
  readonly retryAt: Date | undefined
  constructor(
    code: string,
    message: string,
    options?: { status?: number; cause?: unknown; retryAt?: Date | undefined },
  ) {
    super(message)
    this.name = 'AiProviderError'
    this.code = code
    this.status = options?.status
    this.retryAt = options?.retryAt
    if (options?.cause) this.cause = options.cause
  }
}

/**
 * The model is out, not the request wrong: it cannot be reached, or its allowance is used up. The
 * same request will do once it is back, so whatever asked can wait instead of failing.
 */
export function isModelOut(code: string | undefined): boolean {
  return code === 'AI_UNAVAILABLE' || code === 'AI_LIMIT'
}

function refusalCode(status: number): string {
  if (status === 429 || status === 402) return 'AI_LIMIT'
  // The endpoint is there and does not accept this request; asking again changes nothing.
  if (status === 400 || status === 413 || status === 422) return 'AI_REFUSED'
  // The key, the address or the model's name is wrong. Waiting does not put that right; the owner does.
  if (status === 401 || status === 403 || status === 404) return 'AI_SETUP'
  // It broke on this request. Another may well do, so nothing else has to wait for this one.
  return status === 500 ? 'AI_FAILED' : 'AI_UNAVAILABLE'
}

/** `Retry-After` is a number of seconds or a date. */
function retryAt(response: Response): Date | undefined {
  const header = response.headers.get('retry-after')?.trim()
  if (!header) return undefined
  const at = /^\d+$/.test(header) ? Date.now() + Number(header) * 1_000 : Date.parse(header)
  return Number.isFinite(at) ? new Date(at) : undefined
}

interface OpenAiConfig extends AiConfig {}

export class OpenAiCompatibleProvider implements AiProvider {
  readonly name = 'openai-compatible'
  readonly model: string
  readonly embeddingModel: string | null
  private readonly config: OpenAiConfig

  constructor(config: OpenAiConfig) {
    this.config = config
    this.model = config.model
    this.embeddingModel = config.embeddingModel ?? null
  }

  private headers(): Record<string, string> {
    return {
      ...(this.config.headers ?? {}),
      'content-type': 'application/json',
      ...(this.config.apiKey ? { authorization: `Bearer ${this.config.apiKey}` } : {}),
    }
  }

  private async fetchWithTimeout(
    path: string,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<Response> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs)
    try {
      const response = await fetch(`${this.config.baseUrl.replace(/\/+$/, '')}${path}`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
      })
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        throw new AiProviderError(
          refusalCode(response.status),
          `The model endpoint returned ${response.status}: ${text.slice(0, 500)}`,
          { status: response.status, retryAt: retryAt(response) },
        )
      }
      return response
    } catch (error) {
      if (error instanceof AiProviderError) throw error
      if (error instanceof Error && error.name === 'AbortError') {
        if (signal?.aborted) {
          throw new AiProviderError('AI_CANCELLED', 'The model request was cancelled')
        }
        throw new AiProviderError('AI_TIMEOUT', 'The model request timed out')
      }
      throw new AiProviderError(
        'AI_UNAVAILABLE',
        `Could not reach the model endpoint: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    } finally {
      clearTimeout(timer)
    }
  }

  private async readJson<T>(response: Response): Promise<T> {
    let timer: NodeJS.Timeout | undefined
    try {
      const result = await Promise.race([
        response.json() as Promise<T>,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => {
            void response.body?.cancel().catch(() => undefined)
            reject(new AiProviderError('AI_TIMEOUT', 'The model response body timed out'))
          }, this.config.timeoutMs)
        }),
      ])
      return result
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const body: Record<string, unknown> = {
      model: this.config.model,
      messages: request.messages,
      temperature: request.temperature ?? this.config.temperature,
      stream: false,
    }
    if (request.tools?.length) {
      body.tools = request.tools
      body.tool_choice = 'auto'
    }
    if (request.maxOutputTokens ?? this.config.maxOutputTokens) {
      body.max_tokens = request.maxOutputTokens ?? this.config.maxOutputTokens
    }
    if (request.responseFormat === 'json') {
      body.response_format = { type: 'json_object' }
    } else if (request.responseFormat && request.responseFormat.type === 'json_schema') {
      body.response_format = {
        type: 'json_schema',
        json_schema: {
          name: request.responseFormat.name,
          schema: request.responseFormat.schema,
          strict: true,
        },
      }
    }
    let response: Response
    try {
      response = await this.fetchWithTimeout('/chat/completions', body, request.signal)
    } catch (error) {
      if (
        request.responseFormat &&
        error instanceof AiProviderError &&
        (error.status === 400 || error.status === 422)
      ) {
        delete body.response_format
        response = await this.fetchWithTimeout('/chat/completions', body, request.signal)
      } else {
        throw error
      }
    }
    return this.readChatResponse(response)
  }

  private async readChatResponse(response: Response): Promise<ChatResponse> {
    const payload = await this.readJson<{
      choices?: Array<{
        message?: {
          content?: string | null
          tool_calls?: Array<{
            id?: string
            type?: string
            function?: { name?: string; arguments?: unknown }
          }>
        }
        finish_reason?: string
      }>
      usage?: { prompt_tokens?: number; completion_tokens?: number }
    }>(response)
    const finishReason = payload.choices?.[0]?.finish_reason
    const choice = payload.choices?.[0]?.message
    if (!choice) {
      throw new AiProviderError('AI_INVALID_OUTPUT', 'The model returned no message')
    }
    const toolCalls: ToolCall[] = (choice.tool_calls ?? [])
      .filter((call) => call.function?.name)
      .map((call, index) => ({
        id: call.id ?? `call_${index}`,
        type: 'function' as const,
        function: {
          name: call.function?.name ?? '',
          arguments:
            typeof call.function?.arguments === 'string'
              ? call.function.arguments
              : JSON.stringify(call.function?.arguments ?? {}),
        },
      }))
    return {
      content: choice.content ?? '',
      toolCalls,
      ...(finishReason ? { finishReason } : {}),
      ...(payload.usage
        ? {
            usage: {
              ...(payload.usage.prompt_tokens !== undefined
                ? { promptTokens: payload.usage.prompt_tokens }
                : {}),
              ...(payload.usage.completion_tokens !== undefined
                ? { completionTokens: payload.usage.completion_tokens }
                : {}),
            },
          }
        : {}),
    }
  }

  async *chatStream(request: ChatRequest): AsyncGenerator<string, ChatResponse> {
    const body: Record<string, unknown> = {
      model: this.config.model,
      messages: request.messages,
      temperature: request.temperature ?? this.config.temperature,
      stream: true,
    }
    if (request.tools?.length) {
      body.tools = request.tools
      body.tool_choice = 'auto'
    }
    if (request.maxOutputTokens ?? this.config.maxOutputTokens) {
      body.max_tokens = request.maxOutputTokens ?? this.config.maxOutputTokens
    }
    const response = await this.fetchWithTimeout('/chat/completions', body, request.signal)
    // Some endpoints ignore the request to stream and answer in one piece.
    if (!response.headers.get('content-type')?.includes('text/event-stream')) {
      const whole = await this.readChatResponse(response)
      if (whole.content) yield whole.content
      return whole
    }
    const reader = response.body?.getReader()
    if (!reader) throw new AiProviderError('AI_INVALID_OUTPUT', 'The model sent no stream')
    const decoder = new TextDecoder()
    const calls = new Map<number, { id: string; name: string; arguments: string }>()
    let content = ''
    let buffer = ''
    let finishReason: string | undefined
    let finished = false
    const idle = () =>
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void reader.cancel().catch(() => undefined)
          reject(new AiProviderError('AI_TIMEOUT', 'The model stopped responding'))
        }, this.config.timeoutMs)
      })
    let timer: NodeJS.Timeout | undefined
    try {
      while (!finished) {
        const chunk = await Promise.race([reader.read(), idle()])
        if (timer) clearTimeout(timer)
        if (chunk.done) break
        buffer += decoder.decode(chunk.value, { stream: true })
        let newline = buffer.indexOf('\n')
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim()
          buffer = buffer.slice(newline + 1)
          newline = buffer.indexOf('\n')
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (data === '[DONE]') {
            finished = true
            break
          }
          let event: {
            choices?: Array<{
              delta?: {
                content?: string | null
                tool_calls?: Array<{
                  index?: number
                  id?: string
                  function?: { name?: string; arguments?: string }
                }>
              }
              finish_reason?: string | null
            }>
          }
          try {
            event = JSON.parse(data)
          } catch {
            continue
          }
          finishReason = event.choices?.[0]?.finish_reason ?? finishReason
          const delta = event.choices?.[0]?.delta
          if (delta?.content) {
            content += delta.content
            yield delta.content
          }
          for (const call of delta?.tool_calls ?? []) {
            const slot = calls.get(call.index ?? 0) ?? { id: '', name: '', arguments: '' }
            if (call.id) slot.id = call.id
            if (call.function?.name) slot.name += call.function.name
            if (call.function?.arguments) slot.arguments += call.function.arguments
            calls.set(call.index ?? 0, slot)
          }
        }
      }
    } finally {
      if (timer) clearTimeout(timer)
      void reader.cancel().catch(() => undefined)
    }
    const toolCalls: ToolCall[] = [...calls.entries()]
      .sort((a, b) => a[0] - b[0])
      .filter(([, call]) => call.name)
      .map(([index, call]) => ({
        id: call.id || `call_${index}`,
        type: 'function' as const,
        function: { name: call.name, arguments: call.arguments || '{}' },
      }))
    return { content, toolCalls, ...(finishReason ? { finishReason } : {}) }
  }

  async embed(texts: readonly string[]): Promise<number[][]> {
    if (!this.embeddingModel) return []
    if (texts.length === 0) return []
    const body = {
      model: this.embeddingModel,
      input: texts,
    }
    const response = await this.fetchWithTimeout('/embeddings', body)
    const payload = await this.readJson<{
      data?: Array<{ embedding?: number[]; index?: number }>
    }>(response)
    const data = payload.data ?? []
    const result: number[][] = texts.map(() => [])
    for (let i = 0; i < data.length; i += 1) {
      const item = data[i]
      if (item?.embedding) result[item.index ?? i] = item.embedding
    }
    return result
  }

  async probe(): Promise<boolean> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.min(this.config.timeoutMs, 5_000))
    try {
      const response = await fetch(`${this.config.baseUrl.replace(/\/+$/, '')}/models`, {
        headers: this.headers(),
        signal: controller.signal,
      })
      return response.ok
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  }
}

export function createProvider(config: AiConfig): AiProvider | null {
  if (config.provider === 'none' || !config.model) return null
  return new OpenAiCompatibleProvider(config)
}
