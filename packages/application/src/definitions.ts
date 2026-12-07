import {
  type DefinitionKind,
  type DefinitionStatus,
  definitionKeySchema,
  type JsonValue,
  propertyBodySchema,
  relationTypeBodySchema,
} from '@datum/contracts'
import type { CatalogSnapshot } from '@datum/database'
import { type DefinitionIssue, validateDefinitionCandidate } from '@datum/kernel'
import { sql } from 'kysely'
import type { ChangeRecorder, Executor } from './changeset'
import type { ServiceContext } from './context'
import { newId } from './ids'

export interface CreateDefinitionInput {
  definitionKind: DefinitionKind
  key: string
  label: string
  description: string
  aliases?: string[]
  body: unknown
  status?: DefinitionStatus
  note?: string
  changesetId: string
}

export async function createDefinition(
  db: Executor,
  context: ServiceContext,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  input: CreateDefinitionInput,
): Promise<{ definitionId: string; revisionId: string }> {
  definitionKeySchema.parse(input.key)
  const issues = validateDefinitionCandidate(
    {
      key: input.key,
      kind: input.definitionKind,
      label: input.label,
      body: input.body,
      status: input.status ?? 'active',
    },
    catalog.kernel,
  ).filter((issue) => issue.severity === 'error')
  if (issues.length) throw definitionError(issues)

  const definitionId = newId()
  const revisionId = newId()
  await db.insertInto('objects').values({ id: definitionId, kind: 'definition' }).execute()
  await db
    .insertInto('definitions')
    .values({
      id: definitionId,
      kind: input.definitionKind,
      key: input.key,
      namespace: input.key.split('.')[0] ?? 'personal',
      current_revision: 1,
      created_changeset_id: input.changesetId,
    })
    .execute()
  await db
    .insertInto('definition_revisions')
    .values({
      id: revisionId,
      definition_id: definitionId,
      revision: 1,
      label: input.label,
      description: input.description,
      aliases: input.aliases ?? [],
      status: input.status ?? 'active',
      body: JSON.stringify(input.body),
      compatible: true,
      author_id: context.ownerEntityId,
      note: input.note ?? 'Initial definition',
      changeset_id: input.changesetId,
    })
    .execute()
  recorder.record({
    kind: 'definition',
    objectId: definitionId,
    label: input.label,
    payload: { key: input.key, definitionKind: input.definitionKind },
  })
  recorder.affect({ id: definitionId, kind: 'definition', label: input.label })
  return { definitionId, revisionId }
}

export interface ReviseDefinitionInput {
  definitionId: string
  expectedRevision: number
  label: string
  description: string
  aliases?: string[]
  body: unknown
  status: DefinitionStatus
  note: string
  changesetId: string
}

export async function reviseDefinition(
  db: Executor,
  context: ServiceContext,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  input: ReviseDefinitionInput,
): Promise<{ definitionId: string; revisionId: string; revision: number }> {
  const definition = await db
    .selectFrom('definitions')
    .select(['id', 'kind', 'key', 'current_revision'])
    .where('id', '=', input.definitionId)
    .executeTakeFirst()
  if (!definition) {
    const error = new Error('Definition not found')
    Object.assign(error, { code: 'DEFINITION_NOT_FOUND' })
    throw error
  }
  if (definition.current_revision !== input.expectedRevision) {
    const error = new Error(
      `Definition changed since you opened it (expected revision ${input.expectedRevision}, current ${definition.current_revision})`,
    )
    Object.assign(error, { code: 'REVISION_CONFLICT' })
    throw error
  }
  const catalogWithoutTarget = new Map(catalog.kernel)
  catalogWithoutTarget.delete(definition.key)
  const issues = validateDefinitionCandidate(
    {
      key: definition.key,
      kind: definition.kind,
      label: input.label,
      body: input.body,
      status: input.status,
    },
    catalogWithoutTarget,
  ).filter((issue) => issue.severity === 'error')
  if (issues.length) throw definitionError(issues)
  const incompatibilities = await definitionCompatibilityIssues(
    db,
    definition.id,
    definition.kind,
    input.body,
  )
  if (incompatibilities.length) {
    const error = new Error(incompatibilities.join('; '))
    Object.assign(error, { code: 'DEFINITION_INCOMPATIBLE', details: incompatibilities })
    throw error
  }

  const revision = definition.current_revision + 1
  const revisionId = newId()
  await db
    .insertInto('definition_revisions')
    .values({
      id: revisionId,
      definition_id: definition.id,
      revision,
      label: input.label,
      description: input.description,
      aliases: input.aliases ?? [],
      status: input.status,
      body: JSON.stringify(input.body),
      compatible: true,
      author_id: context.ownerEntityId,
      note: input.note,
      changeset_id: input.changesetId,
    })
    .execute()
  await db
    .updateTable('definitions')
    .set({ current_revision: revision })
    .where('id', '=', definition.id)
    .execute()
  recorder.record({
    kind: 'definition-revision',
    objectId: definition.id,
    label: input.label,
    payload: { revision, note: input.note },
  })
  recorder.affect({ id: definition.id, kind: 'definition', label: input.label })
  return { definitionId: definition.id, revisionId, revision }
}

