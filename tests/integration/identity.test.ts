import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { captureSource, deletionPreview, runCommands } from '@datum/application'
import type { DatabaseHandle } from '@datum/database'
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

describe('identity lifecycle', () => {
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
    const labels = await sql<{ id: string; label: string }>`
      SELECT id, label FROM v_object_label WHERE id IN (${a}::uuid, ${b}::uuid)
    `.execute(handle.db)
    expect(labels.rows.find((row) => row.id === a)?.label).toBe('Unnamed entity')
    await runCommands(world.context, {
      idempotencyKey: 'unmerge-1-test',
      commands: [{ kind: 'unmergeEntities', mappingId: mapping.id }],
    })
    const restored = await sql<{ id: string; label: string }>`
      SELECT id, label FROM v_object_label WHERE id = ${a}::uuid
    `.execute(handle.db)
    expect(restored.rows[0]?.label).toBe('Merge A')
    const reverted = await handle.db
      .selectFrom('identity_mappings')
      .select('reverted_at')
      .where('id', '=', mapping.id)
      .executeTakeFirstOrThrow()
    expect(reverted.reverted_at).not.toBeNull()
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
