import { createHash } from 'node:crypto'
import type { SemanticCandidateProvider, ServiceContext } from '@datum/application'
import type { SearchHit, SearchResponse, Value } from '@datum/contracts'
import { searchKnowledge } from '@datum/query'
import { sql } from 'kysely'
import { type AiProvider, isModelOut } from './provider'

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function normalizeVector(vector: readonly number[]): number[] {
  if (vector.some((value) => !Number.isFinite(value))) {
    throw new Error('The embedding provider returned a non-finite vector')
  }
  let norm = 0
  for (const value of vector) norm += value * value
  norm = Math.sqrt(norm)
  if (!Number.isFinite(norm) || norm === 0) return [...vector]
  return vector.map((value) => value / norm)
}

export interface EmbeddingReport {
  embedded: number
  skipped: number
  model: string | null
}

export async function refreshEmbeddings(
  context: ServiceContext,
  provider: AiProvider | null,
): Promise<EmbeddingReport> {
  if (!provider?.embeddingModel) {
    return { embedded: 0, skipped: 0, model: null }
  }
  const model = provider.embeddingModel
  await sql`
    DELETE FROM embeddings em
     WHERE NOT EXISTS (
       SELECT 1 FROM search_documents sd
        WHERE (em.owner_kind = 'entity' AND sd.kind = 'entity' AND sd.object_id = em.owner_id)
           OR (em.owner_kind = 'source_revision' AND sd.kind = 'source' AND sd.source_revision_id = em.owner_id)
           OR (em.owner_kind = 'definition' AND sd.kind = 'definition' AND sd.object_id = em.owner_id)
           OR (em.owner_kind = 'definition_revision' AND EXISTS (
                 SELECT 1 FROM definition_revisions dr WHERE dr.id = em.owner_id
               ))
     )
  `.execute(context.db)
  const rows = await sql<{
    kind: 'entity' | 'source' | 'definition'
    object_id: string | null
    source_revision_id: string | null
    title: string
    body: string
    content_hash: string
  }>`
    SELECT kind, object_id, source_revision_id, title, body, content_hash
      FROM search_documents
  `.execute(context.db)
  const candidates = rows.rows.filter(
    (row) => row.object_id !== null || row.source_revision_id !== null,
  )
  const existing = await context.db
    .selectFrom('embeddings')
    .select(['owner_kind', 'owner_id', 'content_hash'])
    .where('model', '=', model)
    .execute()
  const existingMap = new Map(
    existing.map((row) => [`${row.owner_kind}:${row.owner_id}`, row.content_hash]),
  )
  let embedded = 0
  let skipped = 0
  const batchSize = 24
  for (let index = 0; index < candidates.length; index += batchSize) {
    const batch = candidates.slice(index, index + batchSize)
    const pending: Array<{
      ownerKind: 'entity' | 'source_revision' | 'definition'
      ownerId: string
      contentHash: string
      text: string
    }> = []
    for (const row of batch) {
      const ownerKind =
        row.kind === 'entity' ? 'entity' : row.kind === 'source' ? 'source_revision' : 'definition'
      const ownerId = row.object_id ?? row.source_revision_id
      if (!ownerId) continue
      const contentHash = sha256(`${row.title}\n${row.body}`)
      if (existingMap.get(`${ownerKind}:${ownerId}`) === contentHash) {
        skipped += 1
        continue
      }
      pending.push({
        ownerKind,
        ownerId,
        contentHash,
        text: `${row.title}\n${row.body}`.slice(0, 8_000),
      })
    }
    if (!pending.length) continue
    const vectors = await provider.embed(pending.map((item) => item.text))
    for (let i = 0; i < pending.length; i += 1) {
      const item = pending[i]
      const vector = vectors[i]
      if (!item || !vector || vector.length === 0) continue
      const normalized = normalizeVector(vector)
      await sql`
        INSERT INTO embeddings (owner_kind, owner_id, model, dimensions, vector, content_hash)
        VALUES (${item.ownerKind}, ${item.ownerId}::uuid, ${model}, ${normalized.length},
                ${sql`ARRAY[${sql.join(
                  normalized.map((value) => sql`${value}`),
                  sql`, `,
                )}]::real[]`},
                ${item.contentHash})
        ON CONFLICT (owner_kind, owner_id, model)
        DO UPDATE SET vector = EXCLUDED.vector, dimensions = EXCLUDED.dimensions,
                      content_hash = EXCLUDED.content_hash, created_at = now()
      `.execute(context.db)
      embedded += 1
    }
  }
  return { embedded, skipped, model }
}

