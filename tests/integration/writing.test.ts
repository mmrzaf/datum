import type { DatabaseHandle } from '@datum/database'
import { type AiProvider, generateOwnerArticle } from '@datum/intelligence'
import { sql } from 'kysely'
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

function articleProvider(content: string): AiProvider {
  return {
    name: 'fake-writing',
    model: 'fake-writing-model',
    embeddingModel: null,
    async chat() {
      return { content, toolCalls: [] }
    },
    async embed() {
      return []
    },
    async probe() {
      return true
    },
  }
}

describe('owner writing', () => {
  it('writes Markdown from the owner dossier without saving it', async () => {
    const result = await generateOwnerArticle(
      world.context,
      articleProvider('# About me\n\nA short portrait.'),
      { prompt: 'Write a short portrait of me.', save: false },
    )
    expect(result.title).toBe('About me')
    expect(result.markdown).toContain('A short portrait.')
    expect(result.counts.entities).toBeGreaterThan(0)
    expect(result.sourceId).toBeUndefined()
  })

  it('saves the generated article as a source when asked', async () => {
    const result = await generateOwnerArticle(
      world.context,
      articleProvider('# A saved article\n\nThis is the saved body.'),
      { prompt: 'Write a short portrait of me.', save: true },
    )
    expect(result.sourceId).toBeTruthy()
    const sources = await sql<{ count: string }>`
      SELECT count(*)::text AS count FROM sources WHERE id = ${result.sourceId}::uuid
    `.execute(handle.db)
    expect(sources.rows[0]?.count).toBe('1')
  })
})
