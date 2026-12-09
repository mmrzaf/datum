import { captureSource, runCommands } from '@datum/application'
import type { DatabaseHandle } from '@datum/database'
import {
  type AiProvider,
  confirmDerivation,
  listPossibleConnections,
  possibleConnectionsAmong,
  reflect,
  refreshDerivations,
  rejectDerivation,
} from '@datum/intelligence'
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

const year = (value: string) => ({ kind: 'date' as const, value, precision: 'year' as const })

async function entities(...specs: Array<[string, string]>): Promise<string[]> {
  const created = await runCommands(world.context, {
    idempotencyKey: `entities-${crypto.randomUUID()}`,
    commands: specs.map(([label, type]) => ({
      kind: 'createEntity' as const,
      label,
      typeKeys: [type],
    })),
  })
  return created.affectedObjects.filter((object) => object.kind === 'entity').map((o) => o.id)
}

async function relate(
  typeKey: string,
  roles: Record<string, string>,
  options: {
    from?: string
    to?: string
    assertedById?: string
    evidence?: { sourceRevisionId: string; excerpt: string }
  } = {},
): Promise<string> {
  const outcome = await runCommands(world.context, {
    idempotencyKey: `relate-${crypto.randomUUID()}`,
    commands: [
      {
        kind: 'recordRelation',
        typeKey,
        roles: Object.fromEntries(
          Object.entries(roles).map(([role, id]) => [role, { entityId: id }]),
        ),
        ...(options.from || options.to
          ? {
              validity: {
                kind: 'interval' as const,
                ...(options.from ? { from: year(options.from) } : {}),
                ...(options.to ? { to: year(options.to) } : {}),
              },
            }
          : {}),
        ...(options.assertedById ? { assertedById: options.assertedById } : {}),
        ...(options.evidence
          ? { evidence: [{ ...options.evidence, relation: 'supports' as const }] }
          : {}),
      },
    ],
  })
  const relationId = outcome.affectedObjects.find((object) => object.kind === 'relation')!.id
  const assertion = await handle.db
    .selectFrom('assertions as a')
    .innerJoin('propositions as p', 'p.id', 'a.current_proposition_id')
    .select(['a.id'])
    .where('p.relation_id', '=', relationId)
    .executeTakeFirstOrThrow()
  return assertion.id
}

async function derivations() {
  return handle.db
    .selectFrom('derivations')
    .select([
      'id',
      'kind',
      'rule_key',
      'label',
      'state',
      'participant_ids',
      'assertion_id',
      'explanation',
      'state_reason',
    ])
    .orderBy('conclusion_key')
    .execute()
}