export interface SemanticHit extends SearchHit {
  semanticScore: number
}

/**
 * What a query means, or null when the embedding model is out: words still find most things, and
 * neither an answer nor a reading should fail for want of this.
 */
async function embedQuery(provider: AiProvider, query: string): Promise<number[] | null> {
  try {
    const [vector] = await provider.embed([query])
    return vector?.length ? vector : null
  } catch (error) {
    const { code } = error as { code?: string }
    if (
      isModelOut(code) ||
      ['AI_TIMEOUT', 'AI_REFUSED', 'AI_FAILED', 'AI_SETUP'].includes(code ?? '')
    ) {
      return null
    }
    throw error
  }
}

export async function semanticSearch(
  context: ServiceContext,
  provider: AiProvider | null,
  query: string,
  options: {
    limit?: number
    kinds?: readonly ('entity' | 'source' | 'definition')[]
    /** Precomputed query embedding, produced outside any database snapshot. */
    queryVector?: number[]
  } = {},
): Promise<{ hits: SemanticHit[]; model: string | null; warning?: string }> {
  if (!provider?.embeddingModel) {
    return { hits: [], model: null, warning: 'No embedding model is configured' }
  }
  const queryVector = options.queryVector ?? (await embedQuery(provider, query))
  if (!queryVector || queryVector.length === 0)
    return { hits: [], model: provider.embeddingModel, warning: 'The query could not be embedded' }
  const normalizedQuery = normalizeVector(queryVector)
  const queryArray = sql`ARRAY[${sql.join(
    normalizedQuery.map((value) => sql`${value}`),
    sql`, `,
  )}]::real[]`
  const mismatch = await sql<{ count: string }>`
    SELECT count(*)::text AS count
      FROM embeddings
     WHERE model = ${provider.embeddingModel}
       AND dimensions <> ${normalizedQuery.length}
  `.execute(context.db)
  const dimensionMismatch = Number(mismatch.rows[0]?.count ?? '0')
  // Filtered in the query, so the nearest documents of the wanted kinds are never crowded out.
  const ownerKinds = options.kinds?.length
    ? options.kinds.map((kind) => (kind === 'source' ? 'source_revision' : kind))
    : null
  const rows = await sql<{
    owner_kind: 'entity' | 'source_revision' | 'definition'
    owner_id: string
    score: number
  }>`
    SELECT owner_kind, owner_id, datum_cosine(vector, ${queryArray}) AS score
      FROM embeddings
     WHERE model = ${provider.embeddingModel}
       AND dimensions = ${normalizedQuery.length}
       ${
         ownerKinds
           ? sql`AND owner_kind IN (${sql.join(
               ownerKinds.map((kind) => sql`${kind}`),
               sql`, `,
             )})`
           : sql``
       }
     -- Identical texts score the same; the one known first comes first, so the same knowledge
     -- gives the same order everywhere (ids differ between installations).
     ORDER BY score DESC, owner_kind ASC,
              COALESCE(
                (SELECT o.created_at FROM objects o WHERE o.id = embeddings.owner_id),
                (SELECT sr.created_at FROM source_revisions sr WHERE sr.id = embeddings.owner_id)
              ) ASC,
              owner_id ASC
     LIMIT ${(options.limit ?? 30) * 2}
  `.execute(context.db)
  const dimensionWarning =
    dimensionMismatch > 0
      ? `${dimensionMismatch} embedding(s) use a different vector dimension and were skipped; rebuild embeddings for the current model.`
      : undefined
  const scored = rows.rows
  if (!scored.length) {
    return {
      hits: [],
      model: provider.embeddingModel,
      warning: dimensionWarning ?? 'No semantic index is available yet',
    }
  }
  const entityIds = scored.filter((row) => row.owner_kind === 'entity').map((row) => row.owner_id)
  const sourceRevisionIds = scored
    .filter((row) => row.owner_kind === 'source_revision')
    .map((row) => row.owner_id)
  const definitionIds = scored
    .filter((row) => row.owner_kind === 'definition')
    .map((row) => row.owner_id)
  const documents = await sql<{
    kind: 'entity' | 'source' | 'definition'
    object_id: string | null
    source_revision_id: string | null
    source_object_id: string | null
    title: string
    body: string
  }>`
    SELECT sd.kind, sd.object_id, sd.source_revision_id,
           s.id AS source_object_id, sd.title, sd.body
      FROM search_documents sd
      LEFT JOIN source_revisions sr ON sr.id = sd.source_revision_id
      LEFT JOIN sources s ON s.id = sr.source_id
     WHERE (sd.kind = 'entity' AND sd.object_id IN (${sql.join(
       (entityIds.length ? entityIds : ['00000000-0000-0000-0000-000000000000']).map(
         (id) => sql`${id}::uuid`,
       ),
       sql`, `,
     )}))
        OR (sd.kind = 'source' AND sd.source_revision_id IN (${sql.join(
          (sourceRevisionIds.length
            ? sourceRevisionIds
            : ['00000000-0000-0000-0000-000000000000']
          ).map((id) => sql`${id}::uuid`),
          sql`, `,
        )}))
        OR (sd.kind = 'definition' AND sd.object_id IN (${sql.join(
          (definitionIds.length ? definitionIds : ['00000000-0000-0000-0000-000000000000']).map(
            (id) => sql`${id}::uuid`,
          ),
          sql`, `,
        )}))
  `.execute(context.db)
  const docMap = new Map<string, (typeof documents.rows)[number]>()
  for (const doc of documents.rows) {
    const key =
      doc.kind === 'source'
        ? `source_revision:${doc.source_revision_id}`
        : `${doc.kind}:${doc.object_id}`
    docMap.set(key, doc)
  }
  const hits: SemanticHit[] = []
  const typeMap = new Map<string, string[]>()
  if (entityIds.length) {
    const typeRows = await sql<{ subject_id: string; key: string }>`
      SELECT DISTINCT p.subject_id, d.key
        FROM propositions p
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
        JOIN definitions d ON d.id = p.definition_id
       WHERE p.kind = 'classification'
         AND p.subject_id IN (${sql.join(
           entityIds.map((id) => sql`${id}::uuid`),
           sql`, `,
         )})
         AND ar.status = 'accepted' AND ar.polarity = 'positive'
       ORDER BY d.key
    `.execute(context.db)
    for (const row of typeRows.rows) {
      const list = typeMap.get(row.subject_id) ?? []
      list.push(row.key)
      typeMap.set(row.subject_id, list)
    }
  }
  for (const row of scored) {
    const key = `${row.owner_kind}:${row.owner_id}`
    const doc = docMap.get(key)
    if (!doc) continue
    if (options.kinds?.length && !options.kinds.includes(doc.kind)) continue
    hits.push({
      id:
        doc.kind === 'source'
          ? (doc.source_object_id ?? doc.source_revision_id ?? row.owner_id)
          : (doc.object_id ?? row.owner_id),
      kind: doc.kind,
      label: doc.title,
      subtitle:
        doc.kind === 'entity'
          ? 'Entity'
          : doc.kind === 'source'
            ? 'Original capture'
            : 'Ontology definition',
      typeKeys: doc.object_id ? (typeMap.get(doc.object_id) ?? []) : [],
      snippet: doc.body.slice(0, 300),
      score: row.score,
      matchedFields: ['semantic'],
      ...(doc.source_object_id
        ? { sourceId: doc.source_object_id }
        : doc.source_revision_id
          ? { sourceId: doc.source_revision_id }
          : {}),
      semantic: true,
      semanticScore: row.score,
    })
    if (hits.length >= (options.limit ?? 30)) break
  }
  return {
    hits,
    model: provider.embeddingModel,
    ...(dimensionWarning ? { warning: dimensionWarning } : {}),
  }
}

