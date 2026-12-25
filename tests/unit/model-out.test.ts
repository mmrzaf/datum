import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  type AiProviderError,
  isModelOut,
  OpenAiCompatibleProvider,
} from '../../packages/intelligence/src/provider'

const provider = new OpenAiCompatibleProvider({
  provider: 'openai',
  baseUrl: 'http://127.0.0.1:9/v1',
  model: 'test',
  apiKey: '',
  headers: {},
  timeoutMs: 1_000,
  temperature: 0,
} as ConstructorParameters<typeof OpenAiCompatibleProvider>[0])

const answering = async (status: number, headers: Record<string, string> = {}) => {
  vi.stubGlobal('fetch', async () => new Response('{}', { status, headers }))
  return provider
    .chat({ messages: [{ role: 'user', content: 'hello' }] })
    .then(() => null)
    .catch((error: AiProviderError) => error)
}

describe('a model that does not answer', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('tells a model that is out from one that fails on this request', async () => {
    const out = [402, 429, 502, 503, 504]
    for (const status of out) expect(isModelOut((await answering(status))?.code)).toBe(true)
    for (const status of [400, 401, 403, 404, 413, 422, 500]) {
      expect(isModelOut((await answering(status))?.code)).toBe(false)
    }
  })

  it('takes the time to come back from the answer, in seconds or as a date', async () => {
    const before = Date.now()
    const seconds = (await answering(429, { 'retry-after': '120' }))?.retryAt?.getTime() ?? 0
    expect(seconds - before).toBeGreaterThanOrEqual(120_000)
    expect(seconds - before).toBeLessThan(125_000)
    const day = 'Fri, 04 Apr 2031 10:00:00 GMT'
    expect((await answering(503, { 'retry-after': day }))?.retryAt?.toISOString()).toBe(
      '2031-04-04T10:00:00.000Z',
    )
    expect((await answering(429))?.retryAt).toBeUndefined()
  })
})
