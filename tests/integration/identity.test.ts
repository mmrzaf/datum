import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { captureSource, deletionPreview, runCommands } from '@datum/application'
import { semanticQuerySchema } from '@datum/contracts'
import type { DatabaseHandle } from '@datum/database'
import { auditIntegrity, findPossibleDuplicates } from '@datum/intelligence'
import { executeQuery } from '@datum/query'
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

async function createPair() {
  const created = await runCommands(world.context, {
    idempotencyKey: `identity-${crypto.randomUUID()}`,
    commands: [
      {
        kind: 'createEntity',
        label: 'Merge A',
        typeKeys: ['core.person'],
        description: 'A test person',
      },
      { kind: 'createEntity', label: 'Merge B', typeKeys: ['core.person'] },
    ],
  })
  const entities = created.affectedObjects.filter((object) => object.kind === 'entity')
  return { a: entities[0]!.id, b: entities[1]!.id }
}

async function namesOf(entityId: string): Promise<string[]> {
  const rows = await handle.db
    .selectFrom('identity_aliases')
    .select('label')
    .where('entity_id', '=', entityId)
    .orderBy('label')
    .execute()
  return rows.map((row) => row.label)
}

async function committedSeq(): Promise<number> {
  const row = await sql<{ seq: string }>`
    SELECT COALESCE(max(committed_seq), 0)::text AS seq FROM changesets
  `.execute(handle.db)
  return Number(row.rows[0]?.seq ?? 0)
}

