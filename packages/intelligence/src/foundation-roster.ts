import {
  addAlias,
  ChangeRecorder,
  createEntity,
  type Executor,
  finishChangeset,
  loadCatalog,
  recordClassificationClaim,
  recordPropertyClaim,
  type ServiceContext,
  startChangeset,
} from '@datum/application'
import {
  DatumError,
  type EvidenceInput,
  type FoundationRoster,
  type FoundationRosterEntity,
} from '@datum/contracts'
import type { Database } from '@datum/database'
import { isSubtypeOf, normalizeLabel } from '@datum/kernel'
import { sql, type Transaction } from 'kysely'

interface ExistingEntity {
  id: string
  label: string
  aliases: string[]
  typeKeys: string[]
}

interface RosterResolution {
  byKey: Map<string, string>
  existing: Map<string, ExistingEntity>
  types: Map<string, Set<string>>
  aliases: Map<string, Set<string>>
  described: Set<string>
}

export interface FoundationRosterBootstrap {
  changesetId: string
  resolvedEntities: Record<string, string>
  created: number
  reused: number
}

function rosterKey(entity: FoundationRosterEntity, index: number): string {
  return entity.key ?? `roster_${index + 1}`
}

function rosterNames(entity: FoundationRosterEntity): string[] {
  return [entity.label, ...entity.aliases]
}

function invalid(message: string, details?: unknown): DatumError {
  return new DatumError('VALIDATION', message, { status: 422, details })
}

function compatibleTypes(
  left: readonly string[],
  right: readonly string[],
  catalog: Awaited<ReturnType<typeof loadCatalog>>,
): boolean {
  if (!left.length || !right.length) return true
  return left.some((a) =>
    right.some(
      (b) => a === b || isSubtypeOf(a, b, catalog.kernel) || isSubtypeOf(b, a, catalog.kernel),
    ),
  )
}

function validateRosterShape(roster: FoundationRoster): void {
  const keys = new Set<string>()
  const names = new Map<string, string>()
  for (const [index, entity] of roster.entities.entries()) {
    const key = rosterKey(entity, index)
    if (keys.has(key)) {
      throw invalid(`The roster uses the key "${key}" more than once.`, { key })
    }
    keys.add(key)
    for (const name of rosterNames(entity)) {
      const normalized = normalizeLabel(name)
      const previous = names.get(normalized)
      if (previous) {
        throw invalid(
          `The roster uses "${name}" for both "${previous}" and "${entity.label}". Each name or alias must identify one roster entity.`,
          { name, firstLabel: previous, secondLabel: entity.label },
        )
      }
      names.set(normalized, entity.label)
    }
  }
}

