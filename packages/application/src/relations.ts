import { type Value, valueSchema } from '@datum/contracts'
import type { CatalogDefinition, CatalogSnapshot } from '@datum/database'
import { isSubtypeOf } from '@datum/kernel'
import { sql } from 'kysely'
import { appendAssertionRevision, entityTypeKeys, recordProposition } from './assertions'
import type { ChangeRecorder, Executor } from './changeset'
import { type ClaimQualifiers, recordPropertyClaim, recordRelationExistenceClaim } from './claims'
import type { ServiceContext } from './context'
import { newId } from './ids'
import { insertValue } from './values'

export interface RelationParticipantInput {
  entityId?: string
  value?: Value
}

export type RelationRoleInput = RelationParticipantInput | RelationParticipantInput[]

export interface CreateRelationOptions {
  typeKey: string
  roles: Record<string, RelationRoleInput>
  properties?: Array<{ propertyKey: string; value: Value }>
  qualifiers?: ClaimQualifiers
  changesetId: string
  defaultSourceRevisionId?: string
}

export interface NormalizedRelationRole {
  roleKey: string
  participants: Array<{ objectId: string } | { value: Value }>
}

async function normalizeRoleInputs(
  db: Executor,
  catalog: CatalogSnapshot,
  typeKey: string,
  input: Record<string, RelationRoleInput>,
  recorder: ChangeRecorder,
): Promise<NormalizedRelationRole[]> {
  const definition = catalog.requireKey(typeKey)
  if (definition.kind !== 'relation_type') {
    const error = new Error(`${typeKey} is not a relation type`)
    Object.assign(error, { code: 'DEFINITION_INVALID' })
    throw error
  }
  if (definition.status === 'retired') {
    const error = new Error(`${typeKey} is retired and cannot receive new relations`)
    Object.assign(error, { code: 'DEFINITION_INVALID' })
    throw error
  }
  if (definition.status === 'deprecated') {
    recorder.warn(
      'DEPRECATED_DEFINITION',
      `${typeKey} is deprecated; the relation is still recorded with that meaning.`,
    )
  }
  const roles = catalog.rolesFor(typeKey)
  for (const roleKey of Object.keys(input)) {
    if (!roles.has(roleKey)) {
      const error = new Error(`${typeKey} has no role ${roleKey}`)
      Object.assign(error, { code: 'DEFINITION_INVALID' })
      throw error
    }
  }
  const normalized: NormalizedRelationRole[] = []
  for (const [roleKey, role] of roles) {
    const raw = input[roleKey]
    const supplied = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw]
    if (supplied.length === 0) {
      if (role.cardinality === 'one' || role.cardinality === 'many') {
        recorder.warn(
          'INCOMPLETE_RELATION',
          `${definition.label} is missing the ${role.label} role`,
        )
      }
      continue
    }
    if ((role.cardinality === 'one' || role.cardinality === 'optional') && supplied.length > 1) {
      const error = new Error(`The ${role.label} role accepts at most one participant`)
      Object.assign(error, { code: 'INVALID_VALUE' })
      throw error
    }
    const participants: NormalizedRelationRole['participants'] = []
    for (const participant of supplied) {
      if (role.acceptsValueKinds?.length) {
        if (!participant.value) {
          const error = new Error(`The ${role.label} role accepts a literal value`)
          Object.assign(error, { code: 'INVALID_VALUE' })
          throw error
        }
        const value = valueSchema.parse(participant.value)
        if (!role.acceptsValueKinds.includes(value.kind)) {
          const error = new Error(`The ${role.label} role does not accept ${value.kind}`)
          Object.assign(error, { code: 'INVALID_VALUE' })
          throw error
        }
        participants.push({ value })
        continue
      }
      if (participant.value) {
        const error = new Error(`The ${role.label} role accepts an object, not a literal value`)
        Object.assign(error, { code: 'INVALID_VALUE' })
        throw error
      }
      if (!participant.entityId) {
        const error = new Error(`The ${role.label} role needs an object`)
        Object.assign(error, { code: 'INVALID_VALUE' })
        throw error
      }
      const object = await db
        .selectFrom('objects')
        .select(['id', 'kind'])
        .where('id', '=', participant.entityId)
        .executeTakeFirst()
      if (!object) {
        const error = new Error(`Relation participant ${participant.entityId} was not found`)
        Object.assign(error, { code: 'NOT_FOUND' })
        throw error
      }
      if (role.acceptsKinds?.length && !role.acceptsKinds.includes(object.kind)) {
        const error = new Error(`The ${role.label} role does not accept a ${object.kind}`)
        Object.assign(error, { code: 'INVALID_VALUE' })
        throw error
      }
      if (role.accepts?.length) {
        const targetTypes =
          object.kind === 'entity'
            ? await entityTypeKeys(db, participant.entityId)
            : object.kind === 'relation'
              ? await relationTypeKeys(db, participant.entityId)
              : []
        const accepted = role.accepts.some((accept) =>
          targetTypes.some((type) => type === accept || isSubtypeOf(type, accept, catalog.kernel)),
        )
        if (!accepted) {
          recorder.warn(
            'ROLE_TYPE',
            `The ${role.label} role expects ${role.accepts.join(', ')}, but the participant is ${targetTypes.join(', ') || 'unclassified'}`,
          )
        }
      }
      participants.push({ objectId: participant.entityId })
    }
    normalized.push({ roleKey, participants })
  }
  return normalized
}

