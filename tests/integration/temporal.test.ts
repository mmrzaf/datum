import { runCommands } from '@datum/application'
import { semanticQuerySchema } from '@datum/contracts'
import type { DatabaseHandle } from '@datum/database'
import { executeQuery, type QueryContext } from '@datum/query'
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

function queryContext(): QueryContext {
  return {
    db: handle.db,
    ownerEntityId: world.ownerId,
    timezone: world.context.timezone,
    locale: world.context.locale,
    baseCurrency: world.context.baseCurrency,
  }
}

async function createWorld() {
  const outcome = await runCommands(world.context, {
    idempotencyKey: 'temporal-create',
    commands: [
      { kind: 'createEntity', label: 'Martin', typeKeys: ['core.person'] },
      { kind: 'createEntity', label: 'Bosch', typeKeys: ['core.organization'] },
      { kind: 'createEntity', label: 'Siemens', typeKeys: ['core.organization'] },
    ],
  })
  const ids = Object.fromEntries(
    outcome.affectedObjects
      .filter((object) => object.kind === 'entity')
      .map((object) => [object.label, object.id]),
  )
  const relations = await runCommands(world.context, {
    idempotencyKey: 'temporal-relations',
    commands: [
      {
        kind: 'recordRelation',
        typeKey: 'core.employment',
        roles: {
          employee: { entityId: ids.Martin! },
          employer: { entityId: ids.Bosch! },
        },
        validity: {
          kind: 'interval',
          from: { kind: 'date', value: '2024-01-01', precision: 'day' },
          to: { kind: 'date', value: '2024-08-31', precision: 'day' },
        },
        basis: 'stated',
        status: 'accepted',
        modality: 'actual',
        polarity: 'positive',
      },
      {
        kind: 'recordRelation',
        typeKey: 'core.employment',
        roles: {
          employee: { entityId: ids.Martin! },
          employer: { entityId: ids.Siemens! },
        },
        validity: {
          kind: 'interval',
          from: { kind: 'date', value: '2024-09-01', precision: 'day' },
        },
        basis: 'stated',
        status: 'accepted',
        modality: 'actual',
        polarity: 'positive',
      },
    ],
  })
  const relationIds = relations.affectedObjects
    .filter((object) => object.kind === 'relation')
    .map((object) => object.id)
  return { ids, relationIds }
}

async function employerAt(martinId: string, validAt: string, knownAtSeq?: number) {
  const query = semanticQuerySchema.parse({
    version: 1,
    patterns: [
      { kind: 'entity', bind: 'employer', types: ['core.organization'] },
      {
        kind: 'relation',
        type: 'core.employment',
        roles: {
          employee: { kind: 'object', id: martinId },
          employer: { kind: 'var', name: 'employer' },
        },
      },
    ],
    select: [{ kind: 'label', term: { kind: 'var', name: 'employer' }, as: 'employer' }],
    scope: {
      validAt,
      ...(knownAtSeq !== undefined ? { knownAt: { seq: knownAtSeq } } : {}),
    },
  })
  return executeQuery({ context: queryContext(), query })
}

async function existenceAssertion(relationId: string) {
  const row = await sql<{ assertion_id: string; revision: number }>`
    SELECT a.id AS assertion_id, ar.revision
      FROM relations r
      JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
      JOIN propositions p ON p.kind = 'relation' AND p.relation_revision_id = rr.id
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
     WHERE r.id = ${relationId}
  `.execute(handle.db)
  return row.rows[0]!
}