export async function hybridSearch(
  context: ServiceContext,
  provider: AiProvider | null,
  options: {
    query: string
    /** Words any of which will do, for something said rather than searched for. */
    anyOf?: readonly string[]
    limit?: number
    kinds?: readonly ('entity' | 'source' | 'definition')[]
  },
): Promise<SearchResponse> {
  const lexical = await searchKnowledge(context.db, {
    query: options.anyOf?.length ? options.anyOf.join(' OR ') : options.query,
    mode: 'lexical',
    ...(options.kinds ? { kinds: options.kinds } : {}),
    ...(options.limit ? { limit: options.limit } : {}),
  })
  const semantic = await semanticSearch(context, provider, options.query, options)
  if (!semantic.hits.length) {
    return {
      ...lexical,
      warnings: [
        ...lexical.warnings,
        ...(semantic.warning ? [{ code: 'SEMANTIC_UNAVAILABLE', message: semantic.warning }] : []),
      ],
    }
  }
  // Someone looking for a name means whoever is called that, before all that mentions them.
  const looked = options.query.trim().toLowerCase()
  const named = (hit: SearchHit) =>
    hit.kind === 'entity' && hit.label.toLowerCase().startsWith(looked)
  // Once someone or something goes by that name, what only comes near it in meaning is noise.
  const found = new Set(lexical.hits.map((hit) => hit.id))
  const near = lexical.hits.some(named)
    ? semantic.hits.filter((hit) => found.has(hit.id))
    : semantic.hits
  const rank = new Map<string, number>()
  lexical.hits.forEach((hit, index) => {
    rank.set(hit.id, (rank.get(hit.id) ?? 0) + 1 / (60 + index + 1))
  })
  near.forEach((hit, index) => {
    rank.set(hit.id, (rank.get(hit.id) ?? 0) + 1 / (60 + index + 1))
  })
  const all = new Map<string, SearchHit>()
  for (const hit of [...lexical.hits, ...near]) all.set(hit.id, hit)
  const merged = [...all.entries()]
    .map(([id, hit]) => ({ id, hit, score: rank.get(id) ?? 0 }))
    .sort((a, b) => Number(named(b.hit)) - Number(named(a.hit)) || b.score - a.score)
    .slice(0, options.limit ?? 30)
    .map((entry) => entry.hit)
  return {
    hits: merged,
    metadata: {
      ...lexical.metadata,
      semanticUsed: true,
      mode: 'hybrid',
      candidates: lexical.metadata.candidates + near.length,
    },
    warnings: lexical.warnings,
  }
}

