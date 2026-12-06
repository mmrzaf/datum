import type { AskEvent } from '@datum/contracts'
import type { DatabaseHandle } from '@datum/database'
import { type AiProvider, runAsk } from '@datum/intelligence'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { resetWorld, resetWorldInPlace, type TestWorld } from '../helpers/testdb'

let handle: DatabaseHandle
let world: TestWorld

beforeAll(async () => {
  world = await resetWorld()
  handle = world.handle
})
beforeEach(async () => {
  world = await resetWorldInPlace(handle)
})
afterAll(async () => {
  await handle.close()
})

const NOTE = 'Ravi is my cousin and we are planning a trip to Porto.'

/** Plays the conversation: the agent saves the note, the reader extracts it, the agent replies. */
function scriptedProvider(toolNamesSeen: string[][]): AiProvider {
  let agentTurn = 0
  return {
    name: 'fake',
    model: 'fake-model',
    embeddingModel: null,
    async chat(request) {
      if (request.responseFormat === 'json') {
        return {
          content: JSON.stringify({
            summary: 'Ravi is the owner’s cousin.',
            entities: [{ tempId: 'ravi', label: 'Ravi', types: ['core.person'], confidence: 0.95 }],
          }),
          toolCalls: [],
        }
      }
      toolNamesSeen.push((request.tools ?? []).map((item) => item.function.name))
      agentTurn += 1
      if (agentTurn === 1) {
        return {
          content: '',
          toolCalls: [
            {
              id: 'call-1',
              type: 'function',
              function: { name: 'remember', arguments: JSON.stringify({ text: NOTE }) },
            },
          ],
        }
      }
      return { content: 'Got it, Ravi is your cousin.', toolCalls: [] }
    },
    async embed() {
      return []
    },
    async probe() {
      return true
    },
  }
}

async function collect(stream: AsyncGenerator<AskEvent>): Promise<AskEvent[]> {
  const events: AskEvent[] = []
  for await (const event of stream) events.push(event)
  return events
}

describe('conversation that acts', () => {
  it('saves what the owner says, reports the change and creates no answer findings', async () => {
    const seen: string[][] = []
    const events = await collect(
      runAsk(
        world.context,
        scriptedProvider(seen),
        { question: NOTE, conversation: [] },
        { write: { afterWrite: async () => undefined } },
      ),
    )
    expect(events.find((event) => event.type === 'change')).toMatchObject({
      summary: expect.stringMatching(/saved/i),
      objectId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    })
    expect(events.at(-1)).toMatchObject({ type: 'done', text: 'Got it, Ravi is your cousin.' })
    expect(seen[0]).toContain('remember')
    const sources = await handle.db.selectFrom('sources').select('title').execute()
    expect(sources).toHaveLength(1)
    expect(sources.some((source) => source.title.startsWith('Answer:'))).toBe(false)
  })

  it('offers a read-only session no write tools and saves nothing', async () => {
    const seen: string[][] = []
    await collect(
      runAsk(world.context, scriptedProvider(seen), { question: NOTE, conversation: [] }),
    )
    for (const names of seen) {
      expect(names).not.toContain('remember')
      expect(names).not.toContain('accept')
    }
    expect(await handle.db.selectFrom('sources').select('id').execute()).toHaveLength(0)
  })

  it('refuses to settle a finding in a turn that has read the notes', async () => {
    const calls = (names: string[]): AiProvider => {
      let turn = 0
      return {
        name: 'fake',
        model: 'fake-model',
        embeddingModel: null,
        async chat() {
          const name = names[turn]
          turn += 1
          if (!name) return { content: 'Done.', toolCalls: [] }
          const input = name === 'knowledge_search' ? { query: 'Ravi' } : { proposalId: 'missing' }
          return {
            content: '',
            toolCalls: [
              {
                id: `call-${turn}`,
                type: 'function',
                function: { name, arguments: JSON.stringify(input) },
              },
            ],
          }
        },
        async embed() {
          return []
        },
        async probe() {
          return true
        },
      }
    }
    const run = async (names: string[]) =>
      (
        await collect(
          runAsk(
            world.context,
            calls(names),
            { question: 'Accept it', conversation: [] },
            { write: { afterWrite: async () => undefined } },
          ),
        )
      ).filter((event) => event.type === 'toolResult')
    const afterReading = await run(['knowledge_search', 'accept'])
    expect(afterReading.at(-1)).toMatchObject({
      summary: expect.stringMatching(/read in this turn/),
    })
    const withoutReading = await run(['accept'])
    expect(withoutReading.at(-1)).not.toMatchObject({
      summary: expect.stringMatching(/read in this turn/),
    })
  })
})
