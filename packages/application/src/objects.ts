import type { ObjectSummary } from '@datum/contracts'
import { sql } from 'kysely'
import type { Executor } from './changeset.js'
import { objectLabels } from './labels.js'

export async function loadObjectSummaries(
  db: Executor,
  ids: readonly string[],
): Promise<Map<string, ObjectSummary>> {
  const unique = [...new Set(ids)]
  if (unique.length === 0) return new Map()
  const objects = await db
    .selectFrom('objects')
    .select(['id', 'kind', 'created_at'])
    .where('id', 'in', unique)
    .execute()
  const labels = await objectLabels(db, unique)
  const entityIds = objects.filter((object) => object.kind === 'entity').map((object) => object.id)
  const definitionIds = objects
    .filter((object) => object.kind === 'definition')
    .map((object) => object.id)
  const relationIds = objects
    .filter((object) => object.kind === 'relation')
    .map((object) => object.id)
  const sourceIds = objects.filter((object) => object.kind === 'source').map((object) => object.id)

  const typeMap = new Map<string, { keys: string[]; labels: string[] }>()
  if (entityIds.length) {
    const rows = await sql<{ subject_id: string; key: string; label: string }>`
      SELECT DISTINCT p.subject_id, d.key, dr.label
        FROM propositions p
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
        JOIN definitions d ON d.id = p.definition_id
        JOIN definition_revisions dr ON dr.definition_id = d.id AND dr.revision = d.current_revision
       WHERE p.kind = 'classification'
         AND p.subject_id IN (${sql.join(
           entityIds.map((id) => sql`${id}::uuid`),
           sql`, `,
         )})
         AND ar.status = 'accepted'
         AND ar.polarity = 'positive'
       ORDER BY dr.label
    `.execute(db)
    for (const row of rows.rows) {
      const bucket = typeMap.get(row.subject_id) ?? { keys: [], labels: [] }
      if (!bucket.keys.includes(row.key)) {
        bucket.keys.push(row.key)
        bucket.labels.push(row.label)
      }
      typeMap.set(row.subject_id, bucket)
    }
  }

  const definitionKindMap = new Map<string, { kind: string; key: string }>()
  if (definitionIds.length) {
    const rows = await db
      .selectFrom('definitions')
      .select(['id', 'kind', 'key'])
      .where('id', 'in', definitionIds)
      .execute()
    for (const row of rows) definitionKindMap.set(row.id, { kind: row.kind, key: row.key })
  }

  const relationTypeMap = new Map<string, string>()
  if (relationIds.length) {
    const rows = await sql<{ id: string; key: string }>`
      SELECT r.id, d.key FROM relations r
        JOIN definitions d ON d.id = r.definition_id
       WHERE r.id IN (${sql.join(
         relationIds.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
    `.execute(db)
    for (const row of rows.rows) relationTypeMap.set(row.id, row.key)
  }

  const sourceKindMap = new Map<string, string>()
  if (sourceIds.length) {
    const rows = await db
      .selectFrom('sources')
      .select(['id', 'kind'])
      .where('id', 'in', sourceIds)
      .execute()
    for (const row of rows) sourceKindMap.set(row.id, row.kind)
  }

  const result = new Map<string, ObjectSummary>()
  for (const object of objects) {
    const label = labels.get(object.id) ?? 'Object'
    const types = typeMap.get(object.id)
    let subtitle: string | undefined
    if (object.kind === 'entity') {
      subtitle = types?.labels.join(' · ')
    } else if (object.kind === 'definition') {
      const definition = definitionKindMap.get(object.id)
      subtitle = definition
        ? definition.kind === 'entity_type'
          ? 'Entity type'
          : definition.kind === 'relation_type'
            ? 'Relation type'
            : 'Property'
        : undefined
    } else if (object.kind === 'relation') {
      subtitle = relationTypeMap.get(object.id)
        ? `Relation · ${relationTypeMap.get(object.id)}`
        : 'Relation'
    } else if (object.kind === 'source') {
      subtitle = sourceKindMap.get(object.id)
        ? `Source · ${sourceKindMap.get(object.id)}`
        : 'Source'
    } else if (object.kind === 'assertion') {
      subtitle = 'Claim'
    } else if (object.kind === 'proposition') {
      subtitle = 'Proposition'
    }
    result.set(object.id, {
      id: object.id,
      kind: object.kind,
      label,
      ...(subtitle ? { subtitle } : {}),
      typeKeys:
        types?.keys ??
        (object.kind === 'definition' ? [definitionKindMap.get(object.id)?.key ?? ''] : []),
      typeLabels: types?.labels ?? [],
      createdAt:
        object.created_at instanceof Date
          ? object.created_at.toISOString()
          : new Date(object.created_at as unknown as string).toISOString(),
    })
  }
  return result
}
