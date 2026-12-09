import { type AssertionStatus, type Value, valueSchema } from '@datum/contracts'
import type { CatalogSnapshot } from '@datum/database'
import { sql } from 'kysely'
import { appendAssertionRevision, recordProposition } from './assertions'
import type { ChangeRecorder, Executor } from './changeset'
import type { ServiceContext } from './context'
import { createEntity } from './entities'
import { newId } from './ids'
import { reviseRelationParticipants } from './relations'
import { retractAssertion, reviseAssertion } from './revisions'

/**
 * Where a claim named the merged identity. A context the survivor already shared is `joined`:
 * unmerging adds the restored identity back beside the survivor instead of replacing it.
 */
interface ClaimSlots {
  subject: boolean
  value: boolean
  assertedBy: boolean
  reportedBy: boolean
  context: false | 'moved' | 'joined'
}

/**
 * What a merge changed, so that unmerging puts back exactly that. A merge appends revisions:
 * every claim and connection that named the merged identity gets a new revision naming the
 * survivor, while earlier revisions keep naming the identity as it was. A query at a time before
 * the merge still sees two identities, each with its own names.
 */
export interface MergePayload {
  mappingId: string
  /** Names copied onto the survivor. The merged identity keeps its own. */
  copiedAliasIds: string[]
  claims: Array<{ assertionId: string } & ClaimSlots>
  /** Connections and the roles in which the merged identity took part. */
  connections: Array<{ relationId: string; slots: Array<{ roleKey: string; ordinal: number }> }>
  /**
   * Connections only between the two identities, retracted because they would join the survivor
   * to itself, with the status each had before.
   */
  retracted: Record<string, AssertionStatus>
  reason?: string
}

/**
 * What merges recorded before they kept history: rows were rewritten in place. Unmerging one of
 * them still has to reverse those rewrites, so its record is read as it was written.
 */
interface RewrittenMergePayload {
  aliasIds: string[]
  aliasPreferred: Record<string, boolean>
  assertionIds: string[]
  propositionIds: string[]
  relationParticipantIds: string[]
  perspectiveRevisionIds: string[]
  contextRevisionIds: string[]
  valueIds: string[]
}

async function activeMapping(
  db: Executor,
  column: 'from_entity_id' | 'to_entity_id',
  entityId: string,
): Promise<boolean> {
  const row = await db
    .selectFrom('identity_mappings')
    .select('id')
    .where(column, '=', entityId)
    .where('reverted_at', 'is', null)
    .executeTakeFirst()
  return !!row
}

