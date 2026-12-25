import { captureSource, runCommands } from '@datum/application'
import type { ExtractionResult } from '@datum/contracts'
import type { DatabaseHandle } from '@datum/database'
import {
  type AiProvider,
  approveProposal,
  auditIntegrity,
  interpretSource,
  repairIntegrity,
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

async function entity(label: string, typeKey: string): Promise<string> {
  const created = await runCommands(world.context, {
    idempotencyKey: `integrity-entity-${crypto.randomUUID()}`,
    commands: [{ kind: 'createEntity', label, typeKeys: [typeKey] }],
  })
  const object = created.affectedObjects.find((item) => item.kind === 'entity')
  if (!object) throw new Error('entity not created')
  return object.id
}

async function education(student: string, school: string, from: string, to: string) {
  await runCommands(world.context, {
    idempotencyKey: `integrity-education-${crypto.randomUUID()}`,
    commands: [
      {
        kind: 'recordRelation',
        typeKey: 'core.education',
        roles: { student: { entityId: student }, institution: { entityId: school } },
        basis: 'stated',
        status: 'accepted',
        modality: 'actual',
        polarity: 'positive',
        validity: {
          kind: 'interval',
          from: { kind: 'date', value: from, precision: 'month' },
          to: { kind: 'date', value: to, precision: 'month' },
        },
      },
    ],
  })
}

async function educationAssertions(): Promise<
  Array<{ relationId: string; assertionId: string; revision: number; status: string }>
> {
  const rows = await sql<{
    relation_id: string
    assertion_id: string
    revision: number
    status: string
  }>`
    SELECT rr.relation_id, a.id AS assertion_id, a.current_revision AS revision, ar.status
      FROM assertions a
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN propositions p ON p.id = ar.proposition_id AND p.kind = 'relation'
      JOIN relation_revisions rr ON rr.id = p.relation_revision_id
      JOIN relations r ON r.id = rr.relation_id
      JOIN definitions d ON d.id = r.definition_id
     WHERE d.key = 'core.education'
     ORDER BY ar.valid_from_date
  `.execute(handle.db)
  return rows.rows.map((row) => ({
    relationId: row.relation_id,
    assertionId: row.assertion_id,
    revision: row.revision,
    status: row.status,
  }))
}

function providerReturning(value: ExtractionResult): AiProvider {
  return {
    name: 'fake',
    model: 'fake-model',
    embeddingModel: null,
    async chat() {
      return { content: JSON.stringify(value), toolCalls: [] }
    },
    async embed() {
      return []
    },
    async probe() {
      return true
    },
  }
}

describe('integrity audit and repair', () => {
  it('restores separate stints that an earlier cleanup merged into one', async () => {
    const student = await entity('Petra Holm', 'core.person')
    const school = await entity('Nordvik Academy', 'core.organization')
    await education(student, school, '2010-09', '2012-06')
    await education(student, school, '2018-09', '2020-06')
    const [first, second] = await educationAssertions()
    if (!first || !second) throw new Error('fixture relations missing')

    // Exactly what the earlier cleanup wrote: widen the survivor, retract the other stint.
    await runCommands(world.context, {
      idempotencyKey: 'legacy-relations-dedupe',
      note: 'Retract duplicate relation assertions and merge their evidence',
      commands: [
        {
          kind: 'reviseAssertion',
          assertionId: first.assertionId,
          expectedRevision: first.revision,
          validity: {
            kind: 'interval',
            from: { kind: 'date', value: '2010-09', precision: 'month' },
            to: { kind: 'date', value: '2020-06', precision: 'month' },
          },
          note: 'Merged evidence and validity from duplicate relations',
        },
        {
          kind: 'retractAssertion',
          assertionId: second.assertionId,
          expectedRevision: second.revision,
          reason: `Duplicate of relation ${first.relationId}`,
        },
      ],
    })

    const report = await auditIntegrity(world.context)
    const stints = report.items.filter((item) => item.kind === 'stints')
    expect(stints).toHaveLength(1)
    expect(stints[0]?.repairable).toBe(true)
    expect(stints[0]?.details.periods).toEqual(['2010-09 – 2012-06', '2018-09 – 2020-06'])

    const before = await educationAssertions()
    expect(before.map((row) => row.status)).toEqual(['accepted', 'retracted'])

    const result = await repairIntegrity(world.context, [stints[0]?.id ?? ''])
    expect(result.applied).toHaveLength(1)

    const restored = await sql<{ status: string; from: string; to: string }>`
      SELECT ar.status, ar.valid_from->>'value' AS from, ar.valid_to->>'value' AS to
        FROM assertions a
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
       WHERE a.id IN (${first.assertionId}::uuid, ${second.assertionId}::uuid)
       ORDER BY ar.valid_from_date
    `.execute(handle.db)
    expect(restored.rows).toEqual([
      { status: 'accepted', from: '2010-09', to: '2012-06' },
      { status: 'accepted', from: '2018-09', to: '2020-06' },
    ])
    expect((await auditIntegrity(world.context)).counts.stints).toBe(0)
  })

  it('finds a name attached by an automatic link and removes it on request', async () => {
    const person = await entity('Oskar Lindqvist', 'core.person')
    const captured = await captureSource(world.context, {
      text: 'Oskar called. Maybe he will visit in spring.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: `integrity-${crypto.randomUUID()}`,
    })
    // A mixed capture: the stated call is applied automatically, the possibility waits.
    await interpretSource(world.context, {
      sourceRevisionId: captured.sourceRevisionId,
      provider: providerReturning({
        summary: 'A call and a possible visit',
        entities: [{ tempId: 'o', label: 'Oskar', types: ['core.person'], existingId: person }],
        relations: [],
        claims: [
          {
            subject: { kind: 'temp', id: 'o' },
            property: 'core.note',
            value: { kind: 'text', value: 'Called' },
            basis: 'stated',
            modality: 'actual',
            polarity: 'positive',
            evidence: [{ quote: 'Oskar called', relation: 'supports' }],
          },
          {
            subject: { kind: 'temp', id: 'o' },
            property: 'core.note',
            value: { kind: 'text', value: 'May visit in spring' },
            basis: 'stated',
            modality: 'possible',
            polarity: 'positive',
            evidence: [{ quote: 'Maybe he will visit in spring', relation: 'supports' }],
          },
        ],
        updates: [],
        unresolved: [],
        suggestedDefinitions: [],
        clarifications: [],
        warnings: [],
      }),
      autoIntegrate: true,
    })
    const automatic = await handle.db
      .selectFrom('changesets')
      .select('id')
      .where('kind', '=', 'interpretation_auto')
      .executeTakeFirstOrThrow()
    // The state earlier versions could leave behind: the model's mislabel kept as a name.
    await handle.db
      .insertInto('identity_aliases')
      .values({
        entity_id: person,
        label: 'Benedikt',
        normalized: 'benedikt',
        kind: 'alias',
        created_changeset_id: automatic.id,
      })
      .execute()

    const report = await auditIntegrity(world.context)
    const aliases = report.items.filter((item) => item.kind === 'alias')
    expect(aliases.map((item) => item.details.alias)).toEqual(['Benedikt'])

    await repairIntegrity(world.context, [aliases[0]?.id ?? ''])
    const names = await handle.db
      .selectFrom('identity_aliases')
      .select('label')
      .where('entity_id', '=', person)
      .execute()
    expect(names.map((row) => row.label)).toEqual(['Oskar Lindqvist'])
    const removal = await handle.db
      .selectFrom('change_items')
      .select(['label', 'payload'])
      .where('kind', '=', 'alias_removed')
      .executeTakeFirstOrThrow()
    expect(removal.label).toBe('Benedikt')
  })

  it('reports links to identities a note never names, and possible duplicates', async () => {
    const person = await entity('Oskar Lindqvist', 'core.person')
    await entity('Oskar', 'core.person')
    const text = 'Someone at the studio knows pottery glazing.'
    const captured = await captureSource(world.context, {
      text,
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: `integrity-${crypto.randomUUID()}`,
    })
    const interpreted = await interpretSource(world.context, {
      sourceRevisionId: captured.sourceRevisionId,
      provider: providerReturning({
        summary: 'A skill',
        entities: [{ tempId: 'skill', label: 'pottery glazing', types: ['core.skill'] }],
        relations: [
          {
            type: 'core.expertise',
            roles: {
              person: { kind: 'existing', id: person },
              skill: { kind: 'temp', id: 'skill' },
            },
            properties: [],
            basis: 'stated',
            modality: 'actual',
            polarity: 'positive',
            evidence: [
              { quote: 'Someone at the studio knows pottery glazing', relation: 'supports' },
            ],
          },
        ],
        claims: [],
        updates: [],
        unresolved: [],
        suggestedDefinitions: [],
        clarifications: [],
        warnings: [],
      }),
      autoIntegrate: true,
    })
    expect(interpreted.requiresReview).toBe(true)
    if (!interpreted.proposalId) throw new Error('expected a proposal')
    await approveProposal(world.context, interpreted.proposalId)

    const report = await auditIntegrity(world.context)
    const links = report.items.filter((item) => item.kind === 'link')
    expect(links).toHaveLength(1)
    expect(links[0]?.details.entityId).toBe(person)
    expect(links[0]?.repairable).toBe(false)
    const names = report.items.filter((item) => item.kind === 'names')
    expect(names).toHaveLength(1)
    expect(names[0]?.summary).toContain('Oskar Lindqvist')
  })

  it('lists accepted claims someone else made, which now read as theirs', async () => {
    const teller = await entity('Ines Garro', 'core.person')
    const student = await entity('Paul Venn', 'core.person')
    const school = await entity('Delft Lyceum', 'core.organization')
    await runCommands(world.context, {
      idempotencyKey: `integrity-attributed-${crypto.randomUUID()}`,
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.education',
          roles: { student: { entityId: student }, institution: { entityId: school } },
          basis: 'reported',
          status: 'accepted',
          assertedById: teller,
        },
      ],
    })
    await education(student, school, '2001-09', '2005-06')
    const attributed = (await auditIntegrity(world.context)).items.filter(
      (item) => item.kind === 'attributed',
    )
    expect(attributed.map((item) => item.summary)).toEqual([
      'Ines Garro says (Education): no quote',
    ])
    expect(attributed[0]?.repairable).toBe(false)
  })

  it("lists one person's claim a cleanup folded into someone else's", async () => {
    const teller = await entity('Ines Garro', 'core.person')
    const member = await entity('Paul Venn', 'core.person')
    const club = await entity('Rowing club Hollandia', 'core.organization')
    const roles = { member: { entityId: member }, organization: { entityId: club } }
    for (const assertedById of [null, teller]) {
      await runCommands(world.context, {
        idempotencyKey: `integrity-voices-${crypto.randomUUID()}`,
        commands: [
          {
            kind: 'recordRelation',
            typeKey: 'core.membership',
            roles,
            basis: assertedById ? 'reported' : 'stated',
            status: assertedById ? 'unverified' : 'accepted',
            ...(assertedById ? { assertedById } : {}),
          },
        ],
      })
    }
    const kept = await sql<{ relation_id: string }>`
      SELECT rr.relation_id FROM relation_revisions rr
        JOIN propositions p ON p.relation_revision_id = rr.id
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id
       WHERE ar.asserted_by_id IS DISTINCT FROM ${teller}
    `.execute(handle.db)
    const theirs = await handle.db
      .selectFrom('assertion_revisions')
      .select('assertion_id')
      .where('asserted_by_id', '=', teller)
      .executeTakeFirstOrThrow()
    // What a cleanup before 1.4 did: it retracted her claim as a duplicate of the owner's.
    await runCommands(world.context, {
      idempotencyKey: `integrity-voices-${crypto.randomUUID()}`,
      commands: [
        {
          kind: 'retractAssertion',
          assertionId: theirs.assertion_id,
          expectedRevision: 1,
          reason: `Duplicate of relation ${kept.rows[0]?.relation_id}`,
        },
      ],
    })
    const voices = (await auditIntegrity(world.context)).items.filter(
      (item) => item.kind === 'voices',
    )
    expect(voices.map((item) => item.details)).toEqual([{ assertionId: theirs.assertion_id }])
    expect(voices[0]?.summary).toMatch(/^Ines Garro's word on .* was folded into You's/)
  })

  it("marks someone else's claim that absorbed the owner's own later statement", async () => {
    const teller = await entity('Ines Garro', 'core.person')
    const member = await entity('Paul Venn', 'core.person')
    const club = await entity('Rowing club Hollandia', 'core.organization')
    await runCommands(world.context, {
      idempotencyKey: `integrity-folded-${crypto.randomUUID()}`,
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.membership',
          roles: { member: { entityId: member }, organization: { entityId: club } },
          basis: 'reported',
          status: 'unverified',
          assertedById: teller,
        },
      ],
    })
    const held = await handle.db
      .selectFrom('assertion_revisions')
      .select(['assertion_id'])
      .where('asserted_by_id', '=', teller)
      .executeTakeFirstOrThrow()
    // What 1.3.6 did when the owner later stated the same connection: it revised her claim.
    await runCommands(world.context, {
      idempotencyKey: `integrity-folded-${crypto.randomUUID()}`,
      commands: [
        {
          kind: 'reviseAssertion',
          assertionId: held.assertion_id,
          expectedRevision: 1,
          basis: 'stated',
          status: 'accepted',
          note: 'Merged a stronger statement into the existing relation',
        },
      ],
    })
    const [item] = (await auditIntegrity(world.context)).items.filter(
      (entry) => entry.kind === 'attributed',
    )
    expect(item?.details).toEqual({ assertionId: held.assertion_id, ownerToo: true })
    expect(item?.summary).toContain('a later note of yours says it too')
  })

  it('points out a promise that took in another one', async () => {
    const other = await entity('Joined Person', 'core.person')
    const note = (text: string) =>
      captureSource(world.context, {
        text,
        sourceKind: 'capture',
        interpret: false,
        idempotencyKey: `integrity-joined-${text}`,
      })
    const first = await note('Send the drawings.')
    const second = await note('Return the drill.')
    const own = {
      basis: 'stated',
      status: 'accepted',
      modality: 'intended',
      polarity: 'positive',
    } as const
    const action = (value: string) => ({
      propertyKey: 'core.action',
      value: { kind: 'text', value } as const,
    })
    const made = await runCommands(world.context, {
      idempotencyKey: 'integrity-joined-promise',
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.commitment',
          roles: { committer: { entityId: world.ownerId }, beneficiary: { entityId: other } },
          properties: [action('Send the drawings')],
          ...own,
          evidence: [{ sourceRevisionId: first.sourceRevisionId, excerpt: 'Send the drawings.' }],
        },
      ],
    })
    const joined = async () =>
      (await auditIntegrity(world.context)).items.filter((item) => item.kind === 'joined')
    expect(await joined()).toEqual([])
    await runCommands(world.context, {
      idempotencyKey: 'integrity-joined-second',
      commands: [
        {
          kind: 'recordProperty',
          subjectId: made.affectedObjects.find((item) => item.kind === 'relation')?.id ?? '',
          ...action('Return the drill'),
          ...own,
          evidence: [{ sourceRevisionId: second.sourceRevisionId, excerpt: 'Return the drill.' }],
        },
      ],
    })
    const [item] = await joined()
    expect(item?.repairable).toBe(false)
    expect(item?.summary).toContain('Return the drill.')
  })
})
