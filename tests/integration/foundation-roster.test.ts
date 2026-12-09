import type { ExtractionResult, FoundationRoster } from '@datum/contracts'
import type { DatabaseHandle } from '@datum/database'
import {
  type AiProvider,
  approveProposal,
  createFoundationRun,
  foundationRunDetail,
  loadFoundationRun,
  pruneInvalidProposal,
  runFoundation,
} from '@datum/intelligence'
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

const empty = (): ExtractionResult => ({
  summary: '',
  entities: [],
  relations: [],
  claims: [],
  updates: [],
  unresolved: [],
  suggestedDefinitions: [],
  clarifications: [],
  warnings: [],
})

const roster: FoundationRoster = {
  version: 1,
  entities: [
    {
      key: 'mira',
      label: 'Mira',
      types: ['core.person'],
      aliases: [],
      description: 'The owner’s sister.',
    },
    {
      key: 'atlas',
      label: 'Atlas',
      types: ['core.project'],
      aliases: [],
      description: 'The owner’s project.',
    },
  ],
}

function segmentExtraction(): ExtractionResult {
  const result = empty()
  result.entities.push(
    { tempId: 'mira', label: 'Mira', types: ['core.person'] },
    { tempId: 'atlas', label: 'Atlas', types: ['core.project'] },
    { tempId: 'jonas', label: 'Jonas', types: ['core.person'] },
  )
  result.relations.push(
    {
      type: 'core.family',
      roles: {
        person: { kind: 'me' },
        relative: { kind: 'temp', id: 'mira' },
      },
      properties: [{ property: 'core.description', value: { kind: 'text', value: 'sister' } }],
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      evidence: [{ quote: 'Mira is my sister.', relation: 'supports' }],
    },
    {
      type: 'core.involvement',
      roles: {
        agent: { kind: 'me' },
        subject: { kind: 'temp', id: 'atlas' },
      },
      properties: [],
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      evidence: [{ quote: 'Atlas is our project.', relation: 'supports' }],
    },
    {
      type: 'core.involvement',
      roles: {
        agent: { kind: 'temp', id: 'jonas' },
        subject: { kind: 'temp', id: 'atlas' },
      },
      properties: [],
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      evidence: [{ quote: 'Jonas joined us.', relation: 'supports' }],
    },
  )
  result.claims.push({
    subject: { kind: 'temp', id: 'mira' },
    property: 'core.description',
    value: { kind: 'text', value: 'My sister.' },
    basis: 'stated',
    modality: 'actual',
    polarity: 'positive',
    evidence: [{ quote: 'Mira is my sister.', relation: 'supports' }],
  })
  return result
}

function provider(): AiProvider {
  return {
    name: 'roster-test',
    model: 'roster-test',
    embeddingModel: null,
    async chat(request) {
      const system = request.messages.find((message) => message.role === 'system')?.content ?? ''
      if (system.includes('preparing a reading brief')) {
        return {
          content: JSON.stringify({
            overview: 'A short test narrative about Mira, Atlas and Jonas.',
            eras: [],
            recurringPeople: ['Mira', 'Atlas', 'Jonas'],
            themes: [],
            cautions: [],
          }),
          toolCalls: [],
        }
      }
      if (system.includes('whole-document reconciliation instrument')) {
        return { content: JSON.stringify(empty()), toolCalls: [] }
      }
      return { content: JSON.stringify(segmentExtraction()), toolCalls: [] }
    },
    async embed() {
      return []
    },
    async probe() {
      return true
    },
  }
}

