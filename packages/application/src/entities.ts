import { definitionKeySchema, type EvidenceInput } from '@datum/contracts'
import type { CatalogSnapshot } from '@datum/database'
import { normalizeLabel } from '@datum/kernel'
import { sql } from 'kysely'
import type { ChangeRecorder, Executor } from './changeset'
import { type ClaimQualifiers, recordClassificationClaim, recordPropertyClaim } from './claims'
import type { ServiceContext } from './context'
import { newId } from './ids'

export interface CreateEntityOptions {
  label: string
  /** The label only describes the entity ("my neighbour"); a real name replaces it later. */
  labelKind?: 'name' | 'description'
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
      kind: options.labelKind ?? 'name',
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

/**
 * Removes every spelling of one name from an identity. Names are lookup affordances, not claims,
 * so the row goes; the changeset keeps the label and reason. An identity always keeps one name,
 * and losing the preferred name promotes the oldest remaining one.
 */
export async function removeAlias(
  db: Executor,
  recorder: ChangeRecorder,
  options: { entityId: string; label: string; reason?: string },
): Promise<void> {
  const aliases = await db
    .selectFrom('identity_aliases')
    .select(['id', 'label', 'normalized', 'is_preferred', 'created_at'])
    .where('entity_id', '=', options.entityId)
    .orderBy('created_at')
    .orderBy('id')
    .execute()
  const normalized = normalizeLabel(options.label)
  const removed = aliases.filter((alias) => alias.normalized === normalized)
  if (!removed.length) {
    const error = new Error(`"${options.label}" is not a name of this identity`)
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  const remaining = aliases.filter((alias) => alias.normalized !== normalized)
  const survivor = remaining[0]
  if (!survivor) {
    const error = new Error('An identity keeps at least one name')
    Object.assign(error, { code: 'CONFLICT' })
    throw error
  }
  await db
    .deleteFrom('identity_aliases')
    .where(
      'id',
      'in',
      removed.map((alias) => alias.id),
    )
    .execute()
  if (
    removed.some((alias) => alias.is_preferred) &&
    !remaining.some((alias) => alias.is_preferred)
  ) {
    await setPreferredAlias(db, options.entityId, survivor.id)
  }
  for (const alias of removed) {
    recorder.record({
      kind: 'alias_removed',
      objectId: options.entityId,
      label: alias.label,
      payload: { aliasId: alias.id, reason: options.reason ?? null },
    })
  }
  recorder.affect({ id: options.entityId, kind: 'entity', label: survivor.label })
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
  const normalized = normalizeLabel(query)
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
