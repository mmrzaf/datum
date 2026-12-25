import { runCommands } from '@datum/application'
import type { DatabaseHandle } from '@datum/database'
import {
  type AiProvider,
  AiProviderError,
  hybridSearch,
  refreshEmbeddings,
  semanticSearch,
} from '@datum/intelligence'
import { refreshSearchDocuments } from '@datum/query'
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

function vectorFor(text: string): number[] {
  const lower = text.toLowerCase()
  return [
    lower.includes('embedded') || lower.includes('systems') ? 1 : 0.05,
    lower.includes('daniel') || lower.includes('person') ? 1 : 0.05,
    lower.includes('invoice') || lower.includes('money') ? 1 : 0.05,
  ]
}

const provider: AiProvider = {
  name: 'fake',
  model: 'fake-chat',
  embeddingModel: 'fake-embedding',
  async chat() {
    return { content: '', toolCalls: [] }
  },
  async embed(inputs) {
    return inputs.map(vectorFor)
  },
  async probe() {
    return true
  },
}

describe('semantic embedding index', () => {
  it('embeds canonical documents, skips unchanged content and ranks by cosine', async () => {
    await runCommands(world.context, {
      idempotencyKey: 'embedding-create',
      commands: [
        {
          kind: 'createEntity',
          label: 'Daniel',
          typeKeys: ['core.person'],
          description: 'Daniel builds embedded systems and firmware.',
        },
        {
          kind: 'createEntity',
          label: 'Invoice',
          typeKeys: ['core.concept'],
          description: 'An invoice about money.',
        },
      ],
    })
    await refreshSearchDocuments(handle.db)
    const first = await refreshEmbeddings(world.context, provider)
    expect(first.model).toBe('fake-embedding')
    expect(first.embedded).toBeGreaterThanOrEqual(2)
    const stored = await handle.db.selectFrom('embeddings').selectAll().execute()
    expect(stored.every((row) => row.dimensions === 3)).toBe(true)
    expect(stored.every((row) => row.vector.length === 3)).toBe(true)

    const second = await refreshEmbeddings(world.context, provider)
    expect(second.embedded).toBe(0)
    expect(second.skipped).toBeGreaterThanOrEqual(2)

    const result = await semanticSearch(world.context, provider, 'Daniel embedded systems', {
      limit: 5,
    })
    expect(result.model).toBe('fake-embedding')
    expect(result.hits[0]?.label).toBe('Daniel')
    expect(result.hits[0]?.semanticScore).toBeGreaterThan(0.5)
  })

  it('shows whoever goes by a name, without what is merely near it in meaning', async () => {
    await runCommands(world.context, {
      idempotencyKey: 'embedding-names',
      commands: [
        { kind: 'createEntity', label: 'Daniel', typeKeys: ['core.person'] },
        {
          kind: 'createEntity',
          label: 'Tilda',
          typeKeys: ['core.person'],
          description: 'A person who mends clocks.',
        },
      ],
    })
    await refreshSearchDocuments(handle.db)
    await refreshEmbeddings(world.context, provider)
    const labels = async (query: string) =>
      (await hybridSearch(world.context, provider, { query, kinds: ['entity'] })).hits.map(
        (hit) => hit.label,
      )
    expect(await labels('daniel')).toEqual(['Daniel'])
    expect(await labels('that person')).toContain('Tilda')
  })

  it('still finds by words when the embedding model is out', async () => {
    await runCommands(world.context, {
      idempotencyKey: 'embedding-out',
      commands: [{ kind: 'createEntity', label: 'Tilda Marsh', typeKeys: ['core.person'] }],
    })
    await refreshSearchDocuments(handle.db)
    const out: AiProvider = {
      ...provider,
      async embed() {
        throw new AiProviderError('AI_LIMIT', 'used up')
      },
    }
    const found = await hybridSearch(world.context, out, { query: 'tilda' })
    expect(found.hits.map((hit) => hit.label)).toContain('Tilda Marsh')
    expect(found.warnings.map((warning) => warning.code)).toContain('SEMANTIC_UNAVAILABLE')
  })

  it('returns a clear warning when no embedding model is configured', async () => {
    const result = await semanticSearch(world.context, null, 'anything')
    expect(result.hits).toEqual([])
    expect(result.warning).toMatch(/embedding model/i)
    const report = await refreshEmbeddings(world.context, null)
    expect(report).toEqual({ embedded: 0, skipped: 0, model: null })
  })
})