describe('valid time and recorded knowledge history', () => {
  it('returns the employer valid at each date', async () => {
    const { ids } = await createWorld()
    const spring = await employerAt(ids.Martin!, '2024-05-01')
    const autumn = await employerAt(ids.Martin!, '2024-10-01')
    expect(spring.data.map((row) => row.employer)).toEqual(['Bosch'])
    expect(autumn.data.map((row) => row.employer)).toEqual(['Siemens'])
  })

  it('distinguishes a knowledge correction from a world change', async () => {
    const { ids, relationIds } = await createWorld()
    const beforeSeq = Number(
      (
        await sql<{ seq: string }>`SELECT max(committed_seq)::text AS seq FROM changesets`.execute(
          handle.db,
        )
      ).rows[0]?.seq ?? '0',
    )
    const bosch = await existenceAssertion(relationIds[0]!)
    const siemens = await existenceAssertion(relationIds[1]!)
    await runCommands(world.context, {
      idempotencyKey: 'correction-1',
      commands: [
        {
          kind: 'reviseAssertion',
          assertionId: bosch.assertion_id,
          expectedRevision: bosch.revision,
          validity: {
            kind: 'interval',
            from: { kind: 'date', value: '2024-01-01', precision: 'day' },
            to: { kind: 'date', value: '2024-09-30', precision: 'day' },
          },
          note: 'The transition was actually at the end of September.',
          evidence: [],
        },
        {
          kind: 'reviseAssertion',
          assertionId: siemens.assertion_id,
          expectedRevision: siemens.revision,
          validity: {
            kind: 'interval',
            from: { kind: 'date', value: '2024-10-01', precision: 'day' },
          },
          note: 'The transition was actually October 1.',
          evidence: [],
        },
      ],
    })
    const now = await employerAt(ids.Martin!, '2024-09-15')
    const before = await employerAt(ids.Martin!, '2024-09-15', beforeSeq)
    expect(now.data.map((row) => row.employer)).toEqual(['Bosch'])
    expect(before.data.map((row) => row.employer)).toEqual(['Siemens'])
    expect(now.metadata.snapshot.current).toBe(true)
    expect(before.metadata.snapshot.current).toBe(false)
  })

  it('keeps normalized validity dates when a claim is retracted', async () => {
    const { relationIds } = await createWorld()
    const existence = await existenceAssertion(relationIds[0]!)
    await runCommands(world.context, {
      idempotencyKey: 'retract-validity-test',
      commands: [
        {
          kind: 'retractAssertion',
          assertionId: existence.assertion_id,
          expectedRevision: existence.revision,
          reason: 'Recorded by mistake',
        },
      ],
    })
    const rows = await sql<{
      revision: number
      status: string
      valid_from_date: string | null
      valid_to_date: string | null
    }>`
      SELECT revision, status, valid_from_date::text, valid_to_date::text
        FROM assertion_revisions
       WHERE assertion_id = ${existence.assertion_id}
       ORDER BY revision DESC
    `.execute(handle.db)
    expect(rows.rows[0]).toMatchObject({
      status: 'retracted',
      valid_from_date: '2024-01-01',
      valid_to_date: '2024-08-31',
    })
  })

  it('excludes unknown validity when the scope says so', async () => {
    const result = await runCommands(world.context, {
      idempotencyKey: 'unknown-create',
      commands: [
        { kind: 'createEntity', label: 'Unknown validity person', typeKeys: ['core.person'] },
      ],
    })
    const personId = result.affectedObjects.find((object) => object.kind === 'entity')!.id
    await runCommands(world.context, {
      idempotencyKey: 'unknown-claim',
      commands: [
        {
          kind: 'recordProperty',
          subjectId: personId,
          propertyKey: 'core.description',
          value: { kind: 'text', value: 'Time unknown claim' },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    })
    const included = await executeQuery({
      context: queryContext(),
      query: semanticQuerySchema.parse({
        version: 1,
        patterns: [
          { kind: 'entity', bind: 'p', types: ['core.person'] },
          { kind: 'property', subject: { kind: 'var', name: 'p' }, property: 'core.description' },
        ],
        select: [{ kind: 'object', term: { kind: 'var', name: 'p' }, as: 'p' }],
        scope: { validAt: '2024-01-01', includeUnknownValidity: true },
      }),
    })
    const excluded = await executeQuery({
      context: queryContext(),
      query: semanticQuerySchema.parse({
        version: 1,
        patterns: [
          { kind: 'entity', bind: 'p', types: ['core.person'] },
          { kind: 'property', subject: { kind: 'var', name: 'p' }, property: 'core.description' },
        ],
        select: [{ kind: 'object', term: { kind: 'var', name: 'p' }, as: 'p' }],
        scope: { validAt: '2024-01-01', includeUnknownValidity: false },
      }),
    })
    expect(included.data.length).toBeGreaterThan(0)
    expect(excluded.data.length).toBe(0)
  })
})
