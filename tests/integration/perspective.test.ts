import { findConflicts, runCommands } from '@datum/application'
import { semanticQuerySchema } from '@datum/contracts'
import type { DatabaseHandle } from '@datum/database'
import { executeQuery, traverseGraph } from '@datum/query'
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

async function setup() {
  const created = await runCommands(world.context, {
    idempotencyKey: `perspective-${crypto.randomUUID()}`,
    commands: [
      { kind: 'createEntity', label: 'David Brink', typeKeys: ['core.person'] },
      { kind: 'createEntity', label: 'Martin Hale', typeKeys: ['core.person'] },
      { kind: 'createEntity', label: 'Hale Bakery', typeKeys: ['core.organization'] },
      { kind: 'createEntity', label: 'Quay Lamps', typeKeys: ['core.project'] },
    ],
  })
  const id = (label: string) => created.affectedObjects.find((o) => o.label === label)!.id
  return {
    david: id('David Brink'),
    martin: id('Martin Hale'),
    bakery: id('Hale Bakery'),
    project: id('Quay Lamps'),
  }
}

async function employees(perspective?: 'owner' | 'everyone'): Promise<string[]> {
  const query = semanticQuerySchema.parse({
    version: 1,
    patterns: [
      { kind: 'entity', bind: 'person', types: ['core.person'] },
      { kind: 'entity', bind: 'org', types: ['core.organization'] },
      {
        kind: 'relation',
        type: 'core.employment',
        roles: {
          employee: { kind: 'var', name: 'person' },
          employer: { kind: 'var', name: 'org' },
        },
      },
    ],
    select: [{ kind: 'label', term: { kind: 'var', name: 'person' }, as: 'person' }],
    scope: perspective ? { perspective } : {},
  })
  const result = await executeQuery({
    context: {
      db: handle.db,
      ownerEntityId: world.ownerId,
      timezone: world.context.timezone,
      locale: world.context.locale,
      baseCurrency: world.context.baseCurrency,
    },
    query,
  })
  return result.data.map((row) => String(row.person))
}

/** How the owner holds the one connection drawn around `id`, if one is drawn. */
async function holding(id: string, perspective?: 'owner' | 'everyone') {
  const graph = await traverseGraph(
    {
      db: handle.db,
      ownerEntityId: world.ownerId,
      timezone: world.context.timezone,
      locale: world.context.locale,
      baseCurrency: world.context.baseCurrency,
    },
    { from: [id], depth: 1, ...(perspective ? { scope: { perspective } } : {}) },
  )
  return graph.nodes.find((node) => node.kind === 'relation')?.held
}

describe('owner perspective', () => {
  it('keeps what someone else said as theirs until the owner agrees', async () => {
    const { david, martin, bakery } = await setup()
    // Recorded accurately, so accepted, but David's claim, not the owner's.
    const said = await runCommands(world.context, {
      idempotencyKey: `perspective-report-${crypto.randomUUID()}`,
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.employment',
          roles: { employee: { entityId: martin }, employer: { entityId: bakery } },
          basis: 'reported',
          status: 'accepted',
          assertedById: david,
        },
      ],
    })
    expect(await employees()).toEqual([])
    expect(await employees('everyone')).toEqual(['Martin Hale'])
    expect(await holding(martin)).toBeUndefined()
    expect(await holding(martin, 'everyone')).toBe('theirs')

    const relationId = said.affectedObjects.find((o) => o.kind === 'relation')!.id
    const claim = await handle.db
      .selectFrom('assertions as a')
      .innerJoin('propositions as p', 'p.id', 'a.current_proposition_id')
      .select('a.id')
      .where('p.relation_id', '=', relationId)
      .executeTakeFirstOrThrow()
    const adopt = () =>
      runCommands(world.context, {
        idempotencyKey: `perspective-adopt-${crypto.randomUUID()}`,
        commands: [{ kind: 'adoptAssertion', assertionId: claim.id, expectedRevision: 1 }],
      })
    await adopt()
    await adopt()
    expect(await employees()).toEqual(['Martin Hale'])
    expect(await holding(martin)).toBe('told')
    const claims = await handle.db
      .selectFrom('assertion_revisions as ar')
      .innerJoin('assertions as a', (join) =>
        join.onRef('a.id', '=', 'ar.assertion_id').onRef('a.current_revision', '=', 'ar.revision'),
      )
      .innerJoin('propositions as p', 'p.id', 'ar.proposition_id')
      .select(['ar.asserted_by_id', 'ar.reported_by_id', 'ar.basis', 'ar.status'])
      .where('p.relation_id', '=', relationId)
      .orderBy('ar.created_at')
      .execute()
    // David's claim is untouched; the owner's is one new claim, however often they agree.
    expect(claims).toEqual([
      {
        asserted_by_id: david,
        reported_by_id: world.ownerId,
        basis: 'reported',
        status: 'accepted',
      },
      {
        asserted_by_id: world.ownerId,
        reported_by_id: david,
        basis: 'reported',
        status: 'accepted',
      },
    ])
  })

  it('calls it a conflict only when two things the owner holds disagree', async () => {
    const { david, project } = await setup()
    const status = (value: string, assertedById?: string) =>
      runCommands(world.context, {
        idempotencyKey: `perspective-status-${crypto.randomUUID()}`,
        commands: [
          {
            kind: 'recordProperty',
            subjectId: project,
            propertyKey: 'core.project_status',
            value: { kind: 'text', value },
            ...(assertedById ? { assertedById } : {}),
          },
        ],
      })
    await status('active')
    await status('paused', david)
    expect((await findConflicts(world.context)).map((group) => group.kind)).toEqual([
      'disagreement',
    ])
    await status('completed')
    expect((await findConflicts(world.context)).map((group) => group.kind).sort()).toEqual([
      'conflict',
      'disagreement',
    ])
  })
})
