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

function repeatedExtraction(
  employeeId: string,
  employerId: string,
  basis: 'reported' | 'stated' = 'stated',
): ExtractionResult {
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
        basis,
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
        basis,
        modality: 'actual',
        polarity: 'positive',
        confidence: 0.9,
        evidence: [{ quote, relation: 'supports' }],
      },
    ],
    updates: [],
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

  it('upgrades a reported relation and claim when the owner states them later', async () => {
    const captured = await captureSource(world.context, {
      text: 'Sam works at Acme Factory.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'repeat-upgrade-source',
    })
    await runCommands(world.context, {
      idempotencyKey: 'repeat-upgrade-entities',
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

    const reported = repeatedExtraction(employeeId, employerId, 'reported')
    const first = await pendingProposal(captured.sourceRevisionId, reported)
    await integrateExtraction(world.context, {
      proposalId: first.id,
      sourceRevisionId: captured.sourceRevisionId,
      extraction: reported,
    })

    const stated = repeatedExtraction(employeeId, employerId, 'stated')
    const second = await pendingProposal(captured.sourceRevisionId, stated)
    await integrateExtraction(world.context, {
      proposalId: second.id,
      sourceRevisionId: captured.sourceRevisionId,
      extraction: stated,
    })

    const relation = await sql<{
      status: string
      basis: string
      evidence: string
    }>`
      SELECT ar.status, ar.basis,
             (SELECT count(*)::text FROM evidence e WHERE e.assertion_revision_id = ar.id) AS evidence
        FROM relations r
        JOIN definitions d ON d.id = r.definition_id
        JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
        JOIN propositions p ON p.relation_revision_id = rr.id AND p.kind = 'relation'
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
       WHERE d.key = 'core.employment'
    `.execute(handle.db)
    expect(relation.rows[0]).toMatchObject({ status: 'accepted', basis: 'stated', evidence: '2' })

    const claim = await sql<{
      status: string
      basis: string
      evidence: string
    }>`
      SELECT ar.status, ar.basis,
             (SELECT count(*)::text FROM evidence e WHERE e.assertion_revision_id = ar.id) AS evidence
        FROM propositions p
        JOIN definitions d ON d.id = p.definition_id
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
       WHERE d.key = 'core.description' AND p.subject_id = ${employeeId}::uuid
    `.execute(handle.db)
    expect(claim.rows[0]).toMatchObject({ status: 'accepted', basis: 'stated', evidence: '2' })
  })
})