async function resolveRoster(
  db: Executor,
  context: ServiceContext,
  roster: FoundationRoster,
  catalog: Awaited<ReturnType<typeof loadCatalog>>,
): Promise<RosterResolution> {
  validateRosterShape(roster)
  for (const entity of roster.entities) {
    for (const typeKey of entity.types) {
      const definition = catalog.requireKey(typeKey)
      if (definition.kind !== 'entity_type') {
        throw invalid(`"${entity.label}" uses ${typeKey}, which is not an entity type.`, {
          label: entity.label,
          typeKey,
        })
      }
    }
  }

  const namesByKey = new Map<string, string[]>()
  const allNames = new Set<string>()
  for (const [index, entity] of roster.entities.entries()) {
    const key = rosterKey(entity, index)
    const names = rosterNames(entity).map((name) => normalizeLabel(name))
    namesByKey.set(key, names)
    for (const name of names) allNames.add(name)
  }

  const aliases = await sql<{ entity_id: string; normalized: string }>`
    SELECT a.entity_id, a.normalized
      FROM identity_aliases a
     WHERE a.normalized IN (${sql.join(
       [...allNames].map((name) => sql`${name}`),
       sql`, `,
     )})
       AND NOT EXISTS (
         SELECT 1 FROM identity_mappings m
          WHERE m.from_entity_id = a.entity_id AND m.reverted_at IS NULL
       )
  `.execute(db)

  const matches = new Map<string, Set<string>>()
  for (const row of aliases.rows) {
    const group = matches.get(row.normalized) ?? new Set<string>()
    group.add(row.entity_id)
    matches.set(row.normalized, group)
  }

  const byKey = new Map<string, string>()
  for (const [index, entity] of roster.entities.entries()) {
    const key = rosterKey(entity, index)
    const ids = new Set<string>()
    for (const name of namesByKey.get(key) ?? []) {
      for (const id of matches.get(name) ?? []) ids.add(id)
    }
    if (ids.size > 1) {
      throw invalid(
        `The roster identity "${entity.label}" matches more than one existing entity. Resolve those identities before importing the roster.`,
        { key, label: entity.label, entityIds: [...ids] },
      )
    }
    const [id] = ids
    if (!id) continue
    if (id === context.ownerEntityId) {
      throw invalid(
        `The roster entry "${entity.label}" matches the owner. The owner is implicit and must not be a roster entity.`,
        { key, label: entity.label },
      )
    }
    byKey.set(key, id)
  }

  const ids = [...new Set(byKey.values())]
  const details =
    ids.length === 0
      ? { rows: [] as Array<{ id: string; label: string; aliases: string[]; type_keys: string[] }> }
      : await sql<{ id: string; label: string; aliases: string[]; type_keys: string[] }>`
          SELECT e.id, vol.label,
                 ARRAY(
                   SELECT DISTINCT a.label FROM identity_aliases a
                    WHERE a.entity_id = e.id ORDER BY a.label
                 ) AS aliases,
                 ARRAY(
                   SELECT DISTINCT d.key
                     FROM propositions p
                     JOIN assertions ass ON ass.current_proposition_id = p.id
                     JOIN assertion_revisions ar ON ar.assertion_id = ass.id AND ar.revision = ass.current_revision
                     JOIN definitions d ON d.id = p.definition_id
                    WHERE p.kind = 'classification' AND p.subject_id = e.id
                      AND ar.status = 'accepted' AND ar.polarity = 'positive'
                    ORDER BY d.key
                 ) AS type_keys
            FROM entities e
            JOIN v_object_label vol ON vol.id = e.id
           WHERE e.id IN (${sql.join(
             ids.map((id) => sql`${id}::uuid`),
             sql`, `,
           )})
        `.execute(db)

  const existing = new Map<string, ExistingEntity>()
  for (const row of details.rows) {
    existing.set(row.id, {
      id: row.id,
      label: row.label,
      aliases: row.aliases,
      typeKeys: row.type_keys,
    })
  }

  for (const [index, entity] of roster.entities.entries()) {
    const key = rosterKey(entity, index)
    const id = byKey.get(key)
    if (!id) continue
    const profile = existing.get(id)
    if (!profile) continue
    if (!compatibleTypes(entity.types, profile.typeKeys, catalog)) {
      throw invalid(
        `The roster type for "${entity.label}" conflicts with the existing identity "${profile.label}".`,
        {
          key,
          label: entity.label,
          entityId: id,
          rosterTypes: entity.types,
          existingTypes: profile.typeKeys,
        },
      )
    }
  }

  const typeMap = new Map<string, Set<string>>()
  const aliasMap = new Map<string, Set<string>>()
  for (const profile of existing.values()) {
    typeMap.set(profile.id, new Set(profile.typeKeys))
    aliasMap.set(profile.id, new Set(profile.aliases.map((alias) => normalizeLabel(alias))))
  }

  const described = new Set<string>()
  if (ids.length) {
    const rows = await sql<{ subject_id: string }>`
      SELECT DISTINCT p.subject_id
        FROM propositions p
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
        JOIN definitions d ON d.id = p.definition_id
       WHERE p.kind = 'property'
         AND d.key = 'core.description'
         AND p.subject_id IN (${sql.join(
           ids.map((id) => sql`${id}::uuid`),
           sql`, `,
         )})
         AND ar.status = 'accepted'
         AND ar.polarity = 'positive'
    `.execute(db)
    for (const row of rows.rows) described.add(row.subject_id)
  }

  return { byKey, existing, types: typeMap, aliases: aliasMap, described }
}

export async function validateFoundationRoster(
  context: ServiceContext,
  roster: FoundationRoster,
): Promise<void> {
  const catalog = await loadCatalog(context.db)
  await resolveRoster(context.db, context, roster, catalog)
}

