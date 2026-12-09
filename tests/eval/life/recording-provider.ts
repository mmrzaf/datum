import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { AiProvider, ChatRequest, ChatResponse } from '@datum/intelligence'

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g

export interface CallRecord {
  label: string
  kind: 'chat' | 'embed'
  cached: boolean
  /** The reply stopped at its output limit, cached or not. */
  cutOff?: boolean
  ms: number
  promptTokens?: number
  completionTokens?: number
}

/**
 * Records model replies so an evaluation can be replayed for free after a deterministic change.
 *
 * Database identifiers differ on every run, so a request is keyed with its UUIDs replaced by
 * placeholders in order of first appearance, and a cached reply has the same placeholders mapped
 * back onto this run's identifiers. Likewise a timestamp from this run itself (when a record was
 * written, which tools such as Ask's inspection report) is not part of the synthetic life and is
 * replaced by a fixed token: any time between the start of the run and the request. Corpus dates
 * precede the run and example dates in prompts lie outside that window. Any other change to the
 * prompt is a cache miss: a changed prompt must be answered by the model again.
 */
export class RecordingProvider implements AiProvider {
  readonly name: string
  readonly model: string
  readonly embeddingModel: string | null
  readonly calls: CallRecord[] = []
  label = 'setup'
  private readonly startedAt = Date.now()
  private readonly occurrences = new Map<string, number>()

  constructor(
    private readonly inner: AiProvider | null,
    private readonly directory: string,
    /** Whether a request without a recorded reply may go to the model. */
    public live: boolean,
    identity: { name: string; model: string; embeddingModel: string | null },
  ) {
    this.name = identity.name
    this.model = identity.model
    this.embeddingModel = identity.embeddingModel
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const { signal: _signal, ...content } = request
    const serialized = JSON.stringify({ model: this.model, ...content })
    const ids = [...new Set(serialized.match(UUID) ?? [])]
    const toPlaceholder = (text: string) =>
      text.replace(UUID, (id) => {
        const index = ids.indexOf(id)
        return index >= 0 ? `<<id:${index}>>` : id
      })
    const fromPlaceholder = (text: string) =>
      text.replace(/<<id:(\d+)>>/g, (_match, index: string) => ids[Number(index)] ?? _match)
    const normalized = toPlaceholder(serialized).replace(TIMESTAMP, (time) =>
      isDuring(Date.parse(time), this.startedAt, Date.now()) ? '<<this run>>' : time,
    )
    const key = this.occurrence(digest(normalized))
    const cached = await this.read<{ response: ChatResponse }>(`chat-${key}`)
    if (cached) {
      this.calls.push({
        label: this.label,
        kind: 'chat',
        cached: true,
        ...(cached.response.finishReason === 'length' ? { cutOff: true } : {}),
        ms: 0,
      })
      return JSON.parse(fromPlaceholder(JSON.stringify(cached.response))) as ChatResponse
    }
    if (!this.live) {
      // Kept so the miss can be compared with the recorded requests to find what changed.
      await this.write(`misses/chat-${key}`, { label: this.label, request: JSON.parse(normalized) })
    }
    const inner = this.requireLive('chat')
    const started = performance.now()
    const response = await inner.chat(request)
    this.calls.push({
      label: this.label,
      kind: 'chat',
      cached: false,
      ...(response.finishReason === 'length' ? { cutOff: true } : {}),
      ms: Math.round(performance.now() - started),
      ...(response.usage?.promptTokens !== undefined
        ? { promptTokens: response.usage.promptTokens }
        : {}),
      ...(response.usage?.completionTokens !== undefined
        ? { completionTokens: response.usage.completionTokens }
        : {}),
    })
    // The request is kept beside the reply so a reading can be inspected: what the model saw.
    await this.write(`chat-${key}`, {
      label: this.label,
      request: JSON.parse(normalized),
      response: JSON.parse(toPlaceholder(JSON.stringify(response))),
    })
    return response
  }

  /**
   * Embeddings are cached per text: a refresh batches whatever is waiting when it runs, so batch
   * boundaries differ between runs while each text's vector does not.
   */
  async embed(texts: readonly string[]): Promise<number[][]> {
    const keys = texts.map((text) => `embed-${digest(JSON.stringify([this.embeddingModel, text]))}`)
    const vectors = await Promise.all(keys.map((key) => this.read<number[]>(key)))
    const missing = texts.flatMap((text, index) => (vectors[index] ? [] : [{ text, index }]))
    this.calls.push({ label: this.label, kind: 'embed', cached: !missing.length, ms: 0 })
    if (missing.length) {
      const inner = this.requireLive('embed')
      const started = performance.now()
      const fresh = await inner.embed(missing.map((item) => item.text))
      const call = this.calls.at(-1)
      if (call) call.ms = Math.round(performance.now() - started)
      for (const [position, item] of missing.entries()) {
        const vector = fresh[position]
        const key = keys[item.index]
        if (!vector || !key) throw new Error('The embedding reply has fewer vectors than texts')
        vectors[item.index] = vector
        await this.write(key, vector)
      }
    }
    return vectors as number[][]
  }

  async probe(): Promise<boolean> {
    return this.live ? (this.inner?.probe() ?? false) : true
  }

  /**
   * Asking the same thing twice in one run is a retry of a sampled reply, so each occurrence
   * keeps its own recording: a replay then returns the same sequence of replies, and a retry
   * when recording reaches the model instead of repeating the reply it is retrying.
   */
  private occurrence(key: string): string {
    const count = (this.occurrences.get(key) ?? 0) + 1
    this.occurrences.set(key, count)
    return count === 1 ? key : `${key}-${count}`
  }

  private requireLive(kind: string): AiProvider {
    if (!this.live || !this.inner) {
      throw new Error(`No cached ${kind} reply for this request; run with --live to ask the model`)
    }
    return this.inner
  }

  private async read<T>(name: string): Promise<T | null> {
    let text: string
    try {
      text = await readFile(path.join(this.directory, `${name}.json`), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
    return JSON.parse(text) as T
  }

  private async write(name: string, value: unknown): Promise<void> {
    const file = path.join(this.directory, `${name}.json`)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify(value))
  }
}

/** A fixed future date in a prompt (an example value) is not a record of this run. */
function isDuring(time: number, from: number, to: number): boolean {
  return time >= from && time <= to
}

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 32)
}