describe('foundation roster bootstrap', () => {
  it('creates the roster before reading, uses it authoritatively, and reviews new names', async () => {
    const text = '## Work\nMira is my sister. Atlas is our project. Jonas joined us.\n'
    const captured = await import('@datum/application').then(({ captureSource }) =>
      captureSource(world.context, {
        text,
        title: 'Roster test',
        sourceKind: 'document',
        interpret: false,
        idempotencyKey: `roster-capture:${Math.random()}`,
      }),
    )
    const created = await createFoundationRun(world.context, {
      sourceId: captured.sourceId,
      sourceRevisionId: captured.sourceRevisionId,
      title: 'Roster test',
      provider: provider(),
      roster,
    })

    const before = await sql<{ label: string; first: number; mentions: number }>`
      SELECT ire.label, ire.first_segment_ordinal AS first, ire.mentions
        FROM ingestion_run_entities ire
       WHERE ire.run_id = ${created.runId}
       ORDER BY ire.label
    `.execute(handle.db)
    expect(before.rows).toEqual([
      { label: 'Atlas', first: 0, mentions: 0 },
      { label: 'Mira', first: 0, mentions: 0 },
    ])

    const run = await runFoundation(world.context, {
      runId: created.runId,
      provider: provider(),
      signal: new AbortController().signal,
    })
    expect(run.status).toBe('completed')

    const detail = await foundationRunDetail(
      world.context,
      (await loadFoundationRun(world.context, created.runId))!,
    )
    expect(detail.stats.entities).toBeGreaterThanOrEqual(2)
    expect(detail.proposals).toHaveLength(1)

    const miraAliases = await sql<{ count: string }>`
      SELECT count(*)::text AS count FROM identity_aliases WHERE normalized = 'mira'
    `.execute(handle.db)
    expect(miraAliases.rows[0]?.count).toBe('1')
    const jonas = await sql<{ count: string }>`
      SELECT count(*)::text AS count
        FROM entities e
        JOIN identity_aliases a ON a.entity_id = e.id
       WHERE a.normalized = 'jonas'
    `.execute(handle.db)
    expect(jonas.rows[0]?.count).toBe('0')

    const proposal = detail.proposals[0]
    expect(proposal).toBeDefined()
    if (!proposal) return
    await approveProposal(world.context, proposal.id)

    const after = await sql<{ count: string }>`
      SELECT count(*)::text AS count
        FROM entities e
        JOIN identity_aliases a ON a.entity_id = e.id
       WHERE a.normalized = 'jonas'
    `.execute(handle.db)
    expect(after.rows[0]?.count).toBe('1')
  })

  it('reuses roster identities on a new generation', async () => {
    const text = '## Work\nMira is my sister.\n'
    const captured = await import('@datum/application').then(({ captureSource }) =>
      captureSource(world.context, {
        text,
        title: 'Roster reuse',
        sourceKind: 'document',
        interpret: false,
        idempotencyKey: `roster-reuse:${Math.random()}`,
      }),
    )
    const smallRoster: FoundationRoster = {
      version: 1,
      entities: [{ key: 'mira', label: 'Mira', types: ['core.person'], aliases: [] }],
    }
    await createFoundationRun(world.context, {
      sourceId: captured.sourceId,
      sourceRevisionId: captured.sourceRevisionId,
      title: 'Roster reuse',
      provider: provider(),
      roster: smallRoster,
    })
    const again = await createFoundationRun(world.context, {
      sourceId: captured.sourceId,
      sourceRevisionId: captured.sourceRevisionId,
      title: 'Roster reuse',
      provider: provider(),
      roster: smallRoster,
      generation: 2,
    })
    const count = await sql<{ count: string }>`
      SELECT count(*)::text AS count FROM identity_aliases WHERE normalized = 'mira'
    `.execute(handle.db)
    expect(count.rows[0]?.count).toBe('1')
    expect(again.runId).not.toBe('')
  })

  it('rejects a roster name that already belongs to two identities', async () => {
    const text = '## Work\nMira is my sister.\n'
    const captured = await import('@datum/application').then(({ captureSource }) =>
      captureSource(world.context, {
        text,
        title: 'Ambiguous roster',
        sourceKind: 'document',
        interpret: false,
        idempotencyKey: `roster-ambiguous:${Math.random()}`,
      }),
    )
    const smallRoster: FoundationRoster = {
      version: 1,
      entities: [{ key: 'mira', label: 'Mira', types: ['core.person'], aliases: [] }],
    }
    await createFoundationRun(world.context, {
      sourceId: captured.sourceId,
      sourceRevisionId: captured.sourceRevisionId,
      title: 'Ambiguous roster',
      provider: provider(),
      roster: smallRoster,
    })
    const duplicateId = crypto.randomUUID()
    await sql`INSERT INTO objects (id, kind) VALUES (${duplicateId}::uuid, 'entity')`.execute(
      handle.db,
    )
    await sql`INSERT INTO entities (id) VALUES (${duplicateId}::uuid)`.execute(handle.db)
    await sql`
      INSERT INTO identity_aliases (entity_id, label, normalized, kind, is_preferred)
      VALUES (${duplicateId}::uuid, 'Mira', 'mira', 'name', true)
    `.execute(handle.db)

    await expect(
      createFoundationRun(world.context, {
        sourceId: captured.sourceId,
        sourceRevisionId: captured.sourceRevisionId,
        title: 'Ambiguous roster',
        provider: provider(),
        roster: smallRoster,
        generation: 2,
      }),
    ).rejects.toThrow(/matches more than one existing entity/)
  })

  it('removes only invalid items and keeps the valid remainder', async () => {
    const text = 'Mira is my sister. Atlas is our project.'
    const captured = await import('@datum/application').then(({ captureSource }) =>
      captureSource(world.context, {
        text,
        title: 'Prune test',
        sourceKind: 'document',
        interpret: false,
        idempotencyKey: `roster-prune:${Math.random()}`,
      }),
    )
    const extraction = empty()
    extraction.entities.push(
      { tempId: 'mira', label: 'Mira', types: ['core.person'] },
      { tempId: 'atlas', label: 'Atlas', types: ['core.project'] },
    )
    extraction.relations.push(
      {
        type: 'core.family',
        roles: {
          person: { kind: 'me' },
          relative: { kind: 'temp', id: 'mira' },
        },
        properties: [],
        basis: 'stated',
        modality: 'actual',
        polarity: 'positive',
        evidence: [{ quote: 'Mira is my sister.', relation: 'supports' }],
      },
      {
        type: 'core.employment',
        roles: {
          employee: { kind: 'me' },
          employer: { kind: 'temp', id: 'mira' },
        },
        properties: [],
        basis: 'stated',
        modality: 'actual',
        polarity: 'positive',
        evidence: [{ quote: 'Mira is my sister.', relation: 'supports' }],
      },
    )
    extraction.claims.push(
      {
        subject: { kind: 'temp', id: 'atlas' },
        property: 'core.description',
        value: { kind: 'text', value: 'Our project.' },
        basis: 'stated',
        modality: 'actual',
        polarity: 'positive',
        evidence: [{ quote: 'Atlas is our project.', relation: 'supports' }],
      },
      {
        subject: { kind: 'temp', id: 'mira' },
        property: 'core.description',
        value: { kind: 'text', value: 'My sister.' },
        basis: 'stated',
        modality: 'actual',
        polarity: 'positive',
        evidence: [{ quote: 'This quote is not in the source.', relation: 'supports' }],
      },
    )
    const proposal = await handle.db
      .insertInto('proposals')
      .values({
        source_revision_id: captured.sourceRevisionId,
        status: 'pending',
        extraction: JSON.stringify(extraction),
        diagnostics: '[]',
        review: '{}',
      })
      .returning('id')
      .executeTakeFirstOrThrow()

    const pruned = await pruneInvalidProposal(world.context, proposal.id)
    expect(pruned.diagnostics.some((item) => item.code === 'DROPPED_INVALID_ITEM')).toBe(true)
    expect(pruned.extraction.relations.map((item) => item.type)).toEqual(['core.family'])
    expect(pruned.extraction.claims).toHaveLength(1)
    await approveProposal(world.context, proposal.id)

    const employment = await sql<{ count: string }>`
      SELECT count(*)::text AS count
        FROM assertion_revisions ar
        JOIN propositions p ON p.id = ar.proposition_id
        JOIN definitions d ON d.id = p.definition_id
       WHERE d.key = 'core.employment' AND ar.status = 'accepted'
    `.execute(handle.db)
    expect(employment.rows[0]?.count).toBe('0')
    const descriptions = await sql<{ count: string }>`
      SELECT count(*)::text AS count
        FROM assertion_revisions ar
        JOIN propositions p ON p.id = ar.proposition_id
        JOIN definitions d ON d.id = p.definition_id
       WHERE d.key = 'core.description' AND ar.status = 'accepted'
    `.execute(handle.db)
    expect(descriptions.rows[0]?.count).toBe('1')
  })
})
