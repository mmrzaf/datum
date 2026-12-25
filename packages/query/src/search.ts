import { canonicalJson, type SearchHit, type SearchResponse } from '@datum/contracts'
import { type Database, loadCatalog } from '@datum/database'
import { typeDescendants } from '@datum/kernel'
import type { Kysely } from 'kysely'
import { sql } from 'kysely'

export interface SearchOptions {
  query: string
  mode: 'lexical' | 'semantic' | 'hybrid'
  types?: readonly string[]
  kinds?: readonly ('entity' | 'source' | 'definition')[]
  limit?: number
}

export async function refreshSearchDocuments(
  db: Kysely<Database>,
  objectIds?: readonly string[],
): Promise<{ indexed: number }> {
  // Serialize index refreshes in one transaction so concurrent writes to the
  // same entity cannot race the delete/insert pair.
  return db.transaction().execute(async (tx) => refreshSearchDocumentsInTransaction(tx, objectIds))
}

async function refreshSearchDocumentsInTransaction(
  db: Kysely<Database>,
  objectIds?: readonly string[],
): Promise<{ indexed: number }> {
  await sql`SELECT pg_advisory_xact_lock(hashtext('datum.search_refresh'))`.execute(db)
  const ids = objectIds ? [...new Set(objectIds)] : null
  const objects = ids
    ? await db.selectFrom('objects').select(['id', 'kind']).where('id', 'in', ids).execute()
    : await db.selectFrom('objects').select(['id', 'kind']).execute()
  const entityIds = objects.filter((o) => o.kind === 'entity').map((o) => o.id)
  const definitionIds = objects.filter((o) => o.kind === 'definition').map((o) => o.id)
  const sourceIds = objects.filter((o) => o.kind === 'source').map((o) => o.id)

  if (ids) {
    await sql`
      DELETE FROM search_documents
       WHERE object_id = ANY(${sql`${ids.length ? ids : ['00000000-0000-0000-0000-000000000000']}::uuid[]`})
          OR source_revision_id IN (
            SELECT id FROM source_revisions
             WHERE source_id = ANY(${sql`${sourceIds.length ? sourceIds : ['00000000-0000-0000-0000-000000000000']}::uuid[]`})
          )
    `.execute(db)
  } else {
    await db.deleteFrom('search_documents').execute()
  }

  let indexed = 0
  if (entityIds.length) {
    const rows = await sql<{
      id: string
      label: string
      aliases: string[]
      descriptions: string[]
    }>`
      SELECT e.id, vol.label,
             COALESCE((SELECT array_agg(a.label ORDER BY a.is_preferred DESC, a.created_at)
                         FROM identity_aliases a WHERE a.entity_id = e.id), ARRAY[]::text[]) AS aliases,
             COALESCE((SELECT array_agg(v.text_value ORDER BY ar.created_at DESC)
                         FROM propositions p
                         JOIN assertions a ON a.current_proposition_id = p.id
                         JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
                         JOIN definitions d ON d.id = p.definition_id
                         JOIN values v ON v.id = p.value_id
                        WHERE p.kind = 'property' AND p.subject_id = e.id
                          AND d.key = 'core.description'
                          AND ar.status = 'accepted' AND ar.polarity = 'positive'
                          AND v.text_value IS NOT NULL), ARRAY[]::text[]) AS descriptions
        FROM entities e
        JOIN v_object_label vol ON vol.id = e.id
       WHERE e.id IN (${sql.join(
         entityIds.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
         AND NOT EXISTS (
           SELECT 1 FROM identity_mappings m
            WHERE m.from_entity_id = e.id AND m.reverted_at IS NULL
         )
    `.execute(db)
    const values = rows.rows.map((row) => {
      const body = [...new Set([...(row.aliases ?? []), ...(row.descriptions ?? [])])].join('\n')
      return {
        object_id: row.id,
        source_revision_id: null,
        kind: 'entity' as const,
        title: row.label,
        body,
        content_hash: canonicalJson({ title: row.label, body }),
      }
    })
    if (values.length) {
      await db.insertInto('search_documents').values(values).execute()
      indexed += values.length
    }
  }

  if (definitionIds.length) {
    const rows = await sql<{
      id: string
      label: string
      description: string
      aliases: string[]
    }>`
      SELECT d.id, dr.label, dr.description, dr.aliases
        FROM definitions d
        JOIN definition_revisions dr ON dr.definition_id = d.id AND dr.revision = d.current_revision
       WHERE d.id IN (${sql.join(
         definitionIds.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
    `.execute(db)
    const values = rows.rows.map((row) => {
      const body = [...(row.aliases ?? []), row.description].join('\n')
      return {
        object_id: row.id,
        source_revision_id: null,
        kind: 'definition' as const,
        title: row.label,
        body,
        content_hash: canonicalJson({ title: row.label, body }),
      }
    })
    if (values.length) {
      await db.insertInto('search_documents').values(values).execute()
      indexed += values.length
    }
  }

  if (sourceIds.length) {
    const rows = await sql<{
      id: string
      title: string
      source_id: string
      content_text: string | null
    }>`
      SELECT sr.id, s.title, s.id AS source_id, sr.content_text
        FROM source_revisions sr
        JOIN sources s ON s.id = sr.source_id
       WHERE sr.source_id IN (${sql.join(
         sourceIds.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
         AND sr.revision = s.current_revision
    `.execute(db)
    const values = rows.rows.map((row) => {
      const body = row.content_text ?? ''
      return {
        object_id: null,
        source_revision_id: row.id,
        kind: 'source' as const,
        title: row.title,
        body,
        content_hash: canonicalJson({ title: row.title, body }),
      }
    })
    if (values.length) {
      await db.insertInto('search_documents').values(values).execute()
      indexed += values.length
    }
  }

  await db
    .updateTable('index_state')
    .set({ last_indexed_at: sql`now()`, ...(ids ? {} : { dirty: false, last_error: null }) })
    .where('id', '=', 1)
    .execute()
  return { indexed }
}

