import type { EvidenceSummary, ObjectRef } from '@datum/contracts'
import type { Database } from '@datum/database'
import type { Kysely } from 'kysely'
import { sql } from 'kysely'
import type { ResolvedScope } from './scope'
import { idList } from './sql-fragments'
import { queryScopeCtes } from './visibility'

export async function loadObjectRefs(
  db: Kysely<Database>,
  ids: readonly string[],
  scope: ResolvedScope,
): Promise<Map<string, ObjectRef>> {
  if (ids.length === 0) return new Map()
  const rows = await sql<{
    id: string
    kind: ObjectRef['kind']
    label: string
    type_keys: string[] | null
  }>`
    ${queryScopeCtes(scope)}
    SELECT o.id, o.kind, vol.label,
           CASE
             WHEN o.kind = 'entity' THEN COALESCE((
               SELECT array_agg(d.key ORDER BY d.key)
                 FROM propositions p
                 JOIN visible_assertions va ON va.proposition_id = p.id
                 JOIN definitions d ON d.id = p.definition_id
                WHERE p.kind = 'classification' AND p.subject_id = o.id
                  AND va.polarity = 'positive'
             ), ARRAY[]::text[])
             WHEN o.kind = 'relation' THEN COALESCE((
               SELECT array_agg(d.key ORDER BY d.key)
                 FROM relations r
                 JOIN definitions d ON d.id = r.definition_id
                WHERE r.id = o.id
             ), ARRAY[]::text[])
             ELSE ARRAY[]::text[]
           END AS type_keys
      FROM objects o
      JOIN v_object_label vol ON vol.id = o.id
     WHERE o.id IN (${idList(ids)})
  `.execute(db)
  return new Map(
    rows.rows.map((row) => [
      row.id,
      {
        id: row.id,
        kind: row.kind,
        label: row.label,
        typeKeys: row.type_keys ?? [],
      } satisfies ObjectRef,
    ]),
  )
}

export function flattenProvenance(value: unknown): string[] {
  const output = new Set<string>()
  const visit = (item: unknown) => {
    if (typeof item === 'string' && /^[0-9a-f-]{36}$/i.test(item)) output.add(item)
    else if (Array.isArray(item)) for (const child of item) visit(child)
  }
  visit(value)
  return [...output]
}

export async function evidenceForAssertions(
  db: Kysely<Database>,
  scope: ResolvedScope,
  assertionIds: readonly string[],
): Promise<{ items: EvidenceSummary[]; truncated: boolean }> {
  if (!assertionIds.length) return { items: [], truncated: false }
  const rows = await sql<{
    id: string
    assertion_id: string
    assertion_revision_id: string
    source_id: string
    source_revision_id: string
    source_title: string
    subject_id: string | null
    relation_id: string | null
    proposition_kind: string
    definition_key: string
    excerpt: string
    start_offset: number | null
    end_offset: number | null
    relation: string
  }>`
    ${queryScopeCtes(scope)}
    SELECT e.id, va.assertion_id, va.revision_id AS assertion_revision_id,
           s.id AS source_id, sr.id AS source_revision_id, s.title AS source_title,
           p.subject_id, p.relation_id, p.kind AS proposition_kind, d.key AS definition_key,
           e.excerpt, e.start_offset, e.end_offset, e.relation
      FROM evidence e
      JOIN visible_assertions va ON va.revision_id = e.assertion_revision_id
      JOIN propositions p ON p.id = va.proposition_id
      JOIN definitions d ON d.id = p.definition_id
      JOIN source_revisions sr ON sr.id = e.source_revision_id
      JOIN sources s ON s.id = sr.source_id
     WHERE va.assertion_id IN (${idList(assertionIds)})
     ORDER BY va.created_at DESC, e.created_at DESC, e.id
     LIMIT 301
  `.execute(db)
  const truncated = rows.rows.length > 300
  return {
    truncated,
    items: rows.rows.slice(0, 300).map((row) => ({
      id: row.id,
      assertionId: row.assertion_id,
      assertionRevisionId: row.assertion_revision_id,
      sourceId: row.source_id,
      sourceRevisionId: row.source_revision_id,
      sourceTitle: row.source_title,
      subjectId: row.subject_id,
      propositionKind: row.proposition_kind,
      definitionKey: row.definition_key,
      excerpt: row.excerpt,
      start: row.start_offset,
      end: row.end_offset,
      relation: row.relation,
    })),
  }
}
