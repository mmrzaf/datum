import { unlink } from 'node:fs/promises'
import path from 'node:path'
import type { DeletionPreview, ObjectSummary } from '@datum/contracts'
import type { CatalogSnapshot } from '@datum/database'
import { sql } from 'kysely'
import type { ChangeRecorder, Executor } from './changeset'
import type { ServiceContext } from './context'
import { newId } from './ids'
import { objectLabels } from './labels'
import { reviseRelationParticipants } from './relations'

interface DependencyPlan {
  root: { id: string; kind: string; label: string }
  assertions: Set<string>
  propositions: Set<string>
  values: Set<string>
  relations: Set<string>
  detachedRelations: Set<string>
  sources: Set<string>
  definitions: Set<string>
  entities: Set<string>
  dependents: Array<{ id: string; kind: string; label: string; relation: string; count?: number }>
  warnings: string[]
  blocked: boolean
}

async function collectPlan(
  db: Executor,
  objectId: string,
  mode: 'cascade' | 'detach',
): Promise<DependencyPlan> {
  const object = await db
    .selectFrom('objects')
    .select(['id', 'kind'])
    .where('id', '=', objectId)
    .executeTakeFirst()
  if (!object) {
    const error = new Error('Object not found')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  const labels = await objectLabels(db, [objectId])
  const plan: DependencyPlan = {
    root: { id: objectId, kind: object.kind, label: labels.get(objectId) ?? 'Object' },
    assertions: new Set(),
    propositions: new Set(),
    values: new Set(),
    relations: new Set(),
    detachedRelations: new Set(),
    sources: new Set(),
    definitions: new Set(),
    entities: new Set(),
    dependents: [],
    warnings: [],
    blocked: false,
  }

  if (object.kind === 'entity' || object.kind === 'relation') {
    const relations = await sql<{ id: string }>`
      SELECT DISTINCT r.id
        FROM relations r
        JOIN relation_participants rp ON rp.relation_revision_id IN (
          SELECT id FROM relation_revisions WHERE relation_id = r.id
        )
       WHERE rp.object_id = ${objectId}
          OR r.id = ${objectId}
    `.execute(db)
    for (const row of relations.rows) {
      if (object.kind === 'entity' && mode === 'detach' && row.id !== objectId) {
        plan.detachedRelations.add(row.id)
      } else {
        plan.relations.add(row.id)
      }
    }
    if (object.kind === 'relation') plan.relations.add(objectId)
  }

  if (object.kind === 'source') {
    plan.sources.add(objectId)
  }
  if (object.kind === 'definition') {
    plan.definitions.add(objectId)
    const definition = await db
      .selectFrom('definitions')
      .select('key')
      .where('id', '=', objectId)
      .executeTakeFirst()
    if (definition?.key.startsWith('core.')) {
      plan.blocked = true
      plan.warnings.push('Core vocabulary definitions cannot be deleted; deprecate them instead.')
    }
    const used = await db
      .selectFrom('propositions')
      .select(({ fn }) => fn.countAll<string>().as('count'))
      .where('definition_id', '=', objectId)
      .executeTakeFirst()
    const relations = await db
      .selectFrom('relations')
      .select(({ fn }) => fn.countAll<string>().as('count'))
      .where('definition_id', '=', objectId)
      .executeTakeFirst()
    const referencedByDefinitions = definition
      ? await sql<{ count: string }>`
          SELECT count(*)::text AS count
            FROM definition_revisions dr
           WHERE dr.definition_id <> ${objectId}
             AND (
               dr.body->'parents' @> ${JSON.stringify([definition.key])}::jsonb
               OR dr.body->'appliesTo' @> ${JSON.stringify([definition.key])}::jsonb
               OR EXISTS (
                 SELECT 1 FROM jsonb_each(COALESCE(dr.body->'roles', '{}'::jsonb)) AS role
                  WHERE role.value->'accepts' @> ${JSON.stringify([definition.key])}::jsonb
               )
             )
        `.execute(db)
      : { rows: [{ count: '0' }] }
    const total =
      Number(used?.count ?? '0') +
      Number(relations?.count ?? '0') +
      Number(referencedByDefinitions.rows[0]?.count ?? '0')
    if (total > 0) {
      plan.blocked = true
      plan.warnings.push(
        `${total} records or definitions still reference this definition. Deprecate it instead of deleting it.`,
      )
    }
  }

  if (object.kind === 'assertion') plan.assertions.add(objectId)

  // Propositions directly about the object or about relations being removed.
  const subjectProps = await sql<{ id: string; value_id: string | null; kind: string }>`
    SELECT p.id, p.value_id, p.kind
      FROM propositions p
     WHERE p.subject_id = ${objectId}
        ${
          plan.relations.size
            ? sql`OR p.relation_id IN (${sql.join(
                [...plan.relations].map((id) => sql`${id}::uuid`),
                sql`, `,
              )})`
            : sql``
        }
  `.execute(db)
  for (const row of subjectProps.rows) plan.propositions.add(row.id)

  // Values that reference the object (literal references to it).
  if (object.kind !== 'source' && object.kind !== 'definition') {
    const refValues = await db
      .selectFrom('values')
      .select('id')
      .where('reference_id', '=', objectId)
      .execute()
    for (const row of refValues) plan.values.add(row.id)
    if (refValues.length) {
      const refProps = await sql<{ id: string }>`
        SELECT id FROM propositions
         WHERE value_id IN (${sql.join(
           refValues.map((row) => sql`${row.id}::uuid`),
           sql`, `,
         )})
      `.execute(db)
      for (const row of refProps.rows) plan.propositions.add(row.id)
    }
  }

  // Assertions whose current proposition is being removed.
  if (plan.propositions.size) {
    const rows = await sql<{ assertion_id: string }>`
      SELECT a.id AS assertion_id
        FROM assertions a
       WHERE a.current_proposition_id IN (${sql.join(
         [...plan.propositions].map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
    `.execute(db)
    for (const row of rows.rows) plan.assertions.add(row.assertion_id)
  }

  if (object.kind === 'source') {
    const sources = await db
      .selectFrom('source_revisions')
      .select('id')
      .where('source_id', '=', objectId)
      .execute()
    if (sources.length) {
      if (mode === 'cascade') {
        const dependents = await sql<{ assertion_id: string; count: string }>`
          SELECT e.assertion_revision_id, count(*)::text AS count
            FROM evidence e
            JOIN source_revisions sr ON sr.id = e.source_revision_id
            JOIN assertion_revisions ar ON ar.id = e.assertion_revision_id
           WHERE sr.source_id = ${objectId}
           GROUP BY e.assertion_revision_id
        `.execute(db)
        for (const row of dependents.rows) {
          const assertion = await db
            .selectFrom('evidence')
            .innerJoin(
              'assertion_revisions',
              'assertion_revisions.id',
              'evidence.assertion_revision_id',
            )
            .select('assertion_revisions.assertion_id')
            .where('evidence.assertion_revision_id', '=', row.assertion_id)
            .executeTakeFirst()
          if (assertion) plan.assertions.add(assertion.assertion_id)
        }
        plan.dependents.push({
          id: objectId,
          kind: 'assertions',
          label: `${plan.assertions.size} claims supported by this source`,
          relation: 'evidence',
          count: plan.assertions.size,
        })
      } else {
        plan.warnings.push(
          'Claims will remain but their evidence from this source will be removed.',
        )
      }
    }
  }

  // Assertions being deleted: collect their propositions and values.
  if (plan.assertions.size) {
    const rows = await sql<{ proposition_id: string; value_id: string | null }>`
      SELECT DISTINCT ar.proposition_id, p.value_id
        FROM assertion_revisions ar
        JOIN propositions p ON p.id = ar.proposition_id
       WHERE ar.assertion_id IN (${sql.join(
         [...plan.assertions].map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
    `.execute(db)
    for (const row of rows.rows) {
      plan.propositions.add(row.proposition_id)
      if (row.value_id) plan.values.add(row.value_id)
    }
  }

  if (object.kind === 'entity') plan.entities.add(objectId)
  return plan
}

export async function deletionPreview(
  context: ServiceContext,
  objectId: string,
): Promise<DeletionPreview> {
  const plan = await collectPlan(context.db, objectId, 'cascade')
  const counts = {
    assertions: plan.assertions.size,
    propositions: plan.propositions.size,
    relations: plan.relations.size + plan.detachedRelations.size,
    sources: plan.sources.size,
  }
  const object: ObjectSummary = {
    id: plan.root.id,
    kind: plan.root.kind as ObjectSummary['kind'],
    label: plan.root.label,
    typeKeys: [],
    typeLabels: [],
    createdAt: new Date().toISOString(),
  }
  return {
    object,
    dependents: plan.dependents,
    counts,
    canDelete: !plan.blocked,
    warnings: plan.warnings,
  }
}

export interface DeletionCleanup {
  artifactStorageKeys: string[]
}

export async function deleteObject(
  context: ServiceContext,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  options: {
    changesetId: string
    objectId: string
    mode: 'cascade' | 'detach'
    confirmDependents: boolean
    reason?: string
  },
): Promise<DeletionCleanup> {
  if (options.objectId === context.ownerEntityId) {
    const error = new Error('The owner identity cannot be deleted')
    Object.assign(error, { code: 'FORBIDDEN' })
    throw error
  }
  const plan = await collectPlan(context.db, options.objectId, options.mode)
  if (plan.blocked) {
    const error = new Error(plan.warnings.join('; '))
    Object.assign(error, { code: 'DEFINITION_IN_USE', details: plan.warnings })
    throw error
  }
  if (
    !options.confirmDependents &&
    plan.assertions.size + plan.relations.size + plan.detachedRelations.size > 0
  ) {
    const error = new Error('This object has dependents; preview and confirm deletion')
    Object.assign(error, { code: 'CONFLICT', details: { counts: plan.assertions.size } })
    throw error
  }

  if (plan.detachedRelations.size) {
    for (const relationId of plan.detachedRelations) {
      await reviseRelationParticipants(context.db, context, catalog, recorder, {
        relationId,
        changesetId: options.changesetId,
        move: { fromObjectId: options.objectId, toObjectId: null },
        note: 'Participant removed by detach deletion',
      })
    }
    await context.db
      .deleteFrom('relation_participants')
      .where('object_id', '=', options.objectId)
      .execute()
    recorder.warn(
      'DETACHED_RELATION_PARTICIPANTS',
      'The object was removed from preserved relations; older relation revisions no longer list it because permanent deletion removes its references.',
    )
  }

  const artifactStorageKeys = plan.sources.size
    ? (
        await sql<{ storage_key: string }>`
          SELECT storage_key FROM artifacts
           WHERE source_revision_id IN (
             SELECT id FROM source_revisions
              WHERE source_id = ANY(${sql`${[...plan.sources]}::uuid[]`})
           )
        `.execute(context.db)
      ).rows.map((row) => row.storage_key)
    : []

  const sourceRevisionIds = plan.sources.size
    ? (
        await sql<{ id: string }>`
          SELECT id FROM source_revisions
           WHERE source_id = ANY(${sql`${[...plan.sources]}::uuid[]`})
        `.execute(context.db)
      ).rows.map((row) => row.id)
    : []
  const runIds = plan.sources.size
    ? (
        await sql<{ id: string }>`
          SELECT id FROM ingestion_runs
           WHERE source_id = ANY(${sql`${[...plan.sources]}::uuid[]`})
        `.execute(context.db)
      ).rows.map((row) => row.id)
    : []
  const attemptIds = sourceRevisionIds.length
    ? (
        await sql<{ id: string }>`
          SELECT id FROM interpretation_attempts
           WHERE source_revision_id = ANY(${sql`${sourceRevisionIds}::uuid[]`})
        `.execute(context.db)
      ).rows.map((row) => row.id)
    : []

  // Remove evidence from the deleted source before assertions are deleted.
  if (plan.sources.size) {
    await sql`
      DELETE FROM evidence
       WHERE source_revision_id IN (
         SELECT id FROM source_revisions WHERE source_id = ANY(${sql`${[...plan.sources]}::uuid[]`})
       )
    `.execute(context.db)
    await sql`
      DELETE FROM proposals
       WHERE source_revision_id IN (
         SELECT id FROM source_revisions WHERE source_id = ANY(${sql`${[...plan.sources]}::uuid[]`})
       )
    `.execute(context.db)
    await sql`
      DELETE FROM interpretation_attempts
       WHERE source_revision_id IN (
         SELECT id FROM source_revisions WHERE source_id = ANY(${sql`${[...plan.sources]}::uuid[]`})
       )
    `.execute(context.db)
    if (runIds.length) {
      await sql`
        DELETE FROM jobs
         WHERE payload ? 'runId'
           AND (payload->>'runId') = ANY(${sql`${runIds}::text[]`})
      `.execute(context.db)
    }
    if (attemptIds.length) {
      await sql`
        DELETE FROM jobs
         WHERE payload ? 'attemptId'
           AND (payload->>'attemptId') = ANY(${sql`${attemptIds}::text[]`})
      `.execute(context.db)
    }
  }

  // Remove derived vectors for objects that no longer exist. Search documents
  // cascade with their source/entity; embeddings have no foreign key because
  // they are rebuildable derived data.
  if (plan.entities.size) {
    await sql`
      DELETE FROM embeddings
       WHERE owner_kind = 'entity'
         AND owner_id = ANY(${sql`${[...plan.entities]}::uuid[]`})
    `.execute(context.db)
  }
  if (sourceRevisionIds.length) {
    await sql`
      DELETE FROM embeddings
       WHERE owner_kind = 'source_revision'
         AND owner_id = ANY(${sql`${sourceRevisionIds}::uuid[]`})
    `.execute(context.db)
  }
  if (plan.definitions.size) {
    const definitionRevisionIds = (
      await sql<{ id: string }>`
        SELECT id FROM definition_revisions
         WHERE definition_id = ANY(${sql`${[...plan.definitions]}::uuid[]`})
      `.execute(context.db)
    ).rows.map((row) => row.id)
    await sql`
      DELETE FROM embeddings
       WHERE owner_kind = 'definition'
         AND owner_id = ANY(${sql`${[...plan.definitions]}::uuid[]`})
    `.execute(context.db)
    if (definitionRevisionIds.length) {
      await sql`
        DELETE FROM embeddings
         WHERE owner_kind = 'definition_revision'
           AND owner_id = ANY(${sql`${definitionRevisionIds}::uuid[]`})
      `.execute(context.db)
    }
  }

  if (plan.assertions.size) {
    const ids = [...plan.assertions]
    await sql`
      DELETE FROM evidence
       WHERE assertion_revision_id IN (
         SELECT id FROM assertion_revisions WHERE assertion_id = ANY(${sql`${ids}::uuid[]`})
       )
    `.execute(context.db)
    await sql`
      DELETE FROM assertion_contexts
       WHERE assertion_revision_id IN (
         SELECT id FROM assertion_revisions WHERE assertion_id = ANY(${sql`${ids}::uuid[]`})
       )
    `.execute(context.db)
    await context.db.deleteFrom('assertions').where('id', 'in', ids).execute()
  }

  if (plan.propositions.size) {
    const ids = [...plan.propositions]
    const stillUsed = await context.db
      .selectFrom('assertion_revisions')
      .select('proposition_id')
      .distinct()
      .where('proposition_id', 'in', ids)
      .execute()
    const used = new Set(stillUsed.map((row) => row.proposition_id))
    const removable = ids.filter((id) => !used.has(id))
    if (removable.length) {
      await sql`
        DELETE FROM propositions
         WHERE id = ANY(${sql`${removable}::uuid[]`})
           AND NOT EXISTS (SELECT 1 FROM assertion_revisions ar WHERE ar.proposition_id = propositions.id)
      `.execute(context.db)
    }
  }

  if (plan.values.size) {
    const ids = [...plan.values]
    await sql`
      DELETE FROM values
       WHERE id = ANY(${sql`${ids}::uuid[]`})
         AND NOT EXISTS (SELECT 1 FROM propositions p WHERE p.value_id = values.id)
         AND NOT EXISTS (SELECT 1 FROM relation_participants rp WHERE rp.value_id = values.id)
    `.execute(context.db)
  }

  if (plan.relations.size) {
    const ids = [...plan.relations]
    await sql`
      DELETE FROM propositions
       WHERE relation_id = ANY(${sql`${ids}::uuid[]`})
         AND NOT EXISTS (SELECT 1 FROM assertion_revisions ar WHERE ar.proposition_id = propositions.id)
    `.execute(context.db)
    await context.db.deleteFrom('relations').where('id', 'in', ids).execute()
    await context.db
      .deleteFrom('objects')
      .where('id', 'in', ids)
      .where('kind', '=', 'relation')
      .execute()
  }

  if (plan.sources.size) {
    await context.db
      .deleteFrom('sources')
      .where('id', 'in', [...plan.sources])
      .execute()
    await context.db
      .deleteFrom('objects')
      .where('id', 'in', [...plan.sources])
      .where('kind', '=', 'source')
      .execute()
    await sql`
      DELETE FROM capture_threads t
       WHERE NOT EXISTS (SELECT 1 FROM sources s WHERE s.thread_id = t.id)
    `.execute(context.db)
    // What Datum understood from this note alone goes with it, a rejected line included.
    await sql`
      DELETE FROM portrait_lines l
       WHERE NOT EXISTS (SELECT 1 FROM portrait_evidence e WHERE e.line_id = l.id)
    `.execute(context.db)
  }

  if (plan.definitions.size && !plan.blocked) {
    await context.db
      .deleteFrom('definitions')
      .where('id', 'in', [...plan.definitions])
      .execute()
    await context.db
      .deleteFrom('objects')
      .where('id', 'in', [...plan.definitions])
      .where('kind', '=', 'definition')
      .execute()
  }

  if (plan.entities.size) {
    const ids = [...plan.entities]
    await sql`
      DELETE FROM values
       WHERE reference_id = ANY(${sql`${ids}::uuid[]`})
         AND NOT EXISTS (SELECT 1 FROM propositions p WHERE p.value_id = values.id)
         AND NOT EXISTS (SELECT 1 FROM relation_participants rp WHERE rp.value_id = values.id)
    `.execute(context.db)
    await context.db.deleteFrom('entities').where('id', 'in', ids).execute()
    await context.db
      .deleteFrom('objects')
      .where('id', 'in', ids)
      .where('kind', '=', 'entity')
      .execute()
  }

  const deletedObject = await context.db
    .selectFrom('objects')
    .select('kind')
    .where('id', '=', options.objectId)
    .executeTakeFirst()
  if (deletedObject) {
    if (deletedObject.kind === 'assertion') {
      await context.db.deleteFrom('assertions').where('id', '=', options.objectId).execute()
      await context.db.deleteFrom('objects').where('id', '=', options.objectId).execute()
    } else if (deletedObject.kind === 'proposition') {
      await context.db.deleteFrom('propositions').where('id', '=', options.objectId).execute()
      await context.db.deleteFrom('objects').where('id', '=', options.objectId).execute()
    }
  }

  const allDeleted = new Set<string>([
    options.objectId,
    ...plan.assertions,
    ...plan.propositions,
    ...plan.relations,
    ...plan.sources,
    ...plan.definitions,
    ...plan.entities,
  ])
  await context.db
    .deleteFrom('change_items')
    .where('object_id', 'in', [...allDeleted])
    .execute()
  await context.db
    .insertInto('deletion_events')
    .values({
      id: newId(),
      object_id: options.objectId,
      object_kind: plan.root.kind,
      object_label: null,
      mode: options.mode,
      changeset_id: options.changesetId,
    })
    .execute()
  recorder.record({
    kind: 'deletion',
    objectId: options.objectId,
    payload: {
      counts: {
        assertions: plan.assertions.size,
        propositions: plan.propositions.size,
        relations: plan.relations.size,
        sources: plan.sources.size,
      },
      reason: options.reason ?? null,
      mode: options.mode,
    },
  })
  recorder.warn(
    'DELETION',
    `${plan.root.label} and its controlled dependents were permanently deleted`,
  )
  return { artifactStorageKeys }
}

/**
 * Remove artifact bytes after the deleting transaction commits. Content-addressed files may be
 * shared by several artifact rows, so a file is removed only when no row still references it.
 * Failure leaves an unreferenced file rather than breaking an already-committed deletion.
 */
export async function cleanupDeletedArtifacts(
  context: ServiceContext,
  storageKeys: readonly string[],
): Promise<void> {
  if (!context.artifactRoot || storageKeys.length === 0) return
  const root = path.resolve(context.artifactRoot)
  for (const storageKey of new Set(storageKeys)) {
    const remaining = await context.db
      .selectFrom('artifacts')
      .select('id')
      .where('storage_key', '=', storageKey)
      .executeTakeFirst()
    if (remaining) continue
    const filePath = path.resolve(root, storageKey)
    if (!filePath.startsWith(`${root}${path.sep}`)) continue
    await unlink(filePath).catch(() => undefined)
  }
}