export async function semanticEntityCandidates(
  context: ServiceContext,
  provider: AiProvider | null,
  query: string,
  limit = 100,
): Promise<{ ids: string[]; partial: boolean } | null> {
  return semanticEntityCandidatesWithVector(context, provider, query, null, limit)
}

export async function semanticEntityCandidatesWithVector(
  context: ServiceContext,
  provider: AiProvider | null,
  query: string,
  queryVector: number[] | null,
  limit = 100,
): Promise<{ ids: string[]; partial: boolean } | null> {
  if (!provider?.embeddingModel) return null
  const semantic = await semanticSearch(context, provider, query, {
    limit,
    kinds: ['entity'],
    ...(queryVector ? { queryVector } : {}),
  })
  if (!semantic.hits.length) {
    // "No hits" is only a valid semantic answer when the index was actually
    // consulted. An unavailable index or query embedding must fall back to
    // lexical candidates and be disclosed by the caller.
    if (semantic.warning) return null
    return { ids: [], partial: true }
  }
  return {
    ids: semantic.hits.map((hit) => hit.id),
    partial: semantic.hits.length >= limit,
  }
}

/** Adapt embedding search to the application query service boundary. */
export function semanticCandidateProvider(
  _context: ServiceContext,
  provider: AiProvider | null,
): SemanticCandidateProvider {
  return {
    prepare: async (query) => {
      if (!provider?.embeddingModel) return null
      return embedQuery(provider, query)
    },
    candidates: (snapshotContext, query, vector, limit) =>
      semanticEntityCandidatesWithVector(snapshotContext, provider, query, vector, limit),
  }
}

export type { Value }