function definitionError(issues: DefinitionIssue[]): Error {
  const error = new Error(issues.map((issue) => issue.message).join('; '))
  Object.assign(error, { code: 'DEFINITION_INVALID', details: issues })
  return error
}

/**
 * A revised body may not silently invalidate information already recorded
 * against the definition. The check is structural: removed roles, narrowed
 * value kinds, changed units and narrowed allowed values block the revision.
 * Such a change needs a new definition and an explicit migration.
 */
async function definitionCompatibilityIssues(
  db: Executor,
  definitionId: string,
  kind: DefinitionKind,
  body: unknown,
): Promise<string[]> {
  if (kind === 'property') {
    const parsed = propertyBodySchema.parse(body)
    const rows = await sql<{
      kind: string
      text_value: string | null
      numeric_value: string | null
      unit: string | null
    }>`
      SELECT v.kind, v.text_value, v.numeric_value::text AS numeric_value, v.unit
        FROM propositions p
        JOIN values v ON v.id = p.value_id
       WHERE p.kind = 'property' AND p.definition_id = ${definitionId}
    `.execute(db)
    const issues: string[] = []
    const incompatible = new Set(
      rows.rows
        .map((row) => row.kind)
        .filter((valueKind) => !parsed.valueKinds.includes(valueKind as never)),
    )
    if (incompatible.size) {
      issues.push(
        `Existing values of kind ${[...incompatible].join(', ')} are not accepted by the revised property`,
      )
    }
    if (parsed.allowedValues?.length) {
      const disallowed = rows.rows.filter(
        (row) =>
          (row.kind === 'text' &&
            row.text_value !== null &&
            !parsed.allowedValues?.includes(row.text_value)) ||
          (row.kind === 'integer' &&
            row.numeric_value !== null &&
            !parsed.allowedValues?.includes(row.numeric_value)),
      )
      if (disallowed.length) {
        issues.push(
          `${disallowed.length} existing value(s) fall outside the revised allowed values`,
        )
      }
    }
    if (parsed.unit) {
      const wrongUnit = rows.rows.filter(
        (row) => row.kind === 'quantity' && row.unit !== null && row.unit !== parsed.unit,
      )
      if (wrongUnit.length) {
        issues.push(`${wrongUnit.length} existing quantity value(s) use a different unit`)
      }
    }
    return issues
  }
  if (kind === 'relation_type') {
    const parsed = relationTypeBodySchema.parse(body)
    const rows = await sql<{ revision_id: string; role_key: string; ordinal: number }>`
      SELECT rr.id AS revision_id, rp.role_key, rp.ordinal
        FROM relations r
        JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
        JOIN relation_participants rp ON rp.relation_revision_id = rr.id
       WHERE r.definition_id = ${definitionId}
    `.execute(db)
    const issues: string[] = []
    const removed = new Set(
      rows.rows
        .map((row) => row.role_key)
        .filter((roleKey) => !Object.hasOwn(parsed.roles, roleKey)),
    )
    if (removed.size) {
      issues.push(`Existing relations use removed role(s): ${[...removed].join(', ')}`)
    }
    const byRevision = new Map<string, Map<string, number>>()
    for (const row of rows.rows) {
      const bucket = byRevision.get(row.revision_id) ?? new Map<string, number>()
      bucket.set(row.role_key, (bucket.get(row.role_key) ?? 0) + 1)
      byRevision.set(row.revision_id, bucket)
    }
    for (const [, roles] of byRevision) {
      for (const [roleKey, count] of roles) {
        const role = parsed.roles[roleKey]
        if (!role) continue
        if ((role.cardinality === 'one' || role.cardinality === 'optional') && count > 1) {
          issues.push(
            `Existing relations have ${count} participants in the single-valued ${roleKey} role`,
          )
        }
      }
    }
    return issues
  }
  return []
}