async function employersOf(personId: string, knownAtSeq?: number): Promise<string[]> {
  const query = semanticQuerySchema.parse({
    version: 1,
    patterns: [
      { kind: 'entity', bind: 'employer', types: ['core.organization'] },
      {
        kind: 'relation',
        type: 'core.employment',
        roles: {
          employee: { kind: 'object', id: personId },
          employer: { kind: 'var', name: 'employer' },
        },
      },
    ],
    select: [{ kind: 'label', term: { kind: 'var', name: 'employer' }, as: 'employer' }],
    scope: knownAtSeq !== undefined ? { knownAt: { seq: knownAtSeq } } : {},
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
  return result.data.map((row) => String(row.employer))
}

async function currentClaim(assertionId: string) {
  const row = await sql<{
    status: string
    subject_id: string | null
    asserted_by_id: string | null
    reported_by_id: string | null
    contexts: string[]
  }>`
    SELECT ar.status, p.subject_id, ar.asserted_by_id, ar.reported_by_id,
           ARRAY(SELECT ac.object_id::text FROM assertion_contexts ac
                  WHERE ac.assertion_revision_id = ar.id ORDER BY 1) AS contexts
      FROM assertions a
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN propositions p ON p.id = ar.proposition_id
     WHERE a.id = ${assertionId}
  `.execute(handle.db)
  return row.rows[0]!
}

describe('identity lifecycle', () => {
  it('merges without rewriting what was known before, and unmerges exactly what it changed', async () => {
    const created = await runCommands(world.context, {
      idempotencyKey: `merge-history-${crypto.randomUUID()}`,
      commands: [
        { kind: 'createEntity', label: 'Ilse Varn', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'I. Varn', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Corvel Yards', typeKeys: ['core.organization'] },
        { kind: 'createEntity', label: 'Pell Oduya', typeKeys: ['core.person'] },
      ],
    })
    const id = (label: string) => created.affectedObjects.find((o) => o.label === label)!.id
    const [from, into, yard, pell] = [
      id('Ilse Varn'),
      id('I. Varn'),
      id('Corvel Yards'),
      id('Pell Oduya'),
    ]
    const recorded = await runCommands(world.context, {
      idempotencyKey: `merge-history-claims-${crypto.randomUUID()}`,
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.employment',
          roles: { employee: { entityId: from }, employer: { entityId: yard } },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
        {
          kind: 'recordRelation',
          typeKey: 'core.knows',
          roles: { subject: { entityId: from }, contact: { entityId: into } },
          basis: 'stated',
          status: 'unverified',
          modality: 'actual',
          polarity: 'positive',
        },
        {
          kind: 'recordProperty',
          subjectId: pell,
          propertyKey: 'core.description',
          value: { kind: 'text', value: 'Rows on Sundays' },
          basis: 'reported',
          assertedById: from,
          reportedById: into,
          contextIds: [from, into],
        },
      ],
    })
    const claimIds = recorded.affectedObjects.filter((o) => o.kind === 'assertion').map((o) => o.id)
    const knowsRelation = recorded.affectedObjects.filter((o) => o.kind === 'relation')[1]!.id
    const knowsClaim = await sql<{ id: string }>`
      SELECT a.id FROM assertions a JOIN propositions p ON p.id = a.current_proposition_id
       WHERE p.relation_id = ${knowsRelation}
    `.execute(handle.db)
    const reportClaim = (
      await Promise.all(
        claimIds.map(async (claimId) => ({ claimId, row: await currentClaim(claimId) })),
      )
    ).find((claim) => claim.row.subject_id === pell)!.claimId
    const before = await committedSeq()

    await runCommands(world.context, {
      idempotencyKey: `merge-history-merge-${crypto.randomUUID()}`,
      commands: [{ kind: 'mergeEntities', fromId: from, intoId: into }],
    })
    expect(await employersOf(into)).toEqual(['Corvel Yards'])
    expect(await employersOf(from)).toEqual([])
    // Read as of before the merge, the job still belongs to the identity known then.
    expect(await employersOf(from, before)).toEqual(['Corvel Yards'])
    expect(await employersOf(into, before)).toEqual([])
    // Knowing each other would make the survivor know itself.
    expect((await currentClaim(knowsClaim.rows[0]!.id)).status).toBe('retracted')
    const merged = await currentClaim(reportClaim)
    expect(merged.asserted_by_id).toBe(into)
    expect(merged.reported_by_id).toBe(into)
    expect(merged.contexts).toEqual([into])
    const audit = await auditIntegrity(world.context)
    expect(audit.counts.merge).toBe(0)

    const mapping = await handle.db
      .selectFrom('identity_mappings')
      .select('id')
      .where('reverted_at', 'is', null)
      .executeTakeFirstOrThrow()
    await runCommands(world.context, {
      idempotencyKey: `merge-history-unmerge-${crypto.randomUUID()}`,
      commands: [{ kind: 'unmergeEntities', mappingId: mapping.id }],
    })
    expect(await employersOf(from)).toEqual(['Corvel Yards'])
    expect(await employersOf(into)).toEqual([])
    expect((await currentClaim(knowsClaim.rows[0]!.id)).status).toBe('unverified')
    const restored = await currentClaim(reportClaim)
    expect(restored.asserted_by_id).toBe(from)
    // The survivor reported it before the merge, and still does.
    expect(restored.reported_by_id).toBe(into)
    expect(restored.contexts).toEqual([from, into].sort())
    expect(await namesOf(into)).toEqual(['I. Varn'])
  })

  it('offers identities that could be one, with reasons, until the owner decides', async () => {
    const created = await runCommands(world.context, {
      idempotencyKey: `duplicates-${crypto.randomUUID()}`,
      commands: [
        {
          kind: 'createEntity',
          label: 'Daniel Weber',
          typeKeys: ['core.person'],
          description: 'Repairs ferries at the harbour',
        },
        {
          kind: 'createEntity',
          label: 'Daniel',
          typeKeys: ['core.person'],
          description: 'Knows everything about ferries',
        },
        { kind: 'createEntity', label: 'Daniel Ross', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Marta Quell', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Marta Quell', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Ivo Brandt', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Ivo', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Ivo', typeKeys: ['core.organization'] },
      ],
    })
    const entities = created.affectedObjects.filter((o) => o.kind === 'entity')
    const ids = (label: string) => entities.filter((o) => o.label === label).map((o) => o.id)
    await runCommands(world.context, {
      idempotencyKey: `duplicates-knows-${crypto.randomUUID()}`,
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.knows',
          roles: {
            subject: { entityId: ids('Ivo Brandt')[0]! },
            contact: { entityId: ids('Ivo').find((id) => id !== ids('Ivo')[1])! },
          },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    })
    const pairs = async () =>
      (await findPossibleDuplicates(handle.db, world.ownerId)).map(
        (duplicate) =>
          `${duplicate.merge.label} → ${duplicate.keep.label}: ${duplicate.reasons.join('; ')}`,
      )
    // "Daniel" fits two fuller names; only shared words single out Daniel Weber. People who know
    // each other are two people, and a person is no organization.
    expect(await pairs()).toEqual([
      'Marta Quell → Marta Quell: Both are called “Marta Quell”',
      'Daniel → Daniel Weber: “Daniel” could be short for “Daniel Weber”; Both described with ferries',
    ])

    const [first, second] = ids('Marta Quell') as [string, string]
    await runCommands(world.context, {
      idempotencyKey: `duplicates-distinct-${crypto.randomUUID()}`,
      commands: [{ kind: 'markDistinct', firstId: second, secondId: first }],
    })
    expect((await pairs()).map((pair) => pair.split(':')[0])).toEqual(['Daniel → Daniel Weber'])

    // The answer follows a merge: the second stays apart from what the first became.
    const more = await runCommands(world.context, {
      idempotencyKey: `duplicates-more-${crypto.randomUUID()}`,
      commands: [{ kind: 'createEntity', label: 'Marta Quell', typeKeys: ['core.person'] }],
    })
    const third = more.affectedObjects.find((object) => object.kind === 'entity')!.id
    await runCommands(world.context, {
      idempotencyKey: `duplicates-merge-${crypto.randomUUID()}`,
      commands: [{ kind: 'mergeEntities', fromId: first, intoId: third }],
    })
    expect((await pairs()).map((pair) => pair.split(':')[0])).toEqual(['Daniel → Daniel Weber'])
  })

  it('moves a fact that refers to the merged identity, and moves it back', async () => {
    const created = await runCommands(world.context, {
      idempotencyKey: `merge-reference-${crypto.randomUUID()}`,
      commands: [
        { kind: 'createEntity', label: 'Quay Freight', typeKeys: ['core.organization'] },
        { kind: 'createEntity', label: 'inland shipping', typeKeys: ['core.concept'] },
        { kind: 'createEntity', label: 'inland waterway shipping', typeKeys: ['core.concept'] },
      ],
    })
    const id = (label: string) => created.affectedObjects.find((o) => o.label === label)!.id
    const [firm, from, into] = [
      id('Quay Freight'),
      id('inland shipping'),
      id('inland waterway shipping'),
    ]
    const recorded = await runCommands(world.context, {
      idempotencyKey: `merge-reference-claim-${crypto.randomUUID()}`,
      commands: [
        {
          kind: 'recordProperty',
          subjectId: firm,
          propertyKey: 'core.industry',
          value: { kind: 'reference', id: from },
        },
      ],
    })
    const claim = recorded.affectedObjects.find((o) => o.kind === 'assertion')!.id
    const referenced = async () => {
      const row = await sql<{ reference_id: string }>`
        SELECT v.reference_id
          FROM assertions a
          JOIN propositions p ON p.id = a.current_proposition_id
          JOIN "values" v ON v.id = p.value_id
         WHERE a.id = ${claim}
      `.execute(handle.db)
      return row.rows[0]?.reference_id
    }
    await runCommands(world.context, {
      idempotencyKey: `merge-reference-merge-${crypto.randomUUID()}`,
      commands: [{ kind: 'mergeEntities', fromId: from, intoId: into }],
    })
    expect(await referenced()).toBe(into)
    expect((await currentClaim(claim)).subject_id).toBe(firm)
    const mapping = await handle.db
      .selectFrom('identity_mappings')
      .select('id')
      .where('reverted_at', 'is', null)
      .executeTakeFirstOrThrow()
    await runCommands(world.context, {
      idempotencyKey: `merge-reference-unmerge-${crypto.randomUUID()}`,
      commands: [{ kind: 'unmergeEntities', mappingId: mapping.id }],
    })
    expect(await referenced()).toBe(from)
  })

  it('unmerges a merge recorded before merges kept history', async () => {
    const { a, b } = await createPair()
    const claim = await sql<{ assertion_id: string; proposition_id: string }>`
      SELECT a.id AS assertion_id, p.id AS proposition_id
        FROM assertions a JOIN propositions p ON p.id = a.current_proposition_id
       WHERE p.subject_id = ${a} AND p.kind = 'property'
    `.execute(handle.db)
    const aliases = await handle.db
      .selectFrom('identity_aliases')
      .select(['id', 'is_preferred'])
      .where('entity_id', '=', a)
      .execute()
    // What the earlier merge did: rewrite rows in place and record what it touched.
    await handle.db
      .updateTable('identity_aliases')
      .set({ entity_id: b, is_preferred: false })
      .where('entity_id', '=', a)
      .execute()
    await handle.db
      .updateTable('propositions')
      .set({ subject_id: b, content_hash: `rewritten-${b}` })
      .where('id', '=', claim.rows[0]!.proposition_id)
      .execute()
    await handle.db
      .insertInto('identity_mappings')
      .values({
        id: crypto.randomUUID(),
        from_entity_id: a,
        to_entity_id: b,
        payload: JSON.stringify({
          mappingId: 'earlier',
          aliasIds: aliases.map((alias) => alias.id),
          aliasPreferred: Object.fromEntries(
            aliases.map((alias) => [alias.id, alias.is_preferred]),
          ),
          assertionIds: [claim.rows[0]!.assertion_id],
          propositionIds: [claim.rows[0]!.proposition_id],
          relationParticipantIds: [],
          perspectiveRevisionIds: [],
          contextRevisionIds: [],
          valueIds: [],
        }),
      })
      .execute()
    const audit = await auditIntegrity(world.context)
    expect(audit.counts.merge).toBe(1)

    const mapping = await handle.db
      .selectFrom('identity_mappings')
      .select('id')
      .where('reverted_at', 'is', null)
      .executeTakeFirstOrThrow()
    await runCommands(world.context, {
      idempotencyKey: `merge-earlier-unmerge-${crypto.randomUUID()}`,
      commands: [{ kind: 'unmergeEntities', mappingId: mapping.id }],
    })
    expect(await namesOf(a)).toEqual(['Merge A'])
    expect((await currentClaim(claim.rows[0]!.assertion_id)).subject_id).toBe(a)
  })

  it('merges and unmerges while restoring aliases', async () => {
    const { a, b } = await createPair()
    const merge = await runCommands(world.context, {
      idempotencyKey: 'merge-1-test',
      commands: [{ kind: 'mergeEntities', fromId: a, intoId: b }],
    })
    expect(merge.status).toBe('committed')
    const mapping = await handle.db
      .selectFrom('identity_mappings')
      .selectAll()
      .where('reverted_at', 'is', null)
      .executeTakeFirstOrThrow()
    // The merged identity keeps its name for knowledge read as of earlier; the survivor answers to it.
    expect(await namesOf(a)).toEqual(['Merge A'])
    expect(await namesOf(b)).toEqual(['Merge A', 'Merge B'])
    await runCommands(world.context, {
      idempotencyKey: 'unmerge-1-test',
      commands: [{ kind: 'unmergeEntities', mappingId: mapping.id }],
    })
    const restored = await sql<{ id: string; label: string }>`
      SELECT id, label FROM v_object_label WHERE id = ${a}::uuid
    `.execute(handle.db)
    expect(restored.rows[0]?.label).toBe('Merge A')
    expect(await namesOf(b)).toEqual(['Merge B'])
    const reverted = await handle.db
      .selectFrom('identity_mappings')
      .select('reverted_at')
      .where('id', '=', mapping.id)
      .executeTakeFirstOrThrow()
    expect(reverted.reverted_at).not.toBeNull()
  })

  it('recognises the same claim on both identities as one after a merge', async () => {
    const created = await runCommands(world.context, {
      idempotencyKey: `identity-same-claim-${crypto.randomUUID()}`,
      commands: [
        {
          kind: 'createEntity',
          label: 'Twin A',
          typeKeys: ['core.person'],
          description: 'Restores clocks',
        },
        {
          kind: 'createEntity',
          label: 'Twin B',
          typeKeys: ['core.person'],
          description: 'Restores clocks',
        },
      ],
    })
    const [a, b] = created.affectedObjects.filter((object) => object.kind === 'entity')
    if (!a || !b) throw new Error('fixture entities missing')
    await runCommands(world.context, {
      idempotencyKey: `identity-same-claim-merge-${crypto.randomUUID()}`,
      commands: [{ kind: 'mergeEntities', fromId: a.id, intoId: b.id }],
    })
    const propositions = await sql<{ count: string }>`
      SELECT count(*)::text AS count
        FROM propositions p
        JOIN definitions d ON d.id = p.definition_id
       WHERE p.subject_id = ${b.id} AND d.key = 'core.description'
    `.execute(handle.db)
    expect(propositions.rows[0]?.count).toBe('1')
  })

  it('splits selected claims into a new identity without erasing history', async () => {
    const created = await runCommands(world.context, {
      idempotencyKey: 'split-create-test',
      commands: [
        {
          kind: 'createEntity',
          label: 'Conflated person',
          typeKeys: ['core.person'],
          description: 'Shared description',
        },
      ],
    })
    const sourceId = created.affectedObjects.find((object) => object.kind === 'entity')!.id
    await runCommands(world.context, {
      idempotencyKey: 'split-claim-1-test',
      commands: [
        {
          kind: 'recordProperty',
          subjectId: sourceId,
          propertyKey: 'core.note',
          value: { kind: 'text', value: 'Claim belonging to the other person' },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    })
    const noteAssertion = await sql<{ assertion_id: string }>`
      SELECT a.id AS assertion_id FROM assertions a
      JOIN propositions p ON p.id = a.current_proposition_id
      JOIN definitions d ON d.id = p.definition_id
      WHERE p.subject_id = ${sourceId} AND d.key = 'core.note'
    `.execute(handle.db)
    const assertionId = noteAssertion.rows[0]!.assertion_id
    const split = await runCommands(world.context, {
      idempotencyKey: 'split-1-test',
      commands: [
        {
          kind: 'splitEntity',
          sourceId,
          label: 'Separate person',
          typeKeys: ['core.person'],
          assertionIds: [assertionId],
          participantIds: [],
        },
      ],
    })
    const newEntityId = split.affectedObjects.find(
      (object) => object.kind === 'entity' && object.label === 'Separate person',
    )?.id
    expect(newEntityId).toBeDefined()
    const current = await sql<{ subject_id: string; revision: number }>`
      SELECT p.subject_id, ar.revision FROM assertions a
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN propositions p ON p.id = ar.proposition_id
      WHERE a.id = ${assertionId}
    `.execute(handle.db)
    expect(current.rows[0]?.subject_id).toBe(newEntityId)
    const revisions = await handle.db
      .selectFrom('assertion_revisions')
      .select('revision')
      .where('assertion_id', '=', assertionId)
      .orderBy('revision', 'asc')
      .execute()
    expect(revisions.map((row) => row.revision)).toEqual([1, 2])
  })

  it('keeps two people with the same name distinct', async () => {
    const created = await runCommands(world.context, {
      idempotencyKey: 'homonym-create',
      commands: [
        { kind: 'createEntity', label: 'Alex Morgan', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Alex Morgan', typeKeys: ['core.person'] },
      ],
    })
    const ids = created.affectedObjects
      .filter((object) => object.kind === 'entity')
      .map((o) => o.id)
    expect(new Set(ids).size).toBe(2)
    const rows = await handle.db
      .selectFrom('identity_aliases')
      .select(['entity_id', 'label'])
      .where('label', '=', 'Alex Morgan')
      .execute()
    expect(new Set(rows.map((row) => row.entity_id)).size).toBe(2)
    const relations = await runCommands(world.context, {
      idempotencyKey: 'homonym-note',
      commands: [
        {
          kind: 'recordProperty',
          subjectId: ids[0]!,
          propertyKey: 'core.note',
          value: { kind: 'text', value: 'First Alex' },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    })
    expect(relations.status).toBe('committed')
    expect(
      await handle.db
        .selectFrom('identity_mappings')
        .select('id')
        .where('reverted_at', 'is', null)
        .execute(),
    ).toEqual([])
  })

  it('refuses merge chains that would make reversal ambiguous', async () => {
    const { a, b } = await createPair()
    const third = await runCommands(world.context, {
      idempotencyKey: 'merge-third-create',
      commands: [{ kind: 'createEntity', label: 'Merge C', typeKeys: ['core.person'] }],
    })
    const c = third.affectedObjects.find((object) => object.kind === 'entity')!.id
    await runCommands(world.context, {
      idempotencyKey: 'merge-chain-first',
      commands: [{ kind: 'mergeEntities', fromId: a, intoId: b }],
    })
    await expect(
      runCommands(world.context, {
        idempotencyKey: 'merge-chain-second',
        commands: [{ kind: 'mergeEntities', fromId: c, intoId: a }],
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('moves relation participants through a new revision during split', async () => {
    const created = await runCommands(world.context, {
      idempotencyKey: 'split-relation-create',
      commands: [
        { kind: 'createEntity', label: 'Split person', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Split skill', typeKeys: ['core.skill'] },
      ],
    })
    const person = created.affectedObjects.find((object) => object.label === 'Split person')!.id
    const skill = created.affectedObjects.find((object) => object.label === 'Split skill')!.id
    const relationOutcome = await runCommands(world.context, {
      idempotencyKey: 'split-relation-link',
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.expertise',
          roles: { person: { entityId: person }, skill: { entityId: skill } },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    })
    const relation = relationOutcome.affectedObjects.find((object) => object.kind === 'relation')!
    const participant = await sql<{ id: string }>`
      SELECT rp.id
        FROM relation_revisions rr
        JOIN relation_participants rp ON rp.relation_revision_id = rr.id
       WHERE rr.relation_id = ${relation.id}::uuid AND rp.role_key = 'person'
    `.execute(handle.db)
    const split = await runCommands(world.context, {
      idempotencyKey: 'split-relation-move',
      commands: [
        {
          kind: 'splitEntity',
          sourceId: person,
          label: 'Split person two',
          typeKeys: ['core.person'],
          participantIds: [participant.rows[0]!.id],
        },
      ],
    })
    const newPerson = split.affectedObjects.find(
      (object) => object.label === 'Split person two',
    )!.id
    const revision = await handle.db
      .selectFrom('relations')
      .select('current_revision')
      .where('id', '=', relation.id)
      .executeTakeFirstOrThrow()
    expect(revision.current_revision).toBe(2)
    const currentParticipant = await sql<{ object_id: string | null }>`
      SELECT rp.object_id
        FROM relation_revisions rr
        JOIN relation_participants rp ON rp.relation_revision_id = rr.id
       WHERE rr.relation_id = ${relation.id}::uuid AND rr.revision = 2 AND rp.role_key = 'person'
    `.execute(handle.db)
    expect(currentParticipant.rows[0]?.object_id).toBe(newPerson)
    const historicalParticipant = await sql<{ object_id: string | null }>`
      SELECT rp.object_id
        FROM relation_revisions rr
        JOIN relation_participants rp ON rp.relation_revision_id = rr.id
       WHERE rr.relation_id = ${relation.id}::uuid AND rr.revision = 1 AND rp.role_key = 'person'
    `.execute(handle.db)
    expect(historicalParticipant.rows[0]?.object_id).toBe(person)
  })

  it('removes artifact bytes when a source is permanently deleted', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'datum-delete-artifacts-'))
    const storageKey = 'files/ab/cd0123456789'
    await mkdir(path.join(root, 'files', 'ab'), { recursive: true })
    await writeFile(path.join(root, storageKey), 'private attachment bytes')
    const captured = await captureSource(world.context, {
      text: 'A source with one attachment to delete.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'delete-source-attachment',
    })
    await handle.db
      .insertInto('artifacts')
      .values({
        source_revision_id: captured.sourceRevisionId,
        storage_key: storageKey,
        filename: 'private.txt',
        media_type: 'text/plain',
        byte_size: '25',
        sha256: 'cd0123456789',
        status: 'ready',
      })
      .execute()
    await runCommands(
      { ...world.context, artifactRoot: root },
      {
        idempotencyKey: 'delete-source-with-attachment',
        commands: [
          {
            kind: 'deleteObject',
            objectId: captured.sourceId,
            mode: 'cascade',
            confirmDependents: true,
            reason: 'Remove the source and its attachment',
          },
        ],
      },
    )
    await expect(stat(path.join(root, storageKey))).rejects.toThrow()
    expect(await handle.db.selectFrom('artifacts').selectAll().execute()).toEqual([])
  })

  it('previews and transactionally deletes an entity with its dependents', async () => {
    const created = await runCommands(world.context, {
      idempotencyKey: 'delete-create-test',
      commands: [
        {
          kind: 'createEntity',
          label: 'Temporary person',
          typeKeys: ['core.person'],
          description: 'Disposable',
        },
        { kind: 'createEntity', label: 'Temporary org', typeKeys: ['core.organization'] },
      ],
    })
    const person = created.affectedObjects.find(
      (object) => object.kind === 'entity' && object.label === 'Temporary person',
    )!.id
    const org = created.affectedObjects.find(
      (object) => object.kind === 'entity' && object.label === 'Temporary org',
    )!.id
    await runCommands(world.context, {
      idempotencyKey: 'delete-relation-test',
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.employment',
          roles: { employee: { entityId: person }, employer: { entityId: org } },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    })
    const preview = await deletionPreview(world.context, person)
    expect(preview.counts.relations).toBe(1)
    expect(preview.canDelete).toBe(true)
    await runCommands(world.context, {
      idempotencyKey: 'delete-commit-test',
      commands: [
        {
          kind: 'deleteObject',
          objectId: person,
          mode: 'cascade',
          confirmDependents: true,
          reason: 'Test cleanup',
        },
      ],
    })
    const object = await handle.db
      .selectFrom('objects')
      .selectAll()
      .where('id', '=', person)
      .executeTakeFirst()
    expect(object).toBeUndefined()
    expect(await handle.db.selectFrom('relations').selectAll().execute()).toEqual([])
    const remainingItems = await handle.db
      .selectFrom('change_items')
      .select(['kind', 'label'])
      .where('object_id', '=', person)
      .execute()
    expect(remainingItems.every((item) => item.kind === 'deletion')).toBe(true)
    expect(remainingItems.every((item) => item.label === null)).toBe(true)
    const deletion = await handle.db.selectFrom('deletion_events').selectAll().execute()
    expect(deletion).toHaveLength(1)
  })
})