async function insertRelationRevision(
  db: Executor,
  options: {
    relationId: string
    revision: number
    definition: CatalogDefinition
    roles: NormalizedRelationRole[]
    changesetId: string
  },
): Promise<string> {
  const revisionId = newId()
  await db
    .insertInto('relation_revisions')
    .values({
      id: revisionId,
      relation_id: options.relationId,
      revision: options.revision,
      definition_id: options.definition.id,
      definition_revision_id: options.definition.revisionId,
      changeset_id: options.changesetId,
    })
    .execute()
  for (const role of options.roles) {
    let ordinal = 0
    for (const participant of role.participants) {
      if ('objectId' in participant) {
        await db
          .insertInto('relation_participants')
          .values({
            relation_revision_id: revisionId,
            role_key: role.roleKey,
            ordinal,
            object_id: participant.objectId,
            value_id: null,
          })
          .execute()
      } else {
        const valueId = await insertValue(db, participant.value)
        await db
          .insertInto('relation_participants')
          .values({
            relation_revision_id: revisionId,
            role_key: role.roleKey,
            ordinal,
            object_id: null,
            value_id: valueId,
          })
          .execute()
      }
      ordinal += 1
    }
  }
  return revisionId
}

export async function createRelation(
  db: Executor,
  context: ServiceContext,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  options: CreateRelationOptions,
): Promise<{ relationId: string; relationRevisionId: string; existenceAssertionId: string }> {
  const definition = catalog.requireKey(options.typeKey)
  if (definition.kind !== 'relation_type') {
    const error = new Error(`${options.typeKey} is not a relation type`)
    Object.assign(error, { code: 'DEFINITION_INVALID' })
    throw error
  }
  const body = catalog.relationBody(options.typeKey)
  const roles = await normalizeRoleInputs(db, catalog, options.typeKey, options.roles, recorder)
  const relationId = newId()
  await db.insertInto('objects').values({ id: relationId, kind: 'relation' }).execute()
  await db
    .insertInto('relations')
    .values({
      id: relationId,
      definition_id: definition.id,
      created_changeset_id: options.changesetId,
    })
    .execute()
  const relationRevisionId = await insertRelationRevision(db, {
    relationId,
    revision: 1,
    definition,
    roles,
    changesetId: options.changesetId,
  })

  const existence = await recordRelationExistenceClaim(db, context, catalog, recorder, {
    changesetId: options.changesetId,
    relationId,
    relationRevisionId,
    typeKey: options.typeKey,
    qualifiers: options.qualifiers ?? {},
    ...(options.defaultSourceRevisionId
      ? { defaultSourceRevisionId: options.defaultSourceRevisionId }
      : {}),
  })

  for (const property of options.properties ?? []) {
    if (!body.properties?.[property.propertyKey] && definition.status === 'active') {
      recorder.warn(
        'UNEXPECTED_PROPERTY',
        `${property.propertyKey} is not listed for ${definition.label}`,
      )
    }
    await recordPropertyClaim(db, context, catalog, recorder, {
      changesetId: options.changesetId,
      subjectId: relationId,
      propertyKey: property.propertyKey,
      value: property.value,
      qualifiers: options.qualifiers ?? {},
      ...(options.defaultSourceRevisionId
        ? { defaultSourceRevisionId: options.defaultSourceRevisionId }
        : {}),
    })
  }

  recorder.record({
    kind: 'relation',
    objectId: relationId,
    label: definition.label,
    payload: { typeKey: options.typeKey, roles: Object.keys(options.roles) },
  })
  recorder.affect({ id: relationId, kind: 'relation', label: definition.label })
  return { relationId, relationRevisionId, existenceAssertionId: existence.assertionId }
}

export interface ReviseRelationOptions {
  relationId: string
  expectedRevision: number
  roles: Record<string, RelationRoleInput>
  note?: string
  changesetId: string
}

/**
 * Replace a relation's participant bindings by creating a new relation
 * revision and revising the existence assertion that supports it. Old
 * revisions keep their participants, so a historical query sees the structure
 * that was asserted then.
 */