export interface DefinitionListItem {
  id: string
  key: string
  kind: DefinitionKind
  label: string
  description: string
  status: DefinitionStatus
  revision: number
  aliases: string[]
  parents: string[]
  /** Relation role definitions, so a client can offer role inputs without a second request. */
  roles?: Array<{
    key: string
    label: string
    accepts: string[]
    cardinality: string
  }>
  usedBy: number
  updatedAt: Date
}

export async function listDefinitions(db: Executor): Promise<DefinitionListItem[]> {
  const rows = await sql<{
    id: string
    key: string
    kind: DefinitionKind
    label: string
    description: string
    status: DefinitionStatus
    revision: number
    aliases: string[]
    body: JsonValue | string
    updated_at: Date
    used_by: string
  }>`
    SELECT d.id, d.key, d.kind, dr.label, dr.description, dr.status,
           dr.revision, dr.aliases, dr.body, dr.created_at AS updated_at,
           (SELECT count(*)::text FROM propositions p WHERE p.definition_id = d.id) AS used_by
      FROM definitions d
      JOIN definition_revisions dr
        ON dr.definition_id = d.id AND dr.revision = d.current_revision
     ORDER BY d.kind, dr.label
  `.execute(db)
  return rows.rows.map((row) => {
    const body = typeof row.body === 'string' ? JSON.parse(row.body) : row.body
    const parents =
      body && typeof body === 'object' && 'parents' in body && Array.isArray(body.parents)
        ? (body.parents as string[])
        : []
    const roleBody =
      body &&
      typeof body === 'object' &&
      'roles' in body &&
      body.roles &&
      typeof body.roles === 'object'
        ? (body.roles as Record<
            string,
            { label?: string; accepts?: string[]; cardinality?: string }
          >)
        : undefined
    const roles = roleBody
      ? Object.entries(roleBody).map(([key, role]) => ({
          key,
          label: role.label ?? key,
          accepts: role.accepts ?? [],
          cardinality: role.cardinality ?? 'one',
        }))
      : undefined
    return {
      id: row.id,
      key: row.key,
      kind: row.kind,
      label: row.label,
      description: row.description,
      status: row.status,
      revision: row.revision,
      aliases: row.aliases,
      parents,
      ...(roles ? { roles } : {}),
      usedBy: Number(row.used_by),
      updatedAt: row.updated_at,
    }
  })
}

export async function definitionRevisions(
  db: Executor,
  definitionId: string,
): Promise<
  Array<{
    id: string
    revision: number
    label: string
    description: string
    status: DefinitionStatus
    note: string | null
    changedAt: Date
  }>
> {
  const rows = await db
    .selectFrom('definition_revisions')
    .select(['id', 'revision', 'label', 'description', 'status', 'note', 'created_at'])
    .where('definition_id', '=', definitionId)
    .orderBy('revision', 'desc')
    .execute()
  return rows.map((row) => ({
    id: row.id,
    revision: row.revision,
    label: row.label,
    description: row.description,
    status: row.status,
    note: row.note,
    changedAt: row.created_at as unknown as Date,
  }))
}