async function registerRosterEntities(
  tx: Transaction<Database>,
  runId: string,
  entityIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(entityIds)]
  if (!ids.length) return
  const rows = await sql<{
    id: string
    label: string
    aliases: string[]
    type_keys: string[]
  }>`
    SELECT e.id, vol.label,
           ARRAY(
             SELECT DISTINCT a.label FROM identity_aliases a
              WHERE a.entity_id = e.id ORDER BY a.label
           ) AS aliases,
           ARRAY(
             SELECT DISTINCT d.key
               FROM propositions p
               JOIN assertions ass ON ass.current_proposition_id = p.id
               JOIN assertion_revisions ar ON ar.assertion_id = ass.id AND ar.revision = ass.current_revision
               JOIN definitions d ON d.id = p.definition_id
              WHERE p.kind = 'classification' AND p.subject_id = e.id
                AND ar.status = 'accepted' AND ar.polarity = 'positive'
              ORDER BY d.key
           ) AS type_keys
      FROM entities e
      JOIN v_object_label vol ON vol.id = e.id
     WHERE e.id IN (${sql.join(
       ids.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
  `.execute(tx)
  for (const row of rows.rows) {
    await tx
      .insertInto('ingestion_run_entities')
      .values({
        run_id: runId,
        entity_id: row.id,
        label: row.label,
        aliases: row.aliases,
        type_keys: row.type_keys,
        first_segment_ordinal: 0,
        last_segment_ordinal: 0,
        mentions: 0,
      })
      .onConflict((conflict) =>
        conflict.columns(['run_id', 'entity_id']).doUpdateSet({
          label: row.label,
          aliases: row.aliases,
          type_keys: row.type_keys,
        }),
      )
      .execute()
  }
}

/**
 * Create or reuse every identity in the owner's canonical roster before the
 * narrative is read. The changeset is atomic with the run creation, so a failed
 * roster never leaves a half-bootstrapped reading.
 */
export async function bootstrapFoundationRoster(
  tx: Transaction<Database>,
  context: ServiceContext,
  options: {
    runId: string
    sourceRevisionId: string
    roster: FoundationRoster
  },
): Promise<FoundationRosterBootstrap> {
  const catalog = await loadCatalog(tx)
  const resolution = await resolveRoster(tx, context, options.roster, catalog)
  const started = await startChangeset(tx, {
    actorId: context.actorId,
    kind: 'foundation_roster',
    idempotencyKey: `foundation-roster:${options.runId}`,
    request: options.roster,
    note: 'Created the canonical Foundation roster before reading.',
    metadata: {
      runId: options.runId,
      sourceRevisionId: options.sourceRevisionId,
    },
  })
  const txContext: ServiceContext = { ...context, db: tx }
  const recorder = new ChangeRecorder()
  const evidence: EvidenceInput[] = [
    { sourceRevisionId: options.sourceRevisionId, relation: 'supports' },
  ]
  const qualifiers = {
    basis: 'stated' as const,
    status: 'accepted' as const,
    modality: 'actual' as const,
    polarity: 'positive' as const,
    evidence,
  }
  const resolvedEntities: Record<string, string> = {}
  let created = 0
  let reused = 0
  for (const [index, entity] of options.roster.entities.entries()) {
    const key = rosterKey(entity, index)
    const existingId = resolution.byKey.get(key)
    if (existingId) {
      const types = resolution.types.get(existingId) ?? new Set<string>()
      for (const typeKey of entity.types) {
        if (types.has(typeKey)) continue
        await recordClassificationClaim(tx, txContext, catalog, recorder, {
          changesetId: started.changesetId,
          subjectId: existingId,
          typeKey,
          qualifiers,
          defaultSourceRevisionId: options.sourceRevisionId,
        })
        types.add(typeKey)
      }
      const aliases = resolution.aliases.get(existingId) ?? new Set<string>()
      for (const name of rosterNames(entity)) {
        const normalized = normalizeLabel(name)
        if (aliases.has(normalized)) continue
        await addAlias(tx, recorder, {
          entityId: existingId,
          label: name,
          kind: 'alias',
          changesetId: started.changesetId,
        })
        aliases.add(normalized)
      }
      if (entity.description && !resolution.described.has(existingId)) {
        await recordPropertyClaim(tx, txContext, catalog, recorder, {
          changesetId: started.changesetId,
          subjectId: existingId,
          propertyKey: 'core.description',
          value: { kind: 'text', value: entity.description },
          qualifiers,
          defaultSourceRevisionId: options.sourceRevisionId,
        })
        resolution.described.add(existingId)
      }
      resolvedEntities[key] = existingId
      reused += 1
      continue
    }
    const entityId = await createEntity(tx, txContext, catalog, recorder, {
      label: entity.label,
      typeKeys: [...new Set(entity.types)],
      aliases: [...new Set(entity.aliases)],
      ...(entity.description ? { description: entity.description } : {}),
      evidence,
      qualifiers,
      changesetId: started.changesetId,
      defaultSourceRevisionId: options.sourceRevisionId,
    })
    resolvedEntities[key] = entityId
    created += 1
  }
  await registerRosterEntities(tx, options.runId, Object.values(resolvedEntities))
  await finishChangeset(tx, started, recorder, {
    resolvedEntities,
    created,
    reused,
  })
  return {
    changesetId: started.changesetId,
    resolvedEntities,
    created,
    reused,
  }
}