async function assertMergeable(db: Executor, fromId: string, intoId: string): Promise<void> {
  if (fromId === intoId) throw new Error('Cannot merge an entity into itself')
  const found = await db
    .selectFrom('entities')
    .select('id')
    .where('id', 'in', [fromId, intoId])
    .execute()
  if (found.length !== 2) {
    const error = new Error('Both identities must be existing entities')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  const conflicts: Array<[boolean, string]> = [
    [
      await activeMapping(db, 'from_entity_id', fromId),
      'This identity is already merged into another entity',
    ],
    [
      await activeMapping(db, 'from_entity_id', intoId),
      'The surviving identity is itself merged into another entity. Unmerge it first.',
    ],
    [
      await activeMapping(db, 'to_entity_id', fromId),
      'Other identities are already merged into this one. Unmerge them before merging it elsewhere.',
    ],
  ]
  for (const [conflict, message] of conflicts) {
    if (!conflict) continue
    const error = new Error(message)
    Object.assign(error, { code: 'CONFLICT' })
    throw error
  }
}

/**
 * Connections whose current revision has this participant, retracted ones included so that a
 * connection restored later never names an identity that was merged away.
 */
async function connectionsOf(
  db: Executor,
  entityId: string,
): Promise<
  Array<{
    relationId: string
    slots: Array<{ roleKey: string; ordinal: number }>
    others: string[]
  }>
> {
  const rows = await sql<{
    relation_id: string
    slots: Array<{ roleKey: string; ordinal: number }>
    others: string[] | null
  }>`
    SELECT r.id AS relation_id,
           json_agg(json_build_object('roleKey', rp.role_key, 'ordinal', rp.ordinal))
             FILTER (WHERE rp.object_id = ${entityId}) AS slots,
           array_agg(DISTINCT rp.object_id::text)
             FILTER (WHERE rp.object_id IS NOT NULL AND rp.object_id <> ${entityId}) AS others
      FROM relations r
      JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
      JOIN relation_participants rp ON rp.relation_revision_id = rr.id
     GROUP BY r.id
    HAVING bool_or(rp.object_id = ${entityId})
     ORDER BY r.id
  `.execute(db)
  return rows.rows.map((row) => ({
    relationId: row.relation_id,
    slots: row.slots,
    others: row.others ?? [],
  }))
}

/** Unretracted claims that a connection exists. */
async function liveExistenceClaims(
  db: Executor,
  relationId: string,
): Promise<Array<{ assertionId: string; revision: number; status: AssertionStatus }>> {
  const rows = await sql<{ assertion_id: string; revision: number; status: AssertionStatus }>`
    SELECT a.id AS assertion_id, a.current_revision AS revision, ar.status
      FROM assertions a
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN propositions p ON p.id = ar.proposition_id
     WHERE p.kind = 'relation' AND p.relation_id = ${relationId} AND ar.status <> 'retracted'
     ORDER BY a.id
  `.execute(db)
  return rows.rows.map((row) => ({
    assertionId: row.assertion_id,
    revision: row.revision,
    status: row.status,
  }))
}

/**
 * Claims whose current revision names this identity: as the subject or a referenced value of a
 * fact, as who asserted or reported it, or as a context it was made in. Retracted claims are
 * included for the same reason as in `connectionsOf`.
 */
async function claimsNaming(db: Executor, entityId: string): Promise<string[]> {
  const rows = await sql<{ assertion_id: string }>`
    SELECT a.id AS assertion_id
      FROM assertions a
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN propositions p ON p.id = ar.proposition_id
      LEFT JOIN "values" v ON v.id = p.value_id
     WHERE (p.kind IN ('classification', 'property')
            AND (p.subject_id = ${entityId} OR v.reference_id = ${entityId}))
        OR ar.asserted_by_id = ${entityId}
        OR ar.reported_by_id = ${entityId}
        OR EXISTS (
          SELECT 1 FROM assertion_contexts ac
           WHERE ac.assertion_revision_id = ar.id AND ac.object_id = ${entityId}
        )
     ORDER BY a.id
  `.execute(db)
  return rows.rows.map((row) => row.assertion_id)
}

/**
 * Restates a claim with one identity in place of another, as a new revision of the same claim.
 * Merging finds every slot that names `from`; unmerging passes the slots the merge recorded and
 * restores only those, so a slot that named the survivor before the merge stays as it was.
 */
async function restateClaim(
  db: Executor,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  options: {
    assertionId: string
    from: string
    to: string
    changesetId: string
    label: string
    restore?: ClaimSlots
  },
): Promise<ClaimSlots | null> {
  const { from, to, restore } = options
  const found = await sql<{
    revision: number
    proposition_id: string
    kind: 'classification' | 'property' | 'relation'
    subject_id: string | null
    definition_id: string
    value_id: string | null
    reference_id: string | null
    asserted_by_id: string | null
    reported_by_id: string | null
    context_ids: string[]
  }>`
    SELECT a.current_revision AS revision, p.id AS proposition_id, p.kind, p.subject_id,
           p.definition_id, p.value_id, v.reference_id, ar.asserted_by_id, ar.reported_by_id,
           ARRAY(
             SELECT ac.object_id::text FROM assertion_contexts ac
              WHERE ac.assertion_revision_id = ar.id
           ) AS context_ids
      FROM assertions a
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN propositions p ON p.id = ar.proposition_id
      LEFT JOIN "values" v ON v.id = p.value_id
     WHERE a.id = ${options.assertionId}
  `.execute(db)
  const row = found.rows[0]
  if (!row) return null
  const fact = row.kind !== 'relation'
  const inContext = row.context_ids.includes(from)
  const slots: ClaimSlots = {
    subject: fact && row.subject_id === from && (restore?.subject ?? true),
    value: fact && row.reference_id === from && (restore?.value ?? true),
    assertedBy: row.asserted_by_id === from && (restore?.assertedBy ?? true),
    reportedBy: row.reported_by_id === from && (restore?.reportedBy ?? true),
    context: !inContext
      ? false
      : restore
        ? restore.context
        : row.context_ids.includes(to)
          ? 'joined'
          : 'moved',
  }
  if (!slots.subject && !slots.value && !slots.assertedBy && !slots.reportedBy && !slots.context) {
    return null
  }

  let propositionId = row.proposition_id
  if (row.kind !== 'relation' && (slots.subject || slots.value)) {
    const stored = row.value_id ? await valueFromId(db, row.value_id) : null
    const proposition = await recordProposition(db, catalog, {
      kind: row.kind,
      subjectId: slots.subject ? to : (row.subject_id as string),
      definitionKey: catalog.requireId(row.definition_id).key,
      ...(stored
        ? { value: slots.value && stored.kind === 'reference' ? { ...stored, id: to } : stored }
        : {}),
    })
    propositionId = proposition.propositionId
  }
  const contexts = new Set(row.context_ids)
  if (slots.context === 'moved' || (slots.context === 'joined' && !restore)) contexts.delete(from)
  if (slots.context) contexts.add(to)

  await appendAssertionRevision(db, {
    assertionId: options.assertionId,
    expectedRevision: row.revision,
    propositionId,
    changesetId: options.changesetId,
    recorder,
    label: options.label,
    perspective: {
      assertedById: slots.assertedBy ? to : row.asserted_by_id,
      reportedById: slots.reportedBy ? to : row.reported_by_id,
      contextIds: [...contexts],
    },
    payload: { identityFrom: from, identityTo: to },
  })
  return slots
}

export async function mergeEntities(
  db: Executor,
  context: ServiceContext,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  options: {
    changesetId: string
    fromId: string
    intoId: string
    reason?: string
  },
): Promise<MergePayload> {
  const { fromId, intoId, changesetId } = options
  await assertMergeable(db, fromId, intoId)
  const mappingId = newId()
  await db
    .insertInto('identity_mappings')
    .values({
      id: mappingId,
      from_entity_id: fromId,
      to_entity_id: intoId,
      changeset_id: changesetId,
      payload: JSON.stringify({ reason: options.reason ?? null }),
    })
    .execute()

  // The survivor answers to the merged identity's names; the merged identity keeps them too, so
  // knowledge read as of an earlier time still shows it by name.
  const survivorNames = new Set(
    (
      await db
        .selectFrom('identity_aliases')
        .select('normalized')
        .where('entity_id', '=', intoId)
        .execute()
    ).map((alias) => alias.normalized),
  )
  const names = await db
    .selectFrom('identity_aliases')
    .select(['label', 'normalized', 'kind', 'language', 'source_id'])
    .where('entity_id', '=', fromId)
    .orderBy('created_at')
    .execute()
  const copiedAliasIds: string[] = []
  for (const name of names) {
    if (survivorNames.has(name.normalized)) continue
    survivorNames.add(name.normalized)
    const id = newId()
    await db
      .insertInto('identity_aliases')
      .values({
        id,
        entity_id: intoId,
        ...name,
        is_preferred: false,
        created_changeset_id: changesetId,
      })
      .execute()
    copiedAliasIds.push(id)
  }

  const connections: MergePayload['connections'] = []
  const retracted: MergePayload['retracted'] = {}
  for (const connection of await connectionsOf(db, fromId)) {
    if (connection.others.length > 0 && connection.others.every((id) => id === intoId)) {
      // A connection between the two would join the survivor to itself.
      for (const claim of await liveExistenceClaims(db, connection.relationId)) {
        await retractAssertion(db, recorder, {
          assertionId: claim.assertionId,
          expectedRevision: claim.revision,
          reason: 'Both sides are now the same identity',
          changesetId,
        })
        retracted[claim.assertionId] = claim.status
      }
      continue
    }
    await reviseRelationParticipants(db, context, catalog, recorder, {
      relationId: connection.relationId,
      changesetId,
      move: { fromObjectId: fromId, toObjectId: intoId },
      note: 'Merged identity',
    })
    connections.push({ relationId: connection.relationId, slots: connection.slots })
  }

  const claims: MergePayload['claims'] = []
  for (const assertionId of await claimsNaming(db, fromId)) {
    const slots = await restateClaim(db, catalog, recorder, {
      assertionId,
      from: fromId,
      to: intoId,
      changesetId,
      label: 'Merged identity',
    })
    if (slots) claims.push({ assertionId, ...slots })
  }

  const payload: MergePayload = {
    mappingId,
    copiedAliasIds,
    claims,
    connections,
    retracted,
    ...(options.reason ? { reason: options.reason } : {}),
  }
  await db
    .updateTable('identity_mappings')
    .set({ payload: JSON.stringify(payload) })
    .where('id', '=', mappingId)
    .execute()
  recorder.record({ kind: 'merge', objectId: intoId, payload })
  recorder.affect({ id: intoId, kind: 'entity', label: 'Merged identity' })
  recorder.affect({ id: fromId, kind: 'entity', label: 'Merged identity' })
  return payload
}

export async function unmergeEntities(
  db: Executor,
  context: ServiceContext,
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
  const stored = (
    typeof mapping.payload === 'string' ? JSON.parse(mapping.payload) : mapping.payload
  ) as MergePayload | RewrittenMergePayload
  const fromId = mapping.from_entity_id
  const intoId = mapping.to_entity_id

  if ('propositionIds' in stored) {
    await reverseRewrittenMerge(db, catalog, recorder, {
      payload: stored,
      fromId,
      intoId,
      changesetId: options.changesetId,
    })
  } else {
    for (const connection of stored.connections) {
      await reviseRelationParticipants(db, context, catalog, recorder, {
        relationId: connection.relationId,
        changesetId: options.changesetId,
        move: { fromObjectId: intoId, toObjectId: fromId, slots: connection.slots },
        note: 'Unmerged identity',
      })
    }
    for (const { assertionId, ...restore } of stored.claims) {
      await restateClaim(db, catalog, recorder, {
        assertionId,
        from: intoId,
        to: fromId,
        changesetId: options.changesetId,
        label: 'Unmerged identity',
        restore,
      })
    }
    for (const [assertionId, status] of Object.entries(stored.retracted)) {
      const current = await db
        .selectFrom('assertions')
        .select('current_revision')
        .where('id', '=', assertionId)
        .executeTakeFirst()
      if (!current) continue
      await reviseAssertion(db, catalog, recorder, {
        assertionId,
        expectedRevision: current.current_revision,
        status,
        note: 'Restored when the identities were separated again',
        changesetId: options.changesetId,
      })
    }
    // A copied name the owner has since chosen as the survivor's own stays with it.
    if (stored.copiedAliasIds.length) {
      await db
        .deleteFrom('identity_aliases')
        .where('id', 'in', stored.copiedAliasIds)
        .where('is_preferred', '=', false)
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
    objectId: fromId,
    payload: { mappingId: options.mappingId, reason: options.reason ?? null },
  })
  recorder.affect({ id: fromId, kind: 'entity', label: 'Restored identity' })
  recorder.affect({ id: intoId, kind: 'entity', label: 'Split identity' })
  recorder.warn(
    'UNMERGE_AMBIGUOUS',
    'Claims created after the merge remain with the surviving identity; review them if they belong to the restored identity.',
  )
}

/** Reverses a merge recorded before merges kept history, which rewrote rows in place. */
async function reverseRewrittenMerge(
  db: Executor,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  options: {
    payload: RewrittenMergePayload
    fromId: string
    intoId: string
    changesetId: string
  },
): Promise<void> {
  const { payload, fromId, intoId } = options
  for (const aliasId of payload.aliasIds ?? []) {
    await db
      .updateTable('identity_aliases')
      .set({ entity_id: fromId, is_preferred: payload.aliasPreferred?.[aliasId] === true })
      .where('id', '=', aliasId)
      .execute()
  }
  for (const assertionId of payload.assertionIds ?? []) {
    const assertionRow = await db
      .selectFrom('assertions')
      .select('current_revision')
      .where('id', '=', assertionId)
      .executeTakeFirst()
    if (!assertionRow) continue
    const current = await db
      .selectFrom('assertion_revisions')
      .innerJoin('propositions', 'propositions.id', 'assertion_revisions.proposition_id')
      .select(['propositions.kind', 'propositions.definition_id', 'propositions.value_id'])
      .where('assertion_revisions.assertion_id', '=', assertionId)
      .where('assertion_revisions.revision', '=', assertionRow.current_revision)
      .executeTakeFirst()
    if (!current) continue
    const proposition = await recordProposition(db, catalog, {
      kind: current.kind === 'classification' ? 'classification' : 'property',
      subjectId: fromId,
      definitionKey: catalog.requireId(current.definition_id).key,
      ...(current.kind === 'property' && current.value_id
        ? { value: await valueFromId(db, current.value_id) }
        : {}),
    })
    await appendAssertionRevision(db, {
      assertionId,
      expectedRevision: assertionRow.current_revision,
      propositionId: proposition.propositionId,
      changesetId: options.changesetId,
      recorder,
      label: 'Unmerged claim',
      payload: { unmergedToEntityId: fromId },
    })
  }
  if (payload.relationParticipantIds?.length) {
    await db
      .updateTable('relation_participants')
      .set({ object_id: fromId })
      .where('id', 'in', payload.relationParticipantIds)
      .execute()
  }
  if (payload.perspectiveRevisionIds?.length) {
    await db
      .updateTable('assertion_revisions')
      .set((eb) => ({
        asserted_by_id: eb
          .case()
          .when('asserted_by_id', '=', intoId)
          .then(fromId)
          .else(eb.ref('asserted_by_id'))
          .end(),
        reported_by_id: eb
          .case()
          .when('reported_by_id', '=', intoId)
          .then(fromId)
          .else(eb.ref('reported_by_id'))
          .end(),
      }))
      .where('id', 'in', payload.perspectiveRevisionIds)
      .execute()
  }
  if (payload.valueIds?.length) {
    await db
      .updateTable('values')
      .set({ reference_id: fromId })
      .where('id', 'in', payload.valueIds)
      .where('reference_id', '=', intoId)
      .execute()
  }
  for (const revisionId of payload.contextRevisionIds ?? []) {
    await db
      .deleteFrom('assertion_contexts')
      .where('assertion_revision_id', '=', revisionId)
      .where('object_id', '=', fromId)
      .execute()
    await db
      .updateTable('assertion_contexts')
      .set({ object_id: fromId })
      .where('assertion_revision_id', '=', revisionId)
      .where('object_id', '=', intoId)
      .execute()
  }
}

/** Records that two identities are different, so duplicate detection never offers them again. */
export async function markDistinct(
  db: Executor,
  recorder: ChangeRecorder,
  options: { changesetId: string; firstId: string; secondId: string; reason?: string },
): Promise<void> {
  if (options.firstId === options.secondId) {
    const error = new Error('Choose two different identities')
    Object.assign(error, { code: 'VALIDATION' })
    throw error
  }
  const [first, second] = [options.firstId, options.secondId].sort() as [string, string]
  const found = await db
    .selectFrom('entities')
    .select('id')
    .where('id', 'in', [first, second])
    .execute()
  if (found.length !== 2) {
    const error = new Error('Both identities must be existing entities')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  await db
    .insertInto('identity_distinctions')
    .values({
      first_entity_id: first,
      second_entity_id: second,
      changeset_id: options.changesetId,
      reason: options.reason ?? null,
    })
    .onConflict((conflict) => conflict.columns(['first_entity_id', 'second_entity_id']).doNothing())
    .execute()
  recorder.record({
    kind: 'distinct',
    objectId: first,
    payload: { firstId: first, secondId: second, reason: options.reason ?? null },
  })
  recorder.affect({ id: first, kind: 'entity', label: 'Kept apart' })
  recorder.affect({ id: second, kind: 'entity', label: 'Kept apart' })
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

async function valueFromId(db: Executor, valueId: string): Promise<Value> {
  const row = await db
    .selectFrom('values')
    .select('payload')
    .where('id', '=', valueId)
    .executeTakeFirst()
  if (!row) throw new Error('Value not found')
  return valueSchema.parse(typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload)
}
