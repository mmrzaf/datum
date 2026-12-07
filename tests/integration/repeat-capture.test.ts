import { captureSource, runCommands } from '@datum/application'
import type { ExtractionResult } from '@datum/contracts'
import type { DatabaseHandle } from '@datum/database'
import { integrateExtraction } from '@datum/intelligence'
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

async function idsByLabel(labels: string[]): Promise<Map<string, string>> {
  const rows = await sql<{ id: string; label: string }>`
    SELECT id, label FROM v_object_label
     WHERE label IN (${sql.join(
       labels.map((label) => sql`${label}`),
       sql`, `,
     )})
  `.execute(handle.db)
  return new Map(rows.rows.map((row) => [row.label, row.id]))
}

function repeatedExtraction(employeeId: string, employerId: string): ExtractionResult {
  const quote = 'Sam works at Acme Factory.'
  return {
    summary: quote,
    entities: [
      {
        tempId: 'worker',
        label: 'Repeat Person',
        types: ['core.person'],
        existingId: employeeId,
        confidence: 0.9,
      },
      {
        tempId: 'factory',
        label: 'Repeat Employer',
        types: ['core.organization'],
        existingId: employerId,
        confidence: 0.9,
      },
    ],
    relations: [
      {
        type: 'core.employment',
        roles: {
          employee: { kind: 'existing', id: employeeId },
          employer: { kind: 'existing', id: employerId },
        },
        properties: [],
        basis: 'stated',
        modality: 'actual',
        polarity: 'positive',
        confidence: 0.9,
        evidence: [{ quote, relation: 'supports' }],
      },
    ],
    claims: [
      {
        subject: { kind: 'existing', id: employeeId },
        property: 'core.description',
        value: { kind: 'text', value: quote },
        basis: 'stated',
        modality: 'actual',
        polarity: 'positive',
        confidence: 0.9,
        evidence: [{ quote, relation: 'supports' }],
      },
    ],
    unresolved: [],
    suggestedDefinitions: [],
    clarifications: [],
    warnings: [],
  }
}

async function pendingProposal(sourceRevisionId: string, extraction: ExtractionResult) {
  return handle.db
    .insertInto('proposals')
    .values({
      source_revision_id: sourceRevisionId,
      status: 'pending',
      extraction: JSON.stringify(extraction),
      diagnostics: '[]',
      review: '{}',
    })
    .returning('id')
    .executeTakeFirstOrThrow()
}

describe('repeated captures', () => {
  it('does not save the same relation or claim twice', async () => {
    const captured = await captureSource(world.context, {
      text: 'Sam works at Acme Factory.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'repeat-capture-source',
    })
    await runCommands(world.context, {
      idempotencyKey: 'repeat-capture-entities',
      commands: [
        { kind: 'createEntity', label: 'Repeat Person', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Repeat Employer', typeKeys: ['core.organization'] },
      ],
    })
    const ids = await idsByLabel(['Repeat Person', 'Repeat Employer'])
    const employeeId = ids.get('Repeat Person')
    const employerId = ids.get('Repeat Employer')
    expect(employeeId).toBeTruthy()
    expect(employerId).toBeTruthy()
    if (!employeeId || !employerId) return

    const extraction = repeatedExtraction(employeeId, employerId)
    const first = await pendingProposal(captured.sourceRevisionId, extraction)
    const firstResult = await integrateExtraction(world.context, {
      proposalId: first.id,
      sourceRevisionId: captured.sourceRevisionId,
      extraction,
    })
    expect(firstResult.warnings.map((warning) => warning.code)).not.toContain('DUPLICATE_RELATION')

    const second = await pendingProposal(captured.sourceRevisionId, extraction)
    const secondResult = await integrateExtraction(world.context, {
      proposalId: second.id,
      sourceRevisionId: captured.sourceRevisionId,
      extraction,
    })
    expect(secondResult.warnings.map((warning) => warning.code)).toEqual(
      expect.arrayContaining(['DUPLICATE_RELATION', 'DUPLICATE_CLAIM']),
    )

    const relations = await sql<{ count: string }>`
      SELECT count(*)::text AS count
        FROM relations r
        JOIN definitions d ON d.id = r.definition_id
       WHERE d.key = 'core.employment'
    `.execute(handle.db)
    expect(relations.rows[0]?.count).toBe('1')

    const claims = await sql<{ count: string }>`
      SELECT count(*)::text AS count
        FROM propositions p
        JOIN definitions d ON d.id = p.definition_id
       WHERE d.key = 'core.description' AND p.subject_id = ${employeeId}::uuid
    `.execute(handle.db)
    expect(claims.rows[0]?.count).toBe('1')
  })
})
