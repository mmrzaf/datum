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
  usage?: { promptTokens?: number; completionTokens?: number }
}

export interface AiProvider {
  readonly name: string
  readonly model: string
  readonly embeddingModel: string | null
  chat(request: ChatRequest): Promise<ChatResponse>
  embed(texts: readonly string[]): Promise<number[][]>
  probe(): Promise<boolean>
}

export class AiProviderError extends Error {
  readonly code: string
  readonly status: number | undefined
  constructor(code: string, message: string, options?: { status?: number; cause?: unknown }) {
    super(message)
    this.name = 'AiProviderError'
    this.code = code
    this.status = options?.status
    if (options?.cause) this.cause = options.cause
  }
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
          'AI_UNAVAILABLE',
          `The model endpoint returned ${response.status}: ${text.slice(0, 500)}`,
          { status: response.status },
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
