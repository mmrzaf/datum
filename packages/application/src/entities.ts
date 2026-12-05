import { definitionKeySchema, type EvidenceInput } from '@datum/contracts'
import type { CatalogSnapshot } from '@datum/database'
import { foldLabel, normalizeLabel } from '@datum/kernel'
import { sql } from 'kysely'
import { appendAssertionRevision, recordProposition } from './assertions.js'
import type { ChangeRecorder, Executor } from './changeset.js'
import { type ClaimQualifiers, recordClassificationClaim, recordPropertyClaim } from './claims.js'
import type { ServiceContext } from './context.js'
import { hashObject, newId } from './ids.js'
import { reviseRelationParticipants } from './relations.js'

export interface CreateEntityOptions {
  label: string
  typeKeys?: string[]
  aliases?: string[]
  description?: string
  language?: string
  qualifiers?: ClaimQualifiers
  evidence?: EvidenceInput[]
  changesetId: string
  defaultSourceRevisionId?: string
}

export async function createEntity(
  db: Executor,
  context: ServiceContext,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  options: CreateEntityOptions,
): Promise<string> {
  const label = options.label.trim()
  if (!label) throw new Error('An entity needs a label')
  const entityId = newId()
  await db.insertInto('objects').values({ id: entityId, kind: 'entity' }).execute()
  await db.insertInto('entities').values({ id: entityId }).execute()
  await db
    .insertInto('identity_aliases')
    .values({
      entity_id: entityId,
      label,
      normalized: normalizeLabel(label),
      kind: 'name',
      language: options.language ?? null,
      is_preferred: true,
      created_changeset_id: options.changesetId,
    })
    .execute()
  const aliasSet = new Set<string>([normalizeLabel(label)])
  for (const alias of options.aliases ?? []) {
    const normalized = normalizeLabel(alias)
    if (aliasSet.has(normalized)) continue
    aliasSet.add(normalized)
    await db
      .insertInto('identity_aliases')
      .values({
        entity_id: entityId,
        label: alias.trim(),
        normalized,
        kind: 'alias',
        language: options.language ?? null,
        created_changeset_id: options.changesetId,
      })
      .execute()
  }
  recorder.record({
    kind: 'entity',
    objectId: entityId,
    label,
    payload: { label, typeKeys: options.typeKeys ?? [] },
  })
  recorder.affect({ id: entityId, kind: 'entity', label })

  const seenTypes = new Set<string>()
  for (const typeKey of options.typeKeys ?? []) {
    definitionKeySchema.parse(typeKey)
    if (seenTypes.has(typeKey)) continue
    seenTypes.add(typeKey)
    await recordClassificationClaim(db, context, catalog, recorder, {
      changesetId: options.changesetId,
      subjectId: entityId,
      typeKey,
      qualifiers: {
        ...options.qualifiers,
        ...(options.evidence ? { evidence: options.evidence } : {}),
      },
      ...(options.defaultSourceRevisionId
        ? { defaultSourceRevisionId: options.defaultSourceRevisionId }
        : {}),
    })
  }

  if (options.description) {
    await recordPropertyClaim(db, context, catalog, recorder, {
      changesetId: options.changesetId,
      subjectId: entityId,
      propertyKey: 'core.description',
      value: {
        kind: 'text',
        value: options.description,
        ...(options.language ? { language: options.language } : {}),
      },
      qualifiers: {
        ...options.qualifiers,
        ...(options.evidence ? { evidence: options.evidence } : {}),
      },
      ...(options.defaultSourceRevisionId
        ? { defaultSourceRevisionId: options.defaultSourceRevisionId }
        : {}),
    })
  }
  return entityId
}