export async function searchKnowledge(
  db: Kysely<Database>,
  options: SearchOptions,
): Promise<SearchResponse> {
  const started = performance.now()
  const query = options.query.trim()
  const limit = Math.min(options.limit ?? 30, 100)
  const kinds = options.kinds ?? ['entity', 'source', 'definition']
  let typeKeys = options.types?.length ? [...options.types] : null
  if (typeKeys) {
    const catalog = await loadCatalog(db)
    const expanded = new Set<string>()
    for (const key of typeKeys) {
      if (!catalog.byKey.has(key)) continue
      for (const descendant of typeDescendants(key, catalog.kernel)) expanded.add(descendant)
    }
    typeKeys = [...expanded]
  }
  const kindList = sql.join(
    kinds.map((kind) => sql`${kind}`),
    sql`, `,
  )
  const rows = await sql<{
    id: string
    object_id: string | null
    source_revision_id: string | null
    kind: 'entity' | 'source' | 'definition'
    title: string
    rank: number
    similarity: number
    snippet: string
    type_keys: string[] | null
    source_object_id: string | null
  }>`
    WITH q AS (SELECT websearch_to_tsquery('simple', ${query}) AS tsq)
    SELECT sd.id, sd.object_id, sd.source_revision_id, sd.kind, sd.title,
           ts_rank_cd(sd.search_vector, q.tsq) AS rank,
           similarity(sd.title, ${query}) AS similarity,
           CASE WHEN sd.body <> ''
                THEN ts_headline('simple', sd.body, q.tsq,
                     'MaxFragments=2,MaxWords=24,MinWords=8,StartSel=<mark>,StopSel=</mark>')
                ELSE sd.title END AS snippet,
           CASE WHEN sd.kind = 'entity' AND sd.object_id IS NOT NULL THEN (
             SELECT array_agg(d.key ORDER BY d.key)
               FROM propositions p
               JOIN assertions a ON a.current_proposition_id = p.id
               JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
               JOIN definitions d ON d.id = p.definition_id
              WHERE p.kind = 'classification' AND p.subject_id = sd.object_id
                AND ar.status = 'accepted' AND ar.polarity = 'positive'
           ) ELSE NULL END AS type_keys,
           s.id AS source_object_id
      FROM search_documents sd
      CROSS JOIN q
      LEFT JOIN source_revisions sr ON sr.id = sd.source_revision_id
      LEFT JOIN sources s ON s.id = sr.source_id
     WHERE sd.kind IN (${kindList})
       AND (
         sd.search_vector @@ q.tsq
         OR sd.title % ${query}
         OR sd.body ILIKE ${`%${query}%`}
         OR sd.title ILIKE ${`%${query}%`}
       )
       ${
         options.types?.length
           ? sql`AND (sd.kind <> 'entity' OR EXISTS (
               SELECT 1 FROM propositions p
               JOIN assertions a ON a.current_proposition_id = p.id
               JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
               JOIN definitions d ON d.id = p.definition_id
               WHERE p.kind = 'classification' AND p.subject_id = sd.object_id
                 AND d.key IN (${sql.join(
                   options.types.map((type) => sql`${type}`),
                   sql`, `,
                 )})
                 AND ar.status = 'accepted' AND ar.polarity = 'positive'
             ))`
           : sql``
       }
     ORDER BY (sd.kind = 'entity' AND starts_with(lower(sd.title), lower(${query}))) DESC,
              rank DESC, similarity DESC, sd.title ASC
     LIMIT ${limit * 2 + 1}
  `.execute(db)

  const exact = query.length >= 8 && /^[0-9a-f-]{36}$/i.test(query)
  const hits: SearchHit[] = []
  const seen = new Set<string>()
  for (const row of rows.rows) {
    const key =
      row.kind === 'source'
        ? `source:${row.source_object_id ?? row.source_revision_id ?? row.id}`
        : `${row.kind}:${row.object_id ?? row.id}`
    if (seen.has(key)) continue
    seen.add(key)
    const sourceObjectId =
      row.kind === 'source' ? (row.source_object_id ?? row.source_revision_id) : null
    hits.push({
      id: row.kind === 'source' ? (sourceObjectId ?? row.id) : (row.object_id ?? row.id),
      kind: row.kind,
      label: row.title,
      subtitle:
        row.kind === 'entity'
          ? 'Entity'
          : row.kind === 'source'
            ? 'Original capture'
            : 'Ontology definition',
      typeKeys: row.type_keys ?? [],
      snippet: row.snippet,
      score: Number(row.rank) + Number(row.similarity) * 0.5,
      matchedFields: Number(row.similarity) > 0.2 ? ['title', 'text'] : ['text'],
      ...(sourceObjectId
        ? { sourceId: sourceObjectId }
        : row.source_revision_id
          ? { sourceId: row.source_revision_id }
          : {}),
      semantic: false,
    })
    if (hits.length >= limit) break
  }

  if (exact && hits.length === 0) {
    const object = await db
      .selectFrom('objects')
      .select(['id', 'kind'])
      .where('id', '=', query)
      .executeTakeFirst()
    if (object) {
      const merged = await db
        .selectFrom('identity_mappings')
        .select('id')
        .where('from_entity_id', '=', object.id)
        .where('reverted_at', 'is', null)
        .executeTakeFirst()
      if (!merged) {
        const label = await sql<{ label: string }>`
          SELECT label FROM v_object_label WHERE id = ${object.id}
        `.execute(db)
        hits.push({
          id: object.id,
          kind:
            object.kind === 'source'
              ? 'source'
              : object.kind === 'definition'
                ? 'definition'
                : 'entity',
          label: label.rows[0]?.label ?? 'Object',
          subtitle: 'Exact identifier',
          typeKeys: [],
          snippet: '',
          score: 10,
          matchedFields: ['id'],
          semantic: false,
        })
      }
    }
  }

  const indexState = await db
    .selectFrom('index_state')
    .select(['last_indexed_at', 'dirty'])
    .where('id', '=', 1)
    .executeTakeFirst()
  return {
    hits,
    metadata: {
      mode: options.mode,
      semanticUsed: false,
      candidates: rows.rows.length,
      truncated: rows.rows.length > limit * 2,
      indexFreshness: indexState?.dirty
        ? 'stale'
        : indexState?.last_indexed_at
          ? 'current'
          : 'unavailable',
      executionMs: Math.round(performance.now() - started),
    },
    warnings:
      options.mode !== 'lexical'
        ? [
            {
              code: 'SEMANTIC_UNAVAILABLE',
              message:
                'Semantic retrieval was not used for this search; lexical results are shown.',
            },
          ]
        : [],
  }
}