export async function reviseRelation(
  db: Executor,
  context: ServiceContext,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  options: ReviseRelationOptions,
): Promise<{ relationId: string; relationRevisionId: string; revision: number }> {
  const relation = await db
    .selectFrom('relations')
    .innerJoin('definitions', 'definitions.id', 'relations.definition_id')
    .select([
      'relations.id',
      'relations.current_revision',
      'relations.definition_id',
      'definitions.key',
    ])
    .where('relations.id', '=', options.relationId)
    .executeTakeFirst()
  if (!relation) {
    const error = new Error('Relation not found')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  if (relation.current_revision !== options.expectedRevision) {
    const error = new Error(
      `Relation changed since it was opened (expected revision ${options.expectedRevision}, current ${relation.current_revision})`,
    )
    Object.assign(error, {
      code: 'REVISION_CONFLICT',
      details: { currentRevision: relation.current_revision },
    })
    throw error
  }
  const definition = catalog.requireId(relation.definition_id)
  if (definition.kind !== 'relation_type') {
    const error = new Error('Relation definition is not a relation type')
    Object.assign(error, { code: 'DEFINITION_INVALID' })
    throw error
  }
  const roles = await normalizeRoleInputs(db, catalog, definition.key, options.roles, recorder)
  const revision = relation.current_revision + 1
  const relationRevisionId = await insertRelationRevision(db, {
    relationId: relation.id,
    revision,
    definition,
    roles,
    changesetId: options.changesetId,
  })
  const proposition = await recordProposition(db, catalog, {
    kind: 'relation',
    definitionKey: definition.key,
    relationId: relation.id,
    relationRevisionId,
  })
  const existence = await sql<{ assertion_id: string; revision: number }>`
    SELECT a.id AS assertion_id, ar.revision
      FROM assertions a
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN propositions p ON p.id = ar.proposition_id
     WHERE p.kind = 'relation' AND p.relation_id = ${relation.id}
     ORDER BY ar.created_at DESC, a.id DESC
     LIMIT 1
  `.execute(db)
  const current = existence.rows[0]
  if (current) {
    await appendAssertionRevision(db, {
      assertionId: current.assertion_id,
      propositionId: proposition.propositionId,
      changesetId: options.changesetId,
      recorder,
      label: definition.label,
      ...(options.note ? { note: options.note } : {}),
      payload: { relationRevisionId, revision },
    })
  } else {
    await recordRelationExistenceClaim(db, context, catalog, recorder, {
      changesetId: options.changesetId,
      relationId: relation.id,
      relationRevisionId,
      typeKey: definition.key,
      qualifiers: { basis: 'stated', status: 'accepted', modality: 'actual' },
    })
  }
  await db
    .updateTable('relations')
    .set({ current_revision: revision })
    .where('id', '=', relation.id)
    .execute()
  recorder.record({
    kind: 'relation-revision',
    objectId: relation.id,
    label: definition.label,
    payload: { revision, note: options.note ?? null },
  })
  recorder.affect({ id: relation.id, kind: 'relation', label: definition.label })
  return { relationId: relation.id, relationRevisionId, revision }
}

/**
 * Build a relation revision from current participants with selected participant
 * rows moved to another object. Used by identity split and detach deletion
 * without mutating the old revision.
 */
export async function reviseRelationParticipants(
  db: Executor,
  context: ServiceContext,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  options: {
    relationId: string
    changesetId: string
    /** Replace a participant; with `slots`, only in those roles and positions. */
    move?: {
      fromObjectId: string
      toObjectId: string | null
      slots?: ReadonlyArray<{ roleKey: string; ordinal: number }>
    }
    note?: string
  },
): Promise<{ relationRevisionId: string; revision: number } | null> {
  const relation = await db
    .selectFrom('relations')
    .innerJoin('definitions', 'definitions.id', 'relations.definition_id')
    .select([
      'relations.id',
      'relations.current_revision',
      'relations.definition_id',
      'definitions.key',
    ])
    .where('relations.id', '=', options.relationId)
    .executeTakeFirst()
  if (!relation) return null
  const definition = catalog.requireId(relation.definition_id)
  const participants = await sql<{
    role_key: string
    ordinal: number
    object_id: string | null
    value_id: string | null
  }>`
    SELECT rp.role_key, rp.ordinal, rp.object_id, rp.value_id
      FROM relation_revisions rr
      JOIN relation_participants rp ON rp.relation_revision_id = rr.id
     WHERE rr.relation_id = ${options.relationId}
       AND rr.revision = ${relation.current_revision}
     ORDER BY rp.role_key, rp.ordinal
  `.execute(db)
  const revision = relation.current_revision + 1
  const revisionId = newId()
  await db
    .insertInto('relation_revisions')
    .values({
      id: revisionId,
      relation_id: relation.id,
      revision,
      definition_id: relation.definition_id,
      definition_revision_id: definition.revisionId,
      changeset_id: options.changesetId,
    })
    .execute()
  for (const participant of participants.rows) {
    let objectId = participant.object_id
    const move = options.move
    if (
      move &&
      objectId === move.fromObjectId &&
      (!move.slots ||
        move.slots.some(
          (slot) => slot.roleKey === participant.role_key && slot.ordinal === participant.ordinal,
        ))
    ) {
      objectId = move.toObjectId
    }
    if (!objectId && !participant.value_id) continue
    await db
      .insertInto('relation_participants')
      .values({
        relation_revision_id: revisionId,
        role_key: participant.role_key,
        ordinal: participant.ordinal,
        object_id: objectId,
        value_id: participant.value_id,
      })
      .execute()
  }
  const proposition = await recordProposition(db, catalog, {
    kind: 'relation',
    definitionKey: definition.key,
    relationId: relation.id,
    relationRevisionId: revisionId,
  })
  const existence = await sql<{ assertion_id: string; revision: number }>`
    SELECT a.id AS assertion_id, ar.revision
      FROM assertions a
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN propositions p ON p.id = ar.proposition_id
     WHERE p.kind = 'relation' AND p.relation_id = ${relation.id}
     ORDER BY ar.created_at DESC, a.id DESC
     LIMIT 1
  `.execute(db)
  const current = existence.rows[0]
  if (current) {
    await appendAssertionRevision(db, {
      assertionId: current.assertion_id,
      propositionId: proposition.propositionId,
      changesetId: options.changesetId,
      recorder,
      label: definition.label,
      ...(options.note ? { note: options.note } : {}),
      payload: { relationRevisionId: revisionId, revision },
    })
  } else {
    await recordRelationExistenceClaim(db, context, catalog, recorder, {
      changesetId: options.changesetId,
      relationId: relation.id,
      relationRevisionId: revisionId,
      typeKey: definition.key,
      qualifiers: { basis: 'stated', status: 'accepted', modality: 'actual' },
    })
  }
  await db
    .updateTable('relations')
    .set({ current_revision: revision })
    .where('id', '=', relation.id)
    .execute()
  recorder.warn(
    'RELATION_STRUCTURE_CHANGED',
    'A new relation revision records the changed participants; older revisions remain.',
  )
  return { relationRevisionId: revisionId, revision }
}

export interface RelationParticipantView {
  participantId: string
  roleKey: string
  objectId: string | null
  value: Value | null
  ordinal: number
}

export async function currentRelationParticipants(
  db: Executor,
  relationId: string,
): Promise<{ revisionId: string; participants: RelationParticipantView[] }> {
  const row = await sql<{
    revision_id: string
    participant_id: string
    role_key: string
    object_id: string | null
    value_payload: unknown
    ordinal: number
  }>`
    SELECT rr.id AS revision_id, rp.id AS participant_id, rp.role_key,
           rp.object_id, v.payload AS value_payload, rp.ordinal
      FROM relations r
      JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
      LEFT JOIN relation_participants rp ON rp.relation_revision_id = rr.id
      LEFT JOIN values v ON v.id = rp.value_id
     WHERE r.id = ${relationId}
     ORDER BY rp.role_key, rp.ordinal
  `.execute(db)
  const revisionId = row.rows[0]?.revision_id ?? ''
  const participants: RelationParticipantView[] = []
  for (const participant of row.rows) {
    if (!participant.participant_id) continue
    participants.push({
      participantId: participant.participant_id,
      roleKey: participant.role_key,
      objectId: participant.object_id,
      value:
        participant.value_payload === null
          ? null
          : valueSchema.parse(
              typeof participant.value_payload === 'string'
                ? JSON.parse(participant.value_payload)
                : participant.value_payload,
            ),
      ordinal: participant.ordinal,
    })
  }
  return { revisionId, participants }
}

export async function relationsForObject(
  db: Executor,
  objectId: string,
): Promise<Array<{ relationId: string; roleKey: string; revisionId: string }>> {
  const rows = await sql<{ relation_id: string; role_key: string; revision_id: string }>`
    SELECT r.id AS relation_id, rp.role_key, rr.id AS revision_id
      FROM relations r
      JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
      JOIN relation_participants rp ON rp.relation_revision_id = rr.id
     WHERE rp.object_id = ${objectId}
  `.execute(db)
  return rows.rows.map((row) => ({
    relationId: row.relation_id,
    roleKey: row.role_key,
    revisionId: row.revision_id,
  }))
}

async function relationTypeKeys(db: Executor, relationId: string): Promise<string[]> {
  const row = await db
    .selectFrom('relations')
    .innerJoin('definitions', 'definitions.id', 'relations.definition_id')
    .select('definitions.key')
    .where('relations.id', '=', relationId)
    .executeTakeFirst()
  return row ? [row.key] : []
}