export async function addAlias(
  db: Executor,
  recorder: ChangeRecorder,
  options: {
    entityId: string
    label: string
    kind?: 'name' | 'alias' | 'external' | 'description'
    language?: string
    changesetId: string
    preferred?: boolean
  },
): Promise<string> {
  const label = options.label.trim()
  if (!label) throw new Error('An alias needs a label')
  if (options.preferred) {
    await db
      .updateTable('identity_aliases')
      .set({ is_preferred: false })
      .where('entity_id', '=', options.entityId)
      .execute()
  }
  const row = await db
    .insertInto('identity_aliases')
    .values({
      entity_id: options.entityId,
      label,
      normalized: normalizeLabel(label),
      kind: options.kind ?? 'alias',
      language: options.language ?? null,
      is_preferred: options.preferred ?? false,
      created_changeset_id: options.changesetId,
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  recorder.record({
    kind: 'alias',
    objectId: options.entityId,
    label,
    payload: { aliasId: row.id, preferred: options.preferred ?? false },
  })
  recorder.affect({ id: options.entityId, kind: 'entity', label })
  return row.id
}

export async function setPreferredAlias(
  db: Executor,
  entityId: string,
  aliasId: string,
): Promise<void> {
  await db
    .updateTable('identity_aliases')
    .set({ is_preferred: false })
    .where('entity_id', '=', entityId)
    .execute()
  await db
    .updateTable('identity_aliases')
    .set({ is_preferred: true })
    .where('id', '=', aliasId)
    .where('entity_id', '=', entityId)
    .execute()
}

export async function aliasesForEntity(
  db: Executor,
  entityId: string,
): Promise<
  Array<{ id: string; label: string; kind: string; isPreferred: boolean; language: string | null }>
> {
  const rows = await db
    .selectFrom('identity_aliases')
    .select(['id', 'label', 'kind', 'is_preferred', 'language'])
    .where('entity_id', '=', entityId)
    .orderBy('is_preferred', 'desc')
    .orderBy('created_at', 'asc')
    .execute()
  return rows.map((row) => ({
    id: row.id,
    label: row.label,
    kind: row.kind,
    isPreferred: row.is_preferred,
    language: row.language,
  }))
}

export interface EntityCandidate {
  entityId: string
  label: string
  typeKeys: string[]
  matchedLabel: string
  exact: boolean
  score: number
}

export async function resolveEntityCandidates(
  db: Executor,
  query: string,
  limit = 10,
): Promise<EntityCandidate[]> {
  const normalized = foldLabel(query)
  if (normalized.length < 2) return []
  const rows = await sql<{
    entity_id: string
    label: string
    matched: string
    exact: boolean
    score: number
  }>`
    SELECT a.entity_id,
           a.label,
           a.label AS matched,
           (a.normalized = ${normalized}) AS exact,
           GREATEST(similarity(a.normalized, ${normalized}),
                    CASE WHEN a.normalized LIKE ${`${normalized}%`} THEN 0.75 ELSE 0 END,
                    CASE WHEN a.normalized = ${normalized} THEN 1 ELSE 0 END) AS score
      FROM identity_aliases a
     WHERE (a.normalized = ${normalized}
        OR a.normalized LIKE ${`%${normalized}%`}
        OR a.normalized % ${normalized})
       AND NOT EXISTS (
         SELECT 1 FROM identity_mappings m
          WHERE m.from_entity_id = a.entity_id AND m.reverted_at IS NULL
       )
     ORDER BY exact DESC, score DESC, length(a.normalized) ASC
     LIMIT ${Math.max(limit * 3, 12)}
  `.execute(db)
  const seen = new Set<string>()
  const candidates: EntityCandidate[] = []
  for (const row of rows.rows) {
    if (seen.has(row.entity_id)) continue
    seen.add(row.entity_id)
    const types = await db
      .selectFrom('assertions')
      .innerJoin('assertion_revisions', (join) =>
        join
          .onRef('assertion_revisions.assertion_id', '=', 'assertions.id')
          .onRef('assertion_revisions.revision', '=', 'assertions.current_revision'),
      )
      .innerJoin('propositions', 'propositions.id', 'assertion_revisions.proposition_id')
      .innerJoin('definitions', 'definitions.id', 'propositions.definition_id')
      .select('definitions.key')
      .where('propositions.kind', '=', 'classification')
      .where('propositions.subject_id', '=', row.entity_id)
      .where('assertion_revisions.status', '=', 'accepted')
      .execute()
    candidates.push({
      entityId: row.entity_id,
      label: row.label,
      typeKeys: types.map((type) => type.key),
      matchedLabel: row.matched,
      exact: row.exact,
      score: Number(row.score),
    })
    if (candidates.length >= limit) break
  }
  return candidates
}

export interface MergePayload {
  mappingId: string
  aliasIds: string[]
  aliasPreferred: Record<string, boolean>
  assertionIds: string[]
  propositionIds: string[]
  relationParticipantIds: string[]
  perspectiveRevisionIds: string[]
  contextRevisionIds: string[]
  valueIds: string[]
  reason?: string
}

export async function mergeEntities(
  db: Executor,
  recorder: ChangeRecorder,
  options: {
    changesetId: string
    fromId: string
    intoId: string
    reason?: string
  },
): Promise<MergePayload> {
  if (options.fromId === options.intoId) throw new Error('Cannot merge an entity into itself')
  const from = await db
    .selectFrom('entities')
    .select('id')
    .where('id', '=', options.fromId)
    .executeTakeFirst()
  const into = await db
    .selectFrom('entities')
    .select('id')
    .where('id', '=', options.intoId)
    .executeTakeFirst()
  if (!from || !into) {
    const error = new Error('Both identities must be existing entities')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  const activeMapping = await db
    .selectFrom('identity_mappings')
    .select('id')
    .where('from_entity_id', '=', options.fromId)
    .where('reverted_at', 'is', null)
    .executeTakeFirst()
  if (activeMapping) {
    const error = new Error('This identity is already merged into another entity')
    Object.assign(error, { code: 'CONFLICT' })
    throw error
  }
  const targetAlreadyMerged = await db
    .selectFrom('identity_mappings')
    .select('id')
    .where('from_entity_id', '=', options.intoId)
    .where('reverted_at', 'is', null)
    .executeTakeFirst()
  if (targetAlreadyMerged) {
    const error = new Error(
      'The surviving identity is itself merged into another entity. Unmerge it first.',
    )
    Object.assign(error, { code: 'CONFLICT' })
    throw error
  }
  const incomingMerge = await db
    .selectFrom('identity_mappings')
    .select('id')
    .where('to_entity_id', '=', options.fromId)
    .where('reverted_at', 'is', null)
    .executeTakeFirst()
  if (incomingMerge) {
    const error = new Error(
      'Other identities are already merged into this one. Unmerge them before merging it elsewhere.',
    )
    Object.assign(error, { code: 'CONFLICT' })
    throw error
  }

  const mappingId = newId()
  await db
    .insertInto('identity_mappings')
    .values({
      id: mappingId,
      from_entity_id: options.fromId,
      to_entity_id: options.intoId,
      changeset_id: options.changesetId,
      payload: JSON.stringify({ reason: options.reason ?? null }),
    })
    .execute()

  const aliases = await db
    .selectFrom('identity_aliases')
    .select(['id', 'label', 'is_preferred'])
    .where('entity_id', '=', options.fromId)
    .execute()
  for (const alias of aliases) {
    await db
      .updateTable('identity_aliases')
      .set({ entity_id: options.intoId, is_preferred: false })
      .where('id', '=', alias.id)
      .execute()
  }

  const assertions = await db
    .selectFrom('assertions')
    .innerJoin('propositions', 'propositions.id', 'assertions.current_proposition_id')
    .select(['assertions.id', 'propositions.kind'])
    .where('propositions.kind', '=', 'classification')
    .where('propositions.subject_id', '=', options.fromId)
    .union(
      db
        .selectFrom('assertions')
        .innerJoin('propositions', 'propositions.id', 'assertions.current_proposition_id')
        .select(['assertions.id', 'propositions.kind'])
        .where('propositions.kind', '=', 'property')
        .where('propositions.subject_id', '=', options.fromId),
    )
    .execute()

  const props = await sql<{
    id: string
    kind: 'classification' | 'property'
    definition_id: string
    definition_revision_id: string
    value_id: string | null
    content_hash: string
  }>`
    SELECT p.id, p.kind, p.definition_id, p.definition_revision_id, p.value_id, p.content_hash
      FROM propositions p
     WHERE p.subject_id = ${options.fromId}
  `.execute(db)

  const propositionIds: string[] = []
  const valueIds: string[] = []
  for (const proposition of props.rows) {
    propositionIds.push(proposition.id)
    if (proposition.kind === 'property' && proposition.value_id) {
      valueIds.push(proposition.value_id)
    }
  }

  for (const proposition of props.rows) {
    const newHash = hashObject({
      kind: proposition.kind,
      subject: options.intoId,
      definitionRevisionId: proposition.definition_revision_id,
      ...(proposition.kind === 'property'
        ? { value: await valueObjectForId(db, proposition.value_id) }
        : {}),
    })
    const existing = await db
      .selectFrom('propositions')
      .select('id')
      .where('content_hash', '=', newHash)
      .where('id', '!=', proposition.id)
      .executeTakeFirst()
    if (existing) {
      await db
        .updateTable('assertion_revisions')
        .set({ proposition_id: existing.id })
        .where('proposition_id', '=', proposition.id)
        .execute()
      await db
        .updateTable('assertions')
        .set({ current_proposition_id: existing.id })
        .where('current_proposition_id', '=', proposition.id)
        .execute()
      await db.deleteFrom('propositions').where('id', '=', proposition.id).execute()
    } else {
      await db
        .updateTable('propositions')
        .set({ subject_id: options.intoId, content_hash: newHash })
        .where('id', '=', proposition.id)
        .execute()
    }
  }

  // References stored as literal values pointing at the merged identity.
  const referencedValues = await db
    .selectFrom('values')
    .select('id')
    .where('reference_id', '=', options.fromId)
    .execute()
  for (const value of referencedValues) {
    await db
      .updateTable('values')
      .set({ reference_id: options.intoId })
      .where('id', '=', value.id)
      .execute()
    valueIds.push(value.id)
  }

  const participants = await db
    .selectFrom('relation_participants')
    .select('id')
    .where('object_id', '=', options.fromId)
    .execute()
  const participantIds = participants.map((participant) => participant.id)
  if (participantIds.length) {
    await db
      .updateTable('relation_participants')
      .set({ object_id: options.intoId })
      .where('id', 'in', participantIds)
      .execute()
  }

  const perspectiveRevisions = await sql<{ id: string }>`
    SELECT id FROM assertion_revisions
     WHERE asserted_by_id = ${options.fromId} OR reported_by_id = ${options.fromId}
  `.execute(db)
  const perspectiveRevisionIds = perspectiveRevisions.rows.map((row) => row.id)
  if (perspectiveRevisionIds.length) {
    await db
      .updateTable('assertion_revisions')
      .set((eb) => ({
        asserted_by_id: eb
          .case()
          .when('asserted_by_id', '=', options.fromId)
          .then(options.intoId)
          .else(eb.ref('asserted_by_id'))
          .end(),
        reported_by_id: eb
          .case()
          .when('reported_by_id', '=', options.fromId)
          .then(options.intoId)
          .else(eb.ref('reported_by_id'))
          .end(),
      }))
      .where('id', 'in', perspectiveRevisionIds)
      .execute()
  }

  const contextRevisions = await db
    .selectFrom('assertion_contexts')
    .select(['assertion_revision_id'])
    .where('object_id', '=', options.fromId)
    .execute()
  const contextRevisionIds = [...new Set(contextRevisions.map((row) => row.assertion_revision_id))]
  for (const revisionId of contextRevisionIds) {
    await db
      .deleteFrom('assertion_contexts')
      .where('assertion_revision_id', '=', revisionId)
      .where('object_id', '=', options.intoId)
      .execute()
    await db
      .updateTable('assertion_contexts')
      .set({ object_id: options.intoId })
      .where('assertion_revision_id', '=', revisionId)
      .where('object_id', '=', options.fromId)
      .execute()
  }

  const payload: MergePayload = {
    mappingId,
    aliasIds: aliases.map((alias) => alias.id),
    aliasPreferred: Object.fromEntries(aliases.map((alias) => [alias.id, alias.is_preferred])),
    assertionIds: [...new Set(assertions.map((assertion) => assertion.id))],
    propositionIds,
    relationParticipantIds: participantIds,
    perspectiveRevisionIds,
    contextRevisionIds,
    valueIds: [...new Set(valueIds)],
    ...(options.reason ? { reason: options.reason } : {}),
  }
  await db
    .updateTable('identity_mappings')
    .set({ payload: JSON.stringify(payload) })
    .where('id', '=', mappingId)
    .execute()
  recorder.record({
    kind: 'merge',
    objectId: options.intoId,
    payload,
  })
  recorder.affect({ id: options.intoId, kind: 'entity', label: 'Merged identity' })
  recorder.affect({ id: options.fromId, kind: 'entity', label: 'Merged identity' })
  return payload
}

async function valueObjectForId(db: Executor, valueId: string | null): Promise<unknown> {
  if (!valueId) return null
  const row = await db
    .selectFrom('values')
    .select('payload')
    .where('id', '=', valueId)
    .executeTakeFirst()
  if (!row) return null
  return typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload
}

export async function unmergeEntities(
  db: Executor,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  options: { changesetId: string; mappingId: string; reason?: string },
): Promise<void> {
  const mapping = await db
    .selectFrom('identity_mappings')
    .selectAll()
    .where('id', '=', options.mappingId)
    .where('reverted_at', 'is', null)
    .executeTakeFirst()
  if (!mapping) {
    const error = new Error('Active merge mapping not found')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  const payload = (
    typeof mapping.payload === 'string' ? JSON.parse(mapping.payload) : mapping.payload
  ) as MergePayload

  for (const aliasId of payload.aliasIds ?? []) {
    await db
      .updateTable('identity_aliases')
      .set({
        entity_id: mapping.from_entity_id,
        is_preferred: payload.aliasPreferred?.[aliasId] === true,
      })
      .where('id', '=', aliasId)
      .execute()
  }

  const assertions = await db
    .selectFrom('assertions')
    .select('id')
    .where('id', 'in', payload.assertionIds ?? [])
    .execute()
  for (const assertion of assertions) {
    const assertionRow = await db
      .selectFrom('assertions')
      .select('current_revision')
      .where('id', '=', assertion.id)
      .executeTakeFirst()
    if (!assertionRow) continue
    const current = await db
      .selectFrom('assertion_revisions')
      .innerJoin('propositions', 'propositions.id', 'assertion_revisions.proposition_id')
      .select([
        'assertion_revisions.id as revision_id',
        'assertion_revisions.revision',
        'assertion_revisions.basis',
        'assertion_revisions.status',
        'assertion_revisions.modality',
        'assertion_revisions.polarity',
        'assertion_revisions.validity_kind',
        'assertion_revisions.valid_from',
        'assertion_revisions.valid_to',
        'assertion_revisions.approximate',
        'assertion_revisions.asserted_by_id',
        'assertion_revisions.reported_by_id',
        'propositions.kind',
        'propositions.definition_id',
        'propositions.value_id',
      ])
      .where('assertion_revisions.assertion_id', '=', assertion.id)
      .where('assertion_revisions.revision', '=', assertionRow.current_revision)
      .executeTakeFirst()
    if (!current) continue
    const definition = catalog.requireId(current.definition_id)
    const proposition = await recordProposition(db, catalog, {
      kind: current.kind === 'classification' ? 'classification' : 'property',
      subjectId: mapping.from_entity_id,
      definitionKey: definition.key,
      ...(current.kind === 'property' && current.value_id
        ? { value: await valueFromId(db, current.value_id) }
        : {}),
    })
    await appendAssertionRevision(db, {
      assertionId: assertion.id,
      expectedRevision: assertionRow.current_revision,
      propositionId: proposition.propositionId,
      changesetId: options.changesetId,
      recorder,
      label: 'Unmerged claim',
      payload: { unmergedToEntityId: mapping.from_entity_id },
    })
  }

  if (payload.relationParticipantIds?.length) {
    await db
      .updateTable('relation_participants')
      .set({ object_id: mapping.from_entity_id })
      .where('id', 'in', payload.relationParticipantIds)
      .execute()
  }
  if (payload.perspectiveRevisionIds?.length) {
    await db
      .updateTable('assertion_revisions')
      .set((eb) => ({
        asserted_by_id: eb
          .case()
          .when('asserted_by_id', '=', mapping.to_entity_id)
          .then(mapping.from_entity_id)
          .else(eb.ref('asserted_by_id'))
          .end(),
        reported_by_id: eb
          .case()
          .when('reported_by_id', '=', mapping.to_entity_id)
          .then(mapping.from_entity_id)
          .else(eb.ref('reported_by_id'))
          .end(),
      }))
      .where('id', 'in', payload.perspectiveRevisionIds)
      .execute()
  }
  if (payload.valueIds?.length) {
    await db
      .updateTable('values')
      .set({ reference_id: mapping.from_entity_id })
      .where('id', 'in', payload.valueIds)
      .where('reference_id', '=', mapping.to_entity_id)
      .execute()
  }
  if (payload.contextRevisionIds?.length) {
    for (const revisionId of payload.contextRevisionIds) {
      await db
        .deleteFrom('assertion_contexts')
        .where('assertion_revision_id', '=', revisionId)
        .where('object_id', '=', mapping.from_entity_id)
        .execute()
      await db
        .updateTable('assertion_contexts')
        .set({ object_id: mapping.from_entity_id })
        .where('assertion_revision_id', '=', revisionId)
        .where('object_id', '=', mapping.to_entity_id)
        .execute()
    }
  }

  await db
    .updateTable('identity_mappings')
    .set({
      reverted_at: sql`now()`,
      reverted_by_changeset_id: options.changesetId,
    })
    .where('id', '=', options.mappingId)
    .execute()
  recorder.record({
    kind: 'unmerge',
    objectId: mapping.from_entity_id,
    payload: { mappingId: options.mappingId, reason: options.reason ?? null },
  })
  recorder.affect({ id: mapping.from_entity_id, kind: 'entity', label: 'Restored identity' })
  recorder.affect({ id: mapping.to_entity_id, kind: 'entity', label: 'Split identity' })
  recorder.warn(
    'UNMERGE_AMBIGUOUS',
    'Claims created after the merge remain with the surviving identity; review them if they belong to the restored identity.',
  )
}

export async function splitEntity(
  db: Executor,
  context: ServiceContext,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  options: {
    changesetId: string
    sourceId: string
    label: string
    typeKeys: string[]
    assertionIds: string[]
    participantIds: string[]
    reason?: string
  },
): Promise<{ newEntityId: string }> {
  const source = await db
    .selectFrom('entities')
    .select('id')
    .where('id', '=', options.sourceId)
    .executeTakeFirst()
  if (!source) {
    const error = new Error('Source entity not found')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  const newEntityId = await createEntity(db, context, catalog, recorder, {
    label: options.label,
    typeKeys: options.typeKeys,
    qualifiers: { basis: 'stated', status: 'accepted', modality: 'actual' },
    changesetId: options.changesetId,
  })

  for (const assertionId of options.assertionIds) {
    const assertion = await db
      .selectFrom('assertions')
      .select('current_revision')
      .where('id', '=', assertionId)
      .executeTakeFirst()
    if (!assertion) continue
    const current = await db
      .selectFrom('assertion_revisions')
      .innerJoin('propositions', 'propositions.id', 'assertion_revisions.proposition_id')
      .select([
        'assertion_revisions.revision',
        'assertion_revisions.basis',
        'assertion_revisions.status',
        'assertion_revisions.modality',
        'assertion_revisions.polarity',
        'assertion_revisions.validity_kind',
        'assertion_revisions.valid_from',
        'assertion_revisions.valid_to',
        'assertion_revisions.approximate',
        'assertion_revisions.asserted_by_id',
        'assertion_revisions.reported_by_id',
        'propositions.kind',
        'propositions.definition_id',
        'propositions.subject_id',
        'propositions.value_id',
      ])
      .where('assertion_revisions.assertion_id', '=', assertionId)
      .where('assertion_revisions.revision', '=', assertion.current_revision)
      .executeTakeFirst()
    if (!current || current.kind === 'relation' || current.subject_id !== options.sourceId) continue
    const definition = catalog.requireId(current.definition_id)
    const proposition = await recordProposition(db, catalog, {
      kind: current.kind === 'classification' ? 'classification' : 'property',
      subjectId: newEntityId,
      definitionKey: definition.key,
      ...(current.kind === 'property' && current.value_id
        ? { value: await valueFromId(db, current.value_id) }
        : {}),
    })
    await appendAssertionRevision(db, {
      assertionId,
      expectedRevision: assertion.current_revision,
      propositionId: proposition.propositionId,
      changesetId: options.changesetId,
      recorder,
      label: 'Split claim',
      payload: { splitToEntityId: newEntityId },
    })
  }

  if (options.participantIds.length) {
    const participants = await db
      .selectFrom('relation_participants')
      .innerJoin(
        'relation_revisions',
        'relation_revisions.id',
        'relation_participants.relation_revision_id',
      )
      .select(['relation_revisions.relation_id'])
      .distinct()
      .where('relation_participants.id', 'in', options.participantIds)
      .where('relation_participants.object_id', '=', options.sourceId)
      .execute()
    for (const row of participants) {
      await reviseRelationParticipants(db, context, catalog, recorder, {
        relationId: row.relation_id,
        changesetId: options.changesetId,
        move: { fromObjectId: options.sourceId, toObjectId: newEntityId },
        note: 'Identity split moved a participant',
      })
    }
  }
  recorder.record({
    kind: 'split',
    objectId: newEntityId,
    label: options.label,
    payload: {
      sourceId: options.sourceId,
      assertions: options.assertionIds.length,
      participants: options.participantIds.length,
      reason: options.reason ?? null,
    },
  })
  recorder.affect({ id: options.sourceId, kind: 'entity', label: 'Split identity' })
  return { newEntityId }
}

async function valueFromId(db: Executor, valueId: string) {
  const row = await db
    .selectFrom('values')
    .select('payload')
    .where('id', '=', valueId)
    .executeTakeFirst()
  if (!row) throw new Error('Value not found')
  return typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload
}
