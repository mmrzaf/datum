import { afterEach, describe, expect, it, vi } from 'vitest'
import { OpenAiCompatibleProvider } from '../../packages/intelligence/src/provider'

const provider = () =>
  new OpenAiCompatibleProvider({
    provider: 'openai',
    baseUrl: 'http://model.test/v1',
    model: 'm',
    timeoutMs: 2_000,
    temperature: 0,
  })

const sse = (events: unknown[]) =>
  new Response(
    [...events.map((event) => `data: ${JSON.stringify(event)}\n\n`), 'data: [DONE]\n\n'].join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  )

async function drain(stream: AsyncGenerator<string, unknown>) {
  const pieces: string[] = []
  for (;;) {
    const next = await stream.next()
    if (next.done) return { pieces, result: next.value }
    pieces.push(next.value)
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('streaming answers', () => {
  it('passes words on as they arrive and returns the whole answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sse([
          { choices: [{ delta: { content: 'Hello ' } }] },
          { choices: [{ delta: { content: 'there.' } }] },
        ]),
      ),
    )
    const { pieces, result } = await drain(provider().chatStream({ messages: [] }))
    expect(pieces).toEqual(['Hello ', 'there.'])
    expect(result).toMatchObject({ content: 'Hello there.', toolCalls: [] })
  })

  it('puts a lookup that arrives in fragments back together', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'c1',
                      function: { name: 'knowledge_search', arguments: '{"que' },
                    },
                  ],
                },
              },
            ],
          },
          {
            choices: [
              { delta: { tool_calls: [{ index: 0, function: { arguments: 'ry":"x"}' } }] } },
            ],
          },
        ]),
      ),
    )
    const { result } = await drain(provider().chatStream({ messages: [] }))
    expect(result).toMatchObject({
      toolCalls: [{ id: 'c1', function: { name: 'knowledge_search', arguments: '{"query":"x"}' } }],
    })
  })

  it('accepts an endpoint that answers in one piece instead of streaming', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ choices: [{ message: { content: 'All at once.' } }] }), {
            headers: { 'content-type': 'application/json' },
          }),
      ),
    )
    const { pieces, result } = await drain(provider().chatStream({ messages: [] }))
    expect(pieces).toEqual(['All at once.'])
    expect(result).toMatchObject({ content: 'All at once.' })
  })
})