describe('understanding', () => {
  it('derives colleagues only from overlapping work the owner holds', async () => {
    const [ana, ben, cleo, dov, yard] = await entities(
      ['Ana Ruel', 'core.person'],
      ['Ben Oster', 'core.person'],
      ['Cleo Varga', 'core.person'],
      ['Dov Hale', 'core.person'],
      ['Tessel Yard', 'core.organization'],
    )
    await relate(
      'core.employment',
      { employee: ana!, employer: yard! },
      { from: '2020', to: '2023' },
    )
    await relate(
      'core.employment',
      { employee: ben!, employer: yard! },
      { from: '2022', to: '2024' },
    )
    // Years apart: they never worked there together.
    await relate(
      'core.employment',
      { employee: cleo!, employer: yard! },
      { from: '2010', to: '2012' },
    )
    // Only reported by Ben, so not something the owner holds.
    await relate(
      'core.employment',
      { employee: dov!, employer: yard! },
      { from: '2021', to: '2022', assertedById: ben! },
    )
    // The owner knows who they worked with; that is nothing to find.
    await relate(
      'core.employment',
      { employee: world.ownerId, employer: yard! },
      { from: '2021', to: '2022' },
    )

    const report = await refreshDerivations(handle.db, world.ownerId)
    expect(report.created).toBe(1)
    const [only] = await derivations()
    expect(only).toMatchObject({
      kind: 'rule',
      rule_key: 'colleague.shared_employer',
      label: 'follows',
      state: 'current',
    })
    expect([...only!.participant_ids].sort()).toEqual([ana!, ben!, yard!].sort())
    expect(only!.explanation).toBe(
      'Ana Ruel and Ben Oster both worked at Tessel Yard between 2022 and 2023.',
    )

    // In a drawing it joins the two people, and only when both are drawn.
    const [line] = await possibleConnectionsAmong(handle.db, world.ownerId, [ana!, ben!])
    expect([...(line?.between ?? [])].sort()).toEqual([ana!, ben!].sort())
    expect(await possibleConnectionsAmong(handle.db, world.ownerId, [ana!, yard!])).toEqual([])

    const again = await refreshDerivations(handle.db, world.ownerId)
    expect(again).toEqual({ created: 0, revived: 0, withdrawn: 0 })
  })

  it('withdraws a conclusion when what it rests on changes, and keeps it', async () => {
    const [ana, ben, yard] = await entities(
      ['Ana Ruel', 'core.person'],
      ['Ben Oster', 'core.person'],
      ['Tessel Yard', 'core.organization'],
    )
    const anaJob = await relate(
      'core.employment',
      { employee: ana!, employer: yard! },
      { from: '2020', to: '2023' },
    )
    await relate(
      'core.employment',
      { employee: ben!, employer: yard! },
      { from: '2022', to: '2024' },
    )
    await refreshDerivations(handle.db, world.ownerId)

    await runCommands(world.context, {
      idempotencyKey: `revise-${crypto.randomUUID()}`,
      commands: [
        {
          kind: 'reviseAssertion',
          assertionId: anaJob,
          expectedRevision: 1,
          validity: { kind: 'interval', from: year('2015'), to: year('2017') },
        },
      ],
    })
    const report = await refreshDerivations(handle.db, world.ownerId)
    expect(report.withdrawn).toBe(1)
    const [withdrawn] = await derivations()
    expect(withdrawn?.state).toBe('withdrawn')
    expect((await listPossibleConnections(handle.db, world.ownerId, { limit: 5 })).total).toBe(0)
  })

  it('records a confirmed conclusion as the owner’s inferred claim, and “not true” as their statement', async () => {
    const [ana, ben, cleo, yard, school, dara] = await entities(
      ['Ana Ruel', 'core.person'],
      ['Ben Oster', 'core.person'],
      ['Cleo Varga', 'core.person'],
      ['Tessel Yard', 'core.organization'],
      ['Harbour College', 'core.organization'],
      ['Dara Moss', 'core.person'],
    )
    await relate(
      'core.employment',
      { employee: ana!, employer: yard! },
      { from: '2020', to: '2023' },
    )
    await relate('core.employment', { employee: ben!, employer: yard! }, { from: '2021' })
    await relate(
      'core.education',
      { student: dara!, institution: school! },
      { from: '2008', to: '2011' },
    )
    await relate(
      'core.education',
      { student: cleo!, institution: school! },
      { from: '2010', to: '2013' },
    )
    await refreshDerivations(handle.db, world.ownerId)

    const open = await listPossibleConnections(handle.db, world.ownerId, { limit: 5 })
    expect(open.items.map((item) => item.headline).sort()).toEqual([
      'Ana Ruel and Ben Oster were colleagues at Tessel Yard',
      'Cleo Varga and Dara Moss studied together at Harbour College',
    ])
    const colleagues = open.items.find((item) => item.headline.startsWith('Ana'))!
    const classmates = open.items.find((item) => item.headline.startsWith('Cleo'))!

    await confirmDerivation(world.context, colleagues.id)
    await rejectDerivation(world.context, classmates.id)

    const claims = await handle.db
      .selectFrom('derivations as dv')
      .innerJoin('assertions as a', 'a.id', 'dv.assertion_id')
      .innerJoin('assertion_revisions as ar', (join) =>
        join.onRef('ar.assertion_id', '=', 'a.id').onRef('ar.revision', '=', 'a.current_revision'),
      )
      .select(['dv.state', 'ar.basis', 'ar.polarity', 'ar.asserted_by_id', 'ar.valid_from_date'])
      .orderBy('dv.state')
      .execute()
    expect(claims).toEqual([
      {
        state: 'confirmed',
        basis: 'inferred',
        polarity: 'positive',
        asserted_by_id: world.ownerId,
        valid_from_date: '2021-01-01',
      },
      {
        state: 'rejected',
        basis: 'stated',
        polarity: 'negative',
        asserted_by_id: world.ownerId,
        valid_from_date: null,
      },
    ])
    // Neither is offered again, and a recompute leaves both answers alone.
    expect(await refreshDerivations(handle.db, world.ownerId)).toEqual({
      created: 0,
      revived: 0,
      withdrawn: 0,
    })
    expect((await listPossibleConnections(handle.db, world.ownerId, { limit: 5 })).total).toBe(0)
    await expect(confirmDerivation(world.context, classmates.id)).rejects.toMatchObject({
      code: 'CONFLICT',
    })
  })

  it('follows part-of chains without restating what is known', async () => {
    const [pier, basin, harbour, town] = await entities(
      ['Pier four', 'core.place'],
      ['North basin', 'core.place'],
      ['Ostra harbour', 'core.place'],
      ['Ostra', 'core.place'],
    )
    await relate('core.part_of', { part: pier!, whole: basin! })
    await relate('core.part_of', { part: basin!, whole: harbour! })
    await relate('core.part_of', { part: harbour!, whole: town! })
    await relate('core.part_of', { part: pier!, whole: town! })
    await refreshDerivations(handle.db, world.ownerId)
    const open = await listPossibleConnections(handle.db, world.ownerId, { limit: 10 })
    expect(open.items.map((item) => item.headline).sort()).toEqual([
      'North basin is part of Ostra',
      'Pier four is part of Ostra harbour',
    ])
  })

  it('says only "possibly" when the dates allow an overlap but do not prove one', async () => {
    const [ana, ben, cleo, yard] = await entities(
      ['Ana Ruel', 'core.person'],
      ['Ben Oster', 'core.person'],
      ['Cleo Varga', 'core.person'],
      ['Tessel Yard', 'core.organization'],
    )
    // Ana left some time in 2022 and Ben joined some time in 2022; Cleo's end is not known.
    await relate(
      'core.employment',
      { employee: ana!, employer: yard! },
      { from: '2019', to: '2022' },
    )
    await relate(
      'core.employment',
      { employee: ben!, employer: yard! },
      { from: '2022', to: '2024' },
    )
    await relate('core.employment', { employee: cleo!, employer: yard! }, { from: '2018' })
    await refreshDerivations(handle.db, world.ownerId)
    const rows = await derivations()
    expect(rows.map((row) => [row.label, row.explanation]).sort()).toEqual([
      [
        'plausible',
        'Ana Ruel and Ben Oster both worked at Tessel Yard, perhaps at the same time (around 2022).',
      ],
      [
        'plausible',
        'Ana Ruel and Cleo Varga both worked at Tessel Yard, perhaps at the same time (around 2019–2022).',
      ],
      [
        'plausible',
        'Ben Oster and Cleo Varga both worked at Tessel Yard, perhaps at the same time (around 2022–2024).',
      ],
    ])
  })

  it('keeps a judged hypothesis only when the judge cites what it was given', async () => {
    const [ana, ben, cleo, dov, meetup, talk] = await entities(
      ['Ana Ruel', 'core.person'],
      ['Ben Oster', 'core.person'],
      ['Cleo Varga', 'core.person'],
      ['Dov Hale', 'core.person'],
      ['Tide meetup', 'core.event'],
      ['Quay talk', 'core.event'],
    )
    const source = await captureSource(world.context, {
      text: 'Ana Ruel and Ben Oster were both at the Tide meetup.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: `source-${crypto.randomUUID()}`,
    })
    for (const [person, excerpt] of [
      [ana!, 'Ana Ruel'],
      [ben!, 'Ben Oster'],
    ] as const) {
      await relate(
        'core.participation',
        { participant: person, event: meetup! },
        {
          evidence: { sourceRevisionId: source.sourceRevisionId, excerpt },
        },
      )
    }
    for (const person of [cleo!, dov!])
      await relate('core.participation', { participant: person, event: talk! })

    let failing = true
    const provider: AiProvider = {
      name: 'test',
      model: 'judge',
      embeddingModel: null,
      async chat(request) {
        const user = request.messages.at(-1)?.content ?? ''
        if (user.includes('Ana Ruel')) {
          // Relies on one of the two facts it was shown.
          return {
            content: JSON.stringify({
              verdict: 'plausible',
              label: 'plausible',
              explanation: 'You noted Ana at the Tide meetup.',
              premises: ['F1'],
            }),
            toolCalls: [],
          }
        }
        if (failing) throw new Error('The model is unreachable')
        return {
          content: JSON.stringify({
            verdict: 'plausible',
            label: 'plausible',
            explanation: 'Invented support.',
            premises: ['F9'],
          }),
          toolCalls: [],
        }
      },
      async embed() {
        return []
      },
      async probe() {
        return true
      },
    }
    // A failed call leaves nothing behind, so the question is asked again.
    expect((await reflect(world.context, provider)).hypotheses).toMatchObject({
      judged: 2,
      plausible: 1,
      failed: 1,
    })
    expect((await derivations()).filter((row) => row.participant_ids.includes(cleo!))).toEqual([])
    failing = false
    expect((await reflect(world.context, provider)).hypotheses).toMatchObject({
      judged: 1,
      unsupported: 1,
    })
    const rows = await derivations()
    const kept = rows.find((row) => row.participant_ids.includes(ana!))
    expect(kept).toMatchObject({ kind: 'hypothesis', label: 'plausible', state: 'current' })
    expect(rows.find((row) => row.participant_ids.includes(cleo!))?.state).toBe('unsupported')
    // Judged once on these premises, even though the judge cited only one: nothing is asked again.
    expect((await reflect(world.context, provider)).hypotheses.judged).toBe(0)

    // Confirming records the owner's own "knows", with the quote it rests on.
    await confirmDerivation(world.context, kept!.id)
    const recorded = await handle.db
      .selectFrom('derivations as dv')
      .innerJoin('assertions as a', 'a.id', 'dv.assertion_id')
      .innerJoin('assertion_revisions as ar', (join) =>
        join.onRef('ar.assertion_id', '=', 'a.id').onRef('ar.revision', '=', 'a.current_revision'),
      )
      .innerJoin('propositions as p', 'p.id', 'ar.proposition_id')
      .innerJoin('relation_participants as rp', 'rp.relation_revision_id', 'p.relation_revision_id')
      .innerJoin('evidence as e', 'e.assertion_revision_id', 'ar.id')
      .select(['rp.role_key', 'rp.object_id', 'e.excerpt', 'ar.basis'])
      .where('dv.id', '=', kept!.id)
      .orderBy('rp.role_key')
      .execute()
    expect(new Set(recorded.map((row) => row.role_key))).toEqual(new Set(['contact', 'subject']))
    expect(new Set(recorded.map((row) => row.object_id))).toEqual(new Set([ana!, ben!]))
    expect([...new Set(recorded.map((row) => row.excerpt))]).toHaveLength(1)
    expect(recorded[0]?.basis).toBe('inferred')

    // Once a note records how two people know each other, the suggestion has nothing to add.
    await relate('core.knows', { subject: cleo!, contact: dov! })
    await refreshDerivations(handle.db, world.ownerId)
    const settled = (await derivations()).find((row) => row.participant_ids.includes(cleo!))
    expect(settled).toMatchObject({ state: 'withdrawn', state_reason: 'Now recorded in a note' })
  })
})
