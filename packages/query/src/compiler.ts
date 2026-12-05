import { createHash } from 'node:crypto'
import {
  type Aggregate,
  canonicalizeValue,
  type EvidenceSummary,
  type ObjectRef,
  type Operand,
  type ParsedSemanticQuery,
  type Projection,
  partialDateRange,
  type QueryMetadata,
  type QueryResult,
  type QueryRow,
  type QueryRowLineage,
  type QueryWarning,
  type Term,
  type Value,
} from '@datum/contracts'
import { type CatalogSnapshot, type Database, loadCatalog } from '@datum/database'
import { typeDescendants } from '@datum/kernel'
import type { Kysely } from 'kysely'
import { type RawBuilder, sql } from 'kysely'
import type { ResolvedScope } from './scope.js'
import { resolveScope } from './scope.js'
import { withReadSnapshot } from './snapshot.js'
import { queryScopeCtes } from './visibility.js'

export interface QueryContext {
  db: Kysely<Database>
  ownerEntityId: string
  timezone: string
  locale: string
  baseCurrency: string
}

function hashObject(value: unknown): string {
  const canonical = JSON.stringify(sortJson(value))
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, sortJson(item)]),
    )
  }
  return value
}

type Fragment = RawBuilder<unknown>

const MAX_LIMIT = 500
const MAX_OFFSET = 1_000_000

function queryError(message: string, code = 'QUERY_INVALID'): Error {
  const error = new Error(message)
  Object.assign(error, { code })
  return error
}

function idList(ids: readonly string[]): Fragment {
  return sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  )
}

function alias(name: string): Fragment {
  return sql.raw(name)
}

function objectTermExpression(
  term: Term,
  entityAliases: ReadonlyMap<string, string>,
  relationAliases: ReadonlyMap<string, string>,
  ownerId: string,
): Fragment {
  switch (term.kind) {
    case 'var': {
      const entity = entityAliases.get(term.name)
      if (entity) return sql`${alias(entity)}.id`
      const relation = relationAliases.get(term.name)
      if (relation) return sql`${alias(relation)}.id`
      throw queryError(`Unbound variable ${term.name}`)
    }
    case 'object':
      return sql`${term.id}::uuid`
    case 'me':
      return sql`${ownerId}::uuid`
    case 'value':
      return sql`${term.value.kind === 'reference' ? term.value.id : null}::uuid`
  }
}

function requireVariableKind(
  term: Term,
  entityAliases: ReadonlyMap<string, string>,
  relationAliases: ReadonlyMap<string, string>,
  expected: 'entity' | 'relation',
): void {
  if (term.kind !== 'var') return
  const isEntity = entityAliases.has(term.name)
  const isRelation = relationAliases.has(term.name)
  if (expected === 'entity' && !isEntity) {
    throw queryError(`Variable ${term.name} is not bound to an entity pattern`)
  }
  if (expected === 'relation' && !isRelation) {
    throw queryError(`Variable ${term.name} is not bound to a relation pattern`)
  }
}

function definitionIdsFor(
  catalog: CatalogSnapshot,
  key: string,
  includeSubtypes: boolean | undefined,
  expectedKind: 'entity_type' | 'relation_type' | 'property',
): string[] {
  const entry = catalog.requireKey(key)
  if (entry.kind !== expectedKind)
    throw queryError(`${key} is not a ${expectedKind.replace('_', ' ')}`)
  if (!includeSubtypes) return [entry.id]
  const closure = new Set(typeDescendants(key, catalog.kernel))
  return catalog.entries
    .filter((candidate) => candidate.kind === entry.kind && closure.has(candidate.key))
    .map((candidate) => candidate.id)
}

function classificationExists(subject: Fragment, definitionIds: readonly string[]): Fragment {
  return sql`EXISTS (
    SELECT 1 FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
     WHERE p.kind = 'classification' AND p.definition_id IN (${idList(definitionIds)}) AND p.subject_id = ${subject}
       AND va.polarity = 'positive'
  )`
}

function classificationProvenance(subject: Fragment, definitionIds?: readonly string[]): Fragment {
  return sql`ARRAY(
    SELECT DISTINCT va.assertion_id
      FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
     WHERE p.kind = 'classification' AND p.subject_id = ${subject}
       AND va.polarity = 'positive'
       ${definitionIds?.length ? sql`AND p.definition_id IN (${idList(definitionIds)})` : sql``}
  )`
}

function propertyProvenance(subject: Fragment, definitionId: string): Fragment {
  return sql`ARRAY(
    SELECT DISTINCT va.assertion_id
      FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
     WHERE p.kind = 'property' AND p.subject_id = ${subject}
       AND p.definition_id = ${definitionId}::uuid
       AND va.polarity = 'positive'
  )`
}

function relationProvenance(relation: Fragment, revision: Fragment): Fragment {
  return sql`ARRAY(
    SELECT DISTINCT va.assertion_id
      FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
     WHERE p.kind = 'relation' AND p.relation_id = ${relation}
       AND p.relation_revision_id = ${revision}
       AND va.polarity = 'positive'
  )`
}

function anyClassificationExists(subject: Fragment): Fragment {
  return sql`EXISTS (
    SELECT 1 FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
     WHERE p.kind = 'classification' AND p.subject_id = ${subject}
       AND va.polarity = 'positive'
  )`
}

function labelExpression(objectExpression: Fragment): Fragment {
  return sql`(SELECT label FROM v_object_label vol WHERE vol.id = ${objectExpression})`
}

function typesExpression(objectExpression: Fragment): Fragment {
  return sql`COALESCE((
    SELECT array_agg(d.key ORDER BY d.key)
      FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
      JOIN definitions d ON d.id = p.definition_id
     WHERE p.kind = 'classification' AND p.subject_id = ${objectExpression}
       AND va.polarity = 'positive'
  ), ARRAY[]::text[])`
}

function propertyCollectExpression(
  subject: Fragment,
  definitionId: string,
  aggregate: 'collect' | 'first' | 'min' | 'max',
): Fragment {
  if (aggregate === 'first') {
    return sql`(SELECT v.payload FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
      JOIN values v ON v.id = p.value_id
      WHERE p.kind='property' AND p.subject_id=${subject} AND p.definition_id=${definitionId}::uuid
        AND va.polarity = 'positive'
      ORDER BY va.created_at DESC, va.assertion_id DESC LIMIT 1)`
  }
  if (aggregate === 'min' || aggregate === 'max') {
    const direction = aggregate === 'min' ? sql`ASC` : sql`DESC`
    return sql`(SELECT v.payload FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
      JOIN values v ON v.id = p.value_id
      WHERE p.kind='property' AND p.subject_id=${subject} AND p.definition_id=${definitionId}::uuid
        AND va.polarity = 'positive'
      ORDER BY v.numeric_value ${direction} NULLS LAST, va.created_at DESC, va.assertion_id
      LIMIT 1)`
  }
  return sql`COALESCE((
    SELECT jsonb_agg(v.payload ORDER BY va.created_at DESC, va.assertion_id DESC)
      FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
      JOIN values v ON v.id = p.value_id
     WHERE p.kind = 'property' AND p.subject_id = ${subject} AND p.definition_id = ${definitionId}::uuid
       AND va.polarity = 'positive'
  ), '[]'::jsonb)`
}

function roleExpressionForRevision(revisionAlias: Fragment, roleKey: string): Fragment {
  return sql`COALESCE((
    SELECT jsonb_agg(jsonb_build_object('objectId', rp.object_id, 'value', v.payload)
                     ORDER BY rp.ordinal)
      FROM relation_participants rp
      LEFT JOIN values v ON v.id = rp.value_id
     WHERE rp.relation_revision_id = ${revisionAlias}.id AND rp.role_key = ${roleKey}
  ), '[]'::jsonb)`
}

function roleExpressionForRelation(relation: Fragment, roleKey: string): Fragment {
  return sql`COALESCE((
    SELECT jsonb_agg(jsonb_build_object('objectId', rp.object_id, 'value', v.payload)
                     ORDER BY rp.ordinal)
      FROM visible_relation_revisions vrr
      JOIN relation_participants rp ON rp.relation_revision_id = vrr.relation_revision_id
      LEFT JOIN values v ON v.id = rp.value_id
     WHERE vrr.relation_id = ${relation} AND rp.role_key = ${roleKey}
  ), '[]'::jsonb)`
}

interface ProvenanceBinding {
  alias: string
  expression: Fragment
}

interface Compiled {
  query: Fragment
  selectedAliases: string[]
  warnings: QueryWarning[]
  provenance: ProvenanceBinding[]
}

export interface ExecuteQueryOptions {
  context: QueryContext
  query: ParsedSemanticQuery
  /**
   * Entity IDs resolved from the query's search requirement. Required whenever
   * the query contains `search`; omitting them is an error, never an implicit
   * "match everything".
   */
  searchEntityIds?: readonly string[]
  searchPartial?: boolean
  searchWarning?: QueryWarning
  statementTimeoutMs?: number
  maxRows?: number
}

export async function executeQuery(options: ExecuteQueryOptions): Promise<QueryResult> {
  return withReadSnapshot(
    options.context.db,
    { ...(options.statementTimeoutMs ? { statementTimeoutMs: options.statementTimeoutMs } : {}) },
    (tx) => executeQuerySnapshot(tx, options),
  )
}

/**
 * Execute inside a caller-owned repeatable-read snapshot. Search candidate
 * discovery and result construction must share this transaction; the embedding
 * request itself is prepared before the snapshot opens.
 */
export async function executeQuerySnapshot(
  db: Kysely<Database>,
  options: ExecuteQueryOptions,
): Promise<QueryResult> {
  const started = performance.now()
  const query = options.query
  if (query.search && options.searchEntityIds === undefined) {
    throw queryError('This query requires prepared search candidates')
  }
  const cursor = query.cursor ? decodeCursor(query.cursor) : null
  const maxRows = Math.min(options.maxRows ?? MAX_LIMIT, MAX_LIMIT)
  const requestedLimit = query.limit ?? Math.min(50, maxRows)
  const limit = Math.min(requestedLimit, maxRows)
  const warnings: QueryWarning[] = []
  if (requestedLimit > limit) {
    warnings.push({
      code: 'LIMIT_CLAMPED',
      message: `The requested limit of ${requestedLimit} exceeds this instance's limit of ${limit}.`,
    })
  }
  const freshScope = await resolveScope(db, query.scope, options.context)
  const scope = cursor ? await pinnedScope(db, freshScope, query, cursor) : freshScope
  const catalog = await loadCatalog(db, scope.current ? {} : { knownAtSeq: scope.knownAtSeq })
  const generationRow = await sql<{ generation: number }>`
    SELECT generation FROM index_state WHERE id = 1
  `.execute(db)
  const generation = Number(generationRow.rows[0]?.generation ?? 0)
  const fingerprint = hashObject({
    query: { ...query, cursor: undefined, limit: undefined },
    scope: {
      validFrom: scope.validFrom,
      validTo: scope.validTo,
      knownAtSeq: scope.knownAtSeq,
      assertions: scope.assertions,
      includeRetracted: scope.includeRetracted,
      modalities: scope.modalities,
      includeUnknownValidity: scope.includeUnknownValidity,
      includeNegative: scope.includeNegative,
    },
    search: options.searchEntityIds ? [...options.searchEntityIds].sort() : null,
    catalog: catalog.hash,
    generation,
  })
  if (cursor) {
    if (cursor.h !== fingerprint) {
      throw queryError('This cursor belongs to a different query or snapshot', 'STALE_CURSOR')
    }
    if (cursor.o > MAX_OFFSET) throw queryError('The cursor offset is too large', 'STALE_CURSOR')
  }
  const offset = cursor?.o ?? 0
  const compiled = compileQuery(
    query,
    catalog,
    options.context,
    options.searchEntityIds,
    options.searchEntityIds !== undefined,
  )
  const finalQuery = sql`${queryScopeCtes(scope)} ${compiled.query} LIMIT ${limit + 1} OFFSET ${offset}`
  const result = await finalQuery.execute(db)
  const rows = result.rows as Record<string, unknown>[]
  const hasMore = rows.length > limit
  const dataRows = hasMore ? rows.slice(0, limit) : rows

  const objectIds = new Set<string>()
  for (const row of dataRows) {
    for (const key of compiled.selectedAliases) {
      const value = row[key]
      if (typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value)) objectIds.add(value)
      if (Array.isArray(value)) {
        for (const item of value) {
          if (
            item &&
            typeof item === 'object' &&
            'objectId' in item &&
            typeof (item as { objectId?: unknown }).objectId === 'string'
          ) {
            objectIds.add((item as { objectId: string }).objectId)
          }
        }
      }
    }
  }
  const summaries = await loadObjectRefs(db, [...objectIds], scope)
  const objects: Record<string, ObjectRef> = {}
  for (const [id, summary] of summaries) objects[id] = summary

  const data: QueryRow[] = []
  const lineage: QueryRowLineage[] = []
  for (const row of dataRows) {
    const output: QueryRow = {}
    for (const key of Object.keys(row)) {
      if (key.startsWith('__prov_')) continue
      const value = row[key]
      if (typeof value === 'string' && summaries.has(value)) {
        output[key] = summaries.get(value)
      } else {
        output[key] = value
      }
    }
    data.push(output)
    const byAlias: Record<string, string[]> = {}
    const assertions = new Set<string>()
    for (const binding of compiled.provenance) {
      const ids = flattenProvenance(row[provenanceColumn(binding.alias)])
      if (!ids.length) continue
      byAlias[binding.alias] = ids
      for (const id of ids) assertions.add(id)
    }
    lineage.push({ assertions: [...assertions], byAlias })
  }

  const contributingAssertions = new Set(lineage.flatMap((item) => item.assertions))
  const evidenceResult =
    contributingAssertions.size > 0
      ? await evidenceForAssertions(db, scope, [...contributingAssertions])
      : { items: [], truncated: false }
  const evidence = evidenceResult.items
  warnings.push(...compiled.warnings)
  if (evidenceResult.truncated) {
    warnings.push({
      code: 'EVIDENCE_TRUNCATED',
      message: 'Evidence excerpts were capped; inspect the listed assertions for the full set.',
    })
  }
  if (!scope.current) {
    warnings.push({
      code: 'CURRENT_LABELS',
      message:
        'Object labels are current names; claim values, types, relations and evidence honour the knowledge cutoff.',
    })
  }
  if (query.search) {
    warnings.push({
      code: 'SEARCH_SCOPED',
      message:
        'Results are complete for the search candidates examined, not for every object in the dataset.',
    })
  }
  if (scope.includeNegative) {
    warnings.push({
      code: 'NEGATIVE_CLAIMS_NOT_VALUES',
      message:
        'Negative assertions are selected for evidence and visibility, but they are not projected as positive types, property values or relation facts.',
    })
  }
  if (options.searchPartial) {
    warnings.push({
      code: 'SEARCH_CANDIDATES_CAPPED',
      message:
        'Semantic or lexical candidate discovery was capped; increase the limit or narrow the query for a wider candidate set.',
    })
  }
  if (options.searchWarning) warnings.push(options.searchWarning)
  const metadata: QueryMetadata = {
    queryId: crypto.randomUUID(),
    snapshot: {
      seq: scope.knownAtSeq,
      knownAt: scope.knownAt,
      catalogRevision: catalog.revision,
      catalogHash: catalog.hash,
      current: scope.current,
    },
    resolvedScope: {
      validFrom: scope.validFrom,
      validTo: scope.validTo,
      knownAtSeq: scope.knownAtSeq,
      knownAt: scope.knownAt,
      current: scope.current,
      assertions: scope.assertions,
      includeRetracted: scope.includeRetracted,
      modalities: scope.modalities,
      includeUnknownValidity: scope.includeUnknownValidity,
      includeNegative: scope.includeNegative,
    },
    returned: data.length,
    hasMore,
    ...(hasMore
      ? {
          nextCursor: encodeCursor({
            o: offset + data.length,
            h: fingerprint,
            k: scope.knownAtSeq,
            v: scope.validFrom,
            w: scope.validTo,
          }),
        }
      : {}),
    completeness: query.search || options.searchPartial ? 'partial' : 'complete',
    executionMs: Math.round(performance.now() - started),
  }
  return { data, metadata, objects, evidence, lineage, warnings }
}

async function pinnedScope(
  db: Kysely<Database>,
  fresh: ResolvedScope,
  query: ParsedSemanticQuery,
  cursor: QueryCursor,
): Promise<ResolvedScope> {
  if (cursor.k > fresh.knownAtSeq) {
    throw queryError('The cursor snapshot is newer than this database', 'STALE_CURSOR')
  }
  const explicit = query.scope?.knownAt
  if (typeof explicit === 'object' && 'seq' in explicit && explicit.seq !== cursor.k) {
    throw queryError('The cursor does not match the requested knowledge cutoff', 'STALE_CURSOR')
  }
  if (typeof explicit === 'object' && 'at' in explicit) {
    const requested = await sql<{ seq: string }>`
      SELECT COALESCE(max(committed_seq), 0)::text AS seq
        FROM changesets WHERE committed_at <= ${explicit.at}::timestamptz
    `.execute(db)
    if (Number(requested.rows[0]?.seq ?? '0') !== cursor.k) {
      throw queryError('The cursor does not match the requested knowledge cutoff', 'STALE_CURSOR')
    }
  }
  const at = await sql<{ at: Date | null }>`
    SELECT committed_at AS at FROM changesets
     WHERE committed_seq <= ${cursor.k}
     ORDER BY committed_seq DESC LIMIT 1
  `.execute(db)
  const knownAt = at.rows[0]?.at?.toISOString() ?? fresh.knownAt
  const deleted = await sql<{ changed: boolean }>`
    SELECT EXISTS (
      SELECT 1 FROM deletion_events WHERE deleted_at > ${knownAt}::timestamptz
    ) AS changed
  `.execute(db)
  if (deleted.rows[0]?.changed) {
    throw queryError(
      'Records were permanently deleted after this cursor was created; restart the query',
      'STALE_CURSOR',
    )
  }
  return {
    ...fresh,
    validFrom: cursor.v,
    validTo: cursor.w,
    knownAtSeq: cursor.k,
    knownAt,
    current: cursor.k === fresh.knownAtSeq,
  }
}

function compileQuery(
  query: ParsedSemanticQuery,
  catalog: CatalogSnapshot,
  context: QueryContext,
  searchEntityIds: readonly string[] | undefined,
  searchPrepared: boolean,
): Compiled {
  const entityAliases = new Map<string, string>()
  const relationAliases = new Map<string, string>()
  const relationRevisionAliases = new Map<string, string>()
  const boundNames = new Set<string>()
  const fromParts: Fragment[] = [sql`FROM (SELECT 1) AS anchor`]
  const whereParts: Fragment[] = []
  const warnings: QueryWarning[] = []
  const provenance: ProvenanceBinding[] = []
  const aliasTables = new Map<string, 'entities' | 'relations' | 'relation_revisions'>()
  let counter = 0
  let provenanceCounter = 0

  if (query.search) {
    const bind = query.search.bind
    if (!query.patterns.some((pattern) => pattern.kind === 'entity' && pattern.bind === bind)) {
      throw queryError(`search.bind ${bind} must name an entity pattern`)
    }
    if (!searchPrepared) throw queryError('This query requires prepared search candidates')
  }

  const patternRank = (kind: string) => (kind === 'entity' ? 0 : kind === 'relation' ? 1 : 2)
  const orderedPatterns = [...query.patterns].sort(
    (a, b) => patternRank(a.kind) - patternRank(b.kind),
  )

  for (const pattern of orderedPatterns) {
    if (pattern.kind === 'entity') {
      if (entityAliases.has(pattern.bind) || boundNames.has(pattern.bind)) {
        throw queryError(`Variable ${pattern.bind} is bound twice`)
      }
      boundNames.add(pattern.bind)
      const name = `e${counter++}`
      entityAliases.set(pattern.bind, name)
      aliasTables.set(name, 'entities')
      fromParts.push(sql`JOIN entities ${alias(name)} ON TRUE`)
      if (pattern.types?.length) {
        const ids = pattern.types.flatMap((key) =>
          definitionIdsFor(catalog, key, pattern.includeSubtypes, 'entity_type'),
        )
        whereParts.push(classificationExists(sql`${alias(name)}.id`, ids))
        provenance.push({
          alias: `pattern:${pattern.bind}`,
          expression: classificationProvenance(sql`${alias(name)}.id`, ids),
        })
      }
      if (pattern.unclassified) {
        whereParts.push(sql`NOT ${anyClassificationExists(sql`${alias(name)}.id`)}`)
      }
      if (query.search && query.search.bind === pattern.bind && searchEntityIds) {
        if (searchEntityIds.length === 0) {
          whereParts.push(sql`FALSE`)
        } else {
          whereParts.push(sql`${alias(name)}.id IN (${idList(searchEntityIds)})`)
        }
      }
    } else if (pattern.kind === 'relation') {
      const relName = `r${counter++}`
      const revName = `rr${counter++}`
      if (pattern.bind) {
        if (relationAliases.has(pattern.bind) || boundNames.has(pattern.bind)) {
          throw queryError(`Variable ${pattern.bind} is bound twice`)
        }
        boundNames.add(pattern.bind)
        relationAliases.set(pattern.bind, relName)
        relationRevisionAliases.set(pattern.bind, revName)
      }
      const entry = catalog.requireKey(pattern.type)
      if (entry.kind !== 'relation_type') throw queryError(`${pattern.type} is not a relation type`)
      aliasTables.set(relName, 'relations')
      aliasTables.set(revName, 'relation_revisions')
      fromParts.push(sql`JOIN relations ${alias(relName)} ON TRUE`)
      fromParts.push(
        sql`JOIN visible_relation_revisions ${alias(`v${relName}`)} ON ${alias(`v${relName}`)}.relation_id = ${alias(relName)}.id`,
      )
      fromParts.push(
        sql`JOIN relation_revisions ${alias(revName)} ON ${alias(revName)}.id = ${alias(`v${relName}`)}.relation_revision_id`,
      )
      whereParts.push(
        sql`${alias(revName)}.definition_id IN (${idList(definitionIdsFor(catalog, pattern.type, pattern.includeSubtypes, 'relation_type'))})`,
      )
      provenance.push({
        alias: pattern.bind ? `pattern:${pattern.bind}` : `pattern:relation:${provenanceCounter++}`,
        expression: relationProvenance(sql`${alias(relName)}.id`, sql`${alias(revName)}.id`),
      })
      const roles = catalog.rolesFor(pattern.type)
      for (const [roleKey, term] of Object.entries(pattern.roles)) {
        if (!roles.has(roleKey)) throw queryError(`${pattern.type} has no role ${roleKey}`)
        const participantName = `rp${counter++}`
        fromParts.push(
          sql`JOIN relation_participants ${alias(participantName)} ON ${alias(participantName)}.relation_revision_id = ${alias(revName)}.id AND ${alias(participantName)}.role_key = ${roleKey}`,
        )
        if (term.kind === 'value') {
          fromParts.push(
            sql`JOIN values ${alias(`${participantName}v`)} ON ${alias(`${participantName}v`)}.id = ${alias(participantName)}.value_id`,
          )
          whereParts.push(valueEquality(sql`${alias(`${participantName}v`)}`, term.value))
        } else {
          whereParts.push(
            sql`${alias(participantName)}.object_id = ${objectTermExpression(term, entityAliases, relationAliases, context.ownerEntityId)}`,
          )
        }
      }
    } else {
      const subject = objectTermExpression(
        pattern.subject,
        entityAliases,
        relationAliases,
        context.ownerEntityId,
      )
      const definition = catalog.requireKey(pattern.property)
      if (definition.kind !== 'property') throw queryError(`${pattern.property} is not a property`)
      whereParts.push(propertyExists(subject, definition.id, pattern.value, context.ownerEntityId))
      provenance.push({
        alias: `filter:property:${provenanceCounter++}`,
        expression: propertyProvenance(subject, definition.id),
      })
    }
  }

  if (query.where) {
    whereParts.push(
      compileExpression(
        query.where,
        catalog,
        entityAliases,
        relationAliases,
        relationRevisionAliases,
        context.ownerEntityId,
      ),
    )
  }

  const usedAliases = new Set<string>()
  const usedNames = new Set<string>()
  const useTerm = (term: Operand) => {
    if (term.kind !== 'var') return
    const entity = entityAliases.get(term.name)
    if (entity) {
      usedAliases.add(entity)
      usedNames.add(term.name)
    }
    const relation = relationAliases.get(term.name)
    const revision = relationRevisionAliases.get(term.name)
    if (relation) {
      usedAliases.add(relation)
      usedNames.add(term.name)
    }
    if (revision) usedAliases.add(revision)
  }
  for (const projection of query.select) {
    if (projection.kind === 'role') useTerm(projection.relation)
    else if (projection.kind === 'property') useTerm(projection.subject)
    else useTerm(projection.term)
  }
  for (const aggregate of query.aggregates ?? []) {
    if (aggregate.operand.kind === 'property') useTerm(aggregate.operand.subject)
    else useTerm(aggregate.operand)
  }

  const selectFragments: Fragment[] = []
  const selectedAliases: string[] = []
  const aliasNames = new Set<string>()
  for (const projection of query.select) {
    if (aliasNames.has(projection.as)) {
      throw queryError(`Projection alias ${projection.as} is used twice`)
    }
    aliasNames.add(projection.as)
    const compiledProjection = compileProjection(
      projection,
      catalog,
      entityAliases,
      relationAliases,
      relationRevisionAliases,
      context.ownerEntityId,
    )
    selectFragments.push(sql`${compiledProjection} AS ${alias(quoteIdentifier(projection.as))}`)
    selectedAliases.push(projection.as)
    if (projection.kind === 'types') {
      provenance.push({
        alias: `projection:${projection.as}`,
        expression: classificationProvenance(
          objectTermExpression(
            projection.term,
            entityAliases,
            relationAliases,
            context.ownerEntityId,
          ),
        ),
      })
    } else if (projection.kind === 'property') {
      const definition = catalog.requireKey(projection.property)
      if (definition.kind === 'property') {
        provenance.push({
          alias: `projection:${projection.as}`,
          expression: propertyProvenance(
            objectTermExpression(
              projection.subject,
              entityAliases,
              relationAliases,
              context.ownerEntityId,
            ),
            definition.id,
          ),
        })
      }
    } else if (projection.kind === 'role') {
      if (projection.relation.kind === 'var') {
        const relation = relationAliases.get(projection.relation.name)
        const revision = relationRevisionAliases.get(projection.relation.name)
        if (relation && revision) {
          provenance.push({
            alias: `projection:${projection.as}`,
            expression: relationProvenance(sql`${alias(relation)}.id`, sql`${alias(revision)}.id`),
          })
        }
      }
    }
  }
  for (const aggregate of query.aggregates ?? []) {
    if (aliasNames.has(aggregate.as)) {
      throw queryError(`Projection alias ${aggregate.as} is used twice`)
    }
    aliasNames.add(aggregate.as)
    selectFragments.push(
      sql`${compileAggregate(
        aggregate,
        catalog,
        entityAliases,
        relationAliases,
        context.ownerEntityId,
      )} AS ${alias(quoteIdentifier(aggregate.as))}`,
    )
    selectedAliases.push(aggregate.as)
    if (aggregate.operand.kind === 'property') {
      const definition = catalog.requireKey(aggregate.operand.property)
      if (definition.kind === 'property') {
        provenance.push({
          alias: `aggregate:${aggregate.as}`,
          expression: propertyProvenance(
            objectTermExpression(
              aggregate.operand.subject,
              entityAliases,
              relationAliases,
              context.ownerEntityId,
            ),
            definition.id,
          ),
        })
      }
    }
  }
  if (!selectFragments.length) throw queryError('A query needs at least one projection')

  const groupBy = query.groupBy
  const distinctGroup = query.distinct === true && !groupBy?.length && !query.aggregates?.length
  let groupFragment = sql``
  if (groupBy?.length) {
    const ordinals = groupBy.map((groupAlias) => {
      const index = query.select.findIndex((projection) => projection.as === groupAlias)
      if (index < 0) throw queryError(`groupBy ${groupAlias} is not a selected projection`)
      return index + 1
    })
    groupFragment = sql`GROUP BY ${sql.join(
      ordinals.map((ordinal) => sql.raw(String(ordinal))),
      sql`, `,
    )}`
  } else if (query.aggregates?.length || distinctGroup) {
    const selected = query.select.map((_, index) => index + 1)
    groupFragment = sql`GROUP BY ${sql.join(
      selected.map((ordinal) => sql.raw(String(ordinal))),
      sql`, `,
    )}`
  }

  const orderParts: Fragment[] = []
  const ordered = new Set<string>()
  if (query.orderBy?.length) {
    for (const order of query.orderBy) {
      if (!selectedAliases.includes(order.by)) {
        throw queryError(`orderBy ${order.by} is not a selected projection`)
      }
      ordered.add(order.by)
      orderParts.push(
        sql`${alias(quoteIdentifier(order.by))} ${sql.raw(order.direction === 'desc' ? 'DESC' : 'ASC')} NULLS LAST`,
      )
    }
  }
  for (const selected of selectedAliases) {
    if (!ordered.has(selected)) {
      orderParts.push(sql`${alias(quoteIdentifier(selected))} ASC NULLS LAST`)
    }
  }
  if (!orderParts.length) throw queryError('A query needs at least one ordered projection')

  for (const aggregate of query.aggregates ?? []) {
    if (aggregate.fn === 'count' || aggregate.fn === 'countDistinct') continue
    if (aggregate.operand.kind !== 'property') {
      throw queryError(`${aggregate.fn} needs a numeric property`)
    }
    const body = catalog.propertyDefinitionBody(aggregate.operand.property)
    const numericKinds = new Set(['integer', 'decimal'])
    if (!body.valueKinds.every((kind) => numericKinds.has(kind))) {
      throw queryError(
        `${aggregate.fn} supports integer and decimal properties; ${aggregate.operand.property} accepts ${body.valueKinds.join(', ')}. Money, rates and quantities need an explicit currency or unit-aware summary.`,
      )
    }
  }

  const grouped = Boolean(groupBy?.length || query.aggregates?.length || distinctGroup)
  for (const binding of provenance) {
    if (binding.alias.startsWith('filter:')) continue
    if (binding.alias.startsWith('pattern:')) {
      const name = binding.alias.slice('pattern:'.length).replace(/^relation:\d+$/, '')
      if (name && !usedNames.has(name)) continue
      if (!name) continue
    }
    const value = grouped ? sql`jsonb_agg(${binding.expression})` : binding.expression
    selectFragments.push(
      sql`${value} AS ${alias(quoteIdentifier(provenanceColumn(binding.alias)))}`,
    )
  }

  // Each row is one distinct binding of the variables the result actually uses.
  // Joins that only constrain a match, or bind an unprojected relation, must not
  // multiply a projected entity or an aggregate.
  const innerColumns = [...usedAliases].map(
    (name) => sql`${alias(name)}.id AS ${alias(quoteIdentifier(name))}`,
  )
  const innerQuery = sql`(
    SELECT ${query.distinct === false ? sql`` : sql`DISTINCT`} ${
      innerColumns.length ? sql.join(innerColumns, sql`, `) : sql`1 AS anchor_used`
    }
    ${sql.join(fromParts, sql` `)}
    ${whereParts.length ? sql`WHERE ${sql.join(whereParts, sql` AND `)}` : sql``}
  ) AS matched`
  const outerJoins = [...usedAliases].map((name) => {
    const table = aliasTables.get(name)
    if (!table) throw queryError(`Could not resolve binding ${name}`)
    return sql`JOIN ${sql.raw(table)} ${alias(name)} ON ${alias(name)}.id = matched.${alias(quoteIdentifier(name))}`
  })

  const queryFragment = sql`
    SELECT ${query.distinct && !distinctGroup ? sql`DISTINCT` : sql``} ${sql.join(selectFragments, sql`, `)}
    FROM ${innerQuery}
    ${sql.join(outerJoins, sql` `)}
    ${groupFragment}
    ORDER BY ${sql.join(orderParts, sql`, `)}
  `
  return { query: queryFragment, selectedAliases, warnings, provenance }
}

function quoteIdentifier(name: string): string {
  if (!/^[a-z_][a-zA-Z0-9_]*$/.test(name)) throw queryError(`Unsafe projection alias ${name}`)
  return `"${name}"`
}

function provenanceColumn(alias: string): string {
  return `__prov_${alias.replaceAll(':', '_')}`
}

function valueEquality(valueAlias: Fragment, value: Value): Fragment {
  const normalized = canonicalizeValue(value)
  const payload = sql`${JSON.stringify(normalized)}::jsonb`
  switch (normalized.kind) {
    case 'reference':
      return sql`${valueAlias}.reference_id = ${normalized.id}::uuid`
    case 'money':
      return sql`${valueAlias}.numeric_value = ${normalized.amount}::numeric AND ${valueAlias}.currency = ${normalized.currency}`
    case 'rate':
      return sql`${valueAlias}.numeric_value = ${normalized.amount}::numeric AND ${valueAlias}.currency = ${normalized.currency} AND ${valueAlias}.unit = ${normalized.per}`
    case 'quantity':
      return sql`${valueAlias}.numeric_value = ${normalized.amount}::numeric AND ${valueAlias}.unit = ${normalized.unit}`
    case 'date':
      return sql`${valueAlias}.date_value = ${partialDateRange(normalized.value).start}::date`
    case 'instant':
      return sql`${valueAlias}.instant_value = ${normalized.value}::timestamptz`
    case 'boolean':
      return sql`${valueAlias}.boolean_value = ${normalized.value}`
    case 'text':
      return sql`${valueAlias}.payload = ${payload}`
    case 'integer':
    case 'decimal':
      return sql`${valueAlias}.numeric_value = ${normalized.value}::numeric`
    default:
      return sql`${valueAlias}.payload = ${payload}`
  }
}

function propertyExists(
  subject: Fragment,
  definitionId: string,
  valueTerm: Term | undefined,
  ownerId: string,
): Fragment {
  let valueFragment = sql``
  let joinValues = sql``
  if (valueTerm) {
    const valuesAlias = sql.raw('pv')
    joinValues = sql`JOIN values ${valuesAlias} ON ${valuesAlias}.id = p.value_id`
    if (valueTerm.kind === 'value') {
      valueFragment = sql`AND ${valueEquality(valuesAlias, valueTerm.value)}`
    } else if (valueTerm.kind === 'object') {
      valueFragment = sql`AND ${valuesAlias}.reference_id = ${valueTerm.id}::uuid`
    } else if (valueTerm.kind === 'me') {
      valueFragment = sql`AND ${valuesAlias}.reference_id = ${ownerId}::uuid`
    } else {
      throw queryError('A property filter value must be a literal, object or me')
    }
  }
  return sql`EXISTS (
    SELECT 1 FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
      ${joinValues}
     WHERE p.kind = 'property' AND p.subject_id = ${subject} AND p.definition_id = ${definitionId}::uuid
       AND va.polarity = 'positive'
       ${valueFragment}
  )`
}

function compileProjection(
  projection: Projection,
  catalog: CatalogSnapshot,
  entityAliases: Map<string, string>,
  relationAliases: Map<string, string>,
  relationRevisionAliases: Map<string, string>,
  ownerId: string,
): Fragment {
  switch (projection.kind) {
    case 'object':
      return objectTermExpression(projection.term, entityAliases, relationAliases, ownerId)
    case 'label':
      return labelExpression(
        objectTermExpression(projection.term, entityAliases, relationAliases, ownerId),
      )
    case 'types':
      return typesExpression(
        objectTermExpression(projection.term, entityAliases, relationAliases, ownerId),
      )
    case 'property': {
      const definition = catalog.requireKey(projection.property)
      if (definition.kind !== 'property')
        throw queryError(`${projection.property} is not a property`)
      return propertyCollectExpression(
        objectTermExpression(projection.subject, entityAliases, relationAliases, ownerId),
        definition.id,
        projection.aggregate,
      )
    }
    case 'role': {
      requireVariableKind(projection.relation, entityAliases, relationAliases, 'relation')
      if (projection.relation.kind === 'var') {
        const revision = relationRevisionAliases.get(projection.relation.name)
        if (!revision)
          throw queryError(`Variable ${projection.relation.name} has no relation revision`)
        return roleExpressionForRevision(alias(revision), projection.role)
      }
      const relation = objectTermExpression(
        projection.relation,
        entityAliases,
        relationAliases,
        ownerId,
      )
      return roleExpressionForRelation(relation, projection.role)
    }
  }
}

function compileAggregate(
  aggregate: Aggregate,
  catalog: CatalogSnapshot,
  entityAliases: Map<string, string>,
  relationAliases: Map<string, string>,
  ownerId: string,
): Fragment {
  if (aggregate.fn === 'count') {
    if (aggregate.operand.kind === 'property') {
      const definition = catalog.requireKey(aggregate.operand.property)
      if (definition.kind !== 'property') {
        throw queryError(`${aggregate.operand.property} is not a property`)
      }
      return sql`count(*) FILTER (WHERE ${propertyExists(
        objectTermExpression(aggregate.operand.subject, entityAliases, relationAliases, ownerId),
        definition.id,
        undefined,
        ownerId,
      )})`
    }
    return sql`count(*)`
  }
  if (aggregate.fn === 'countDistinct') {
    if (aggregate.operand.kind === 'property') {
      throw queryError(
        'countDistinct over a property is ambiguous because a subject may have several values. Count objects, or group by the property and count rows.',
      )
    }
    return sql`count(DISTINCT ${objectTermExpression(aggregate.operand as Term, entityAliases, relationAliases, ownerId)})`
  }
  if (aggregate.operand.kind !== 'property')
    throw queryError(`${aggregate.fn} needs a numeric property`)
  const definition = catalog.requireKey(aggregate.operand.property)
  if (definition.kind !== 'property')
    throw queryError(`${aggregate.operand.property} is not a property`)
  const subject = objectTermExpression(
    aggregate.operand.subject,
    entityAliases,
    relationAliases,
    ownerId,
  )
  const fn = aggregate.fn === 'avg' ? sql`avg` : aggregate.fn === 'min' ? sql`min` : sql`max`
  return sql`(${fn}((
    SELECT v.numeric_value FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
      JOIN values v ON v.id = p.value_id
     WHERE p.kind='property' AND p.subject_id=${subject} AND p.definition_id=${definition.id}::uuid
       AND va.polarity = 'positive'
  )))`
}

function compileExpression(
  expression: NonNullable<ParsedSemanticQuery['where']>,
  catalog: CatalogSnapshot,
  entityAliases: Map<string, string>,
  relationAliases: Map<string, string>,
  relationRevisionAliases: Map<string, string>,
  ownerId: string,
): Fragment {
  switch (expression.kind) {
    case 'and':
      return sql`(${sql.join(
        expression.args.map((arg) =>
          compileExpression(
            arg,
            catalog,
            entityAliases,
            relationAliases,
            relationRevisionAliases,
            ownerId,
          ),
        ),
        sql` AND `,
      )})`
    case 'or':
      return sql`(${sql.join(
        expression.args.map((arg) =>
          compileExpression(
            arg,
            catalog,
            entityAliases,
            relationAliases,
            relationRevisionAliases,
            ownerId,
          ),
        ),
        sql` OR `,
      )})`
    case 'not':
      return sql`NOT (${compileExpression(
        expression.arg,
        catalog,
        entityAliases,
        relationAliases,
        relationRevisionAliases,
        ownerId,
      )})`
    case 'text': {
      const object = objectTermExpression(expression.term, entityAliases, relationAliases, ownerId)
      return sql`EXISTS (SELECT 1 FROM v_object_label vol WHERE vol.id = ${object} AND vol.label ILIKE ${`%${expression.query}%`})`
    }
    case 'compare': {
      if (expression.left.kind === 'property' || expression.right.kind === 'property') {
        if (expression.left.kind === 'property' && expression.right.kind === 'property') {
          throw queryError('Comparing two property values is not supported')
        }
        const propertyOperand = (
          expression.left.kind === 'property' ? expression.left : expression.right
        ) as { kind: 'property'; subject: Term; property: string }
        const other = (
          expression.left.kind === 'property' ? expression.right : expression.left
        ) as Operand
        return compilePropertyComparison(
          propertyOperand,
          other,
          expression.op,
          catalog,
          entityAliases,
          relationAliases,
          ownerId,
          expression.left.kind === 'property',
        )
      }
      return compileScalarComparison(
        expression.left,
        expression.right,
        expression.op,
        entityAliases,
        relationAliases,
        ownerId,
      )
    }
    case 'exists': {
      const definition = catalog.requireKey(expression.pattern.property)
      return propertyExists(
        objectTermExpression(expression.pattern.subject, entityAliases, relationAliases, ownerId),
        definition.id,
        expression.pattern.value,
        ownerId,
      )
    }
  }
}

function compilePropertyComparison(
  propertyOperand: { kind: 'property'; subject: Term; property: string },
  other: Operand,
  op: string,
  catalog: CatalogSnapshot,
  entityAliases: Map<string, string>,
  relationAliases: Map<string, string>,
  ownerId: string,
  propertyOnLeft: boolean,
): Fragment {
  const definition = catalog.requireKey(propertyOperand.property)
  if (definition.kind !== 'property') {
    throw queryError(`${propertyOperand.property} is not a property`)
  }
  const subject = objectTermExpression(
    propertyOperand.subject,
    entityAliases,
    relationAliases,
    ownerId,
  )
  const valuesAlias = sql.raw('cv')
  const predicate = comparisonPredicate(
    valuesAlias,
    other,
    op,
    propertyOnLeft,
    entityAliases,
    relationAliases,
    ownerId,
  )
  if (!predicate) throw queryError('This comparison is not supported', 'UNSUPPORTED')
  return sql`EXISTS (
    SELECT 1 FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
      JOIN values ${valuesAlias} ON ${valuesAlias}.id = p.value_id
     WHERE p.kind='property' AND p.subject_id=${subject} AND p.definition_id=${definition.id}::uuid
       AND va.polarity = 'positive'
       AND ${predicate}
  )`
}

function labelsAreText(operand: Operand): boolean {
  return operand.kind === 'label' || (operand.kind === 'value' && operand.value.kind === 'text')
}

function comparisonPredicate(
  valuesAlias: Fragment,
  other: Operand,
  op: string,
  propertyOnLeft: boolean,
  entityAliases: Map<string, string>,
  relationAliases: Map<string, string>,
  ownerId: string,
): Fragment | null {
  const flip = !propertyOnLeft
  const mappedOp =
    op === 'before' ? (flip ? 'gt' : 'lt') : op === 'after' ? (flip ? 'lt' : 'gt') : op
  if (other.kind === 'value') {
    const value = canonicalizeValue(other.value)
    const scalar = (column: Fragment, parameter: Fragment) => {
      switch (mappedOp) {
        case 'eq':
          return sql`${column} = ${parameter}`
        case 'ne':
          return sql`${column} <> ${parameter}`
        case 'lt':
          return sql`${column} < ${parameter}`
        case 'lte':
          return sql`${column} <= ${parameter}`
        case 'gt':
          return sql`${column} > ${parameter}`
        case 'gte':
          return sql`${column} >= ${parameter}`
        default:
          return null
      }
    }
    switch (value.kind) {
      case 'text':
        if (mappedOp === 'contains') {
          return sql`${valuesAlias}.text_value ILIKE ${`%${value.value}%`}`
        }
        if (mappedOp === 'startsWith') {
          return sql`${valuesAlias}.text_value ILIKE ${`${value.value}%`}`
        }
        return scalar(sql`${valuesAlias}.text_value`, sql`${value.value}`)
      case 'boolean':
        return mappedOp === 'eq'
          ? sql`${valuesAlias}.boolean_value = ${value.value}`
          : mappedOp === 'ne'
            ? sql`${valuesAlias}.boolean_value <> ${value.value}`
            : null
      case 'integer':
      case 'decimal':
        return scalar(sql`${valuesAlias}.numeric_value`, sql`${value.value}::numeric`)
      case 'money':
        return sql`${valuesAlias}.currency = ${value.currency} AND ${scalar(
          sql`${valuesAlias}.numeric_value`,
          sql`${value.amount}::numeric`,
        )}`
      case 'quantity':
        return sql`${valuesAlias}.unit = ${value.unit} AND ${scalar(
          sql`${valuesAlias}.numeric_value`,
          sql`${value.amount}::numeric`,
        )}`
      case 'date':
        return scalar(
          sql`${valuesAlias}.date_value`,
          sql`${partialDateRange(value.value).start}::date`,
        )
      case 'instant':
        return scalar(sql`${valuesAlias}.instant_value`, sql`${value.value}::timestamptz`)
      case 'reference':
        return scalar(sql`${valuesAlias}.reference_id`, sql`${value.id}::uuid`)
      default:
        return null
    }
  }
  if (other.kind === 'object' || other.kind === 'me') {
    const id = other.kind === 'object' ? other.id : ownerId
    return mappedOp === 'eq'
      ? sql`${valuesAlias}.reference_id = ${id}::uuid`
      : mappedOp === 'ne'
        ? sql`${valuesAlias}.reference_id <> ${id}::uuid`
        : null
  }
  if (other.kind === 'list') {
    if (mappedOp !== 'in') return null
    const values: Value[] = other.values.map((value) => canonicalizeValue(value))
    if (values.every((value) => value.kind === 'text')) {
      return sql`${valuesAlias}.text_value IN (${sql.join(
        values.map((value) => sql`${value.kind === 'text' ? value.value : ''}`),
        sql`, `,
      )})`
    }
    if (values.every((value) => value.kind === 'reference')) {
      return sql`${valuesAlias}.reference_id IN (${idList(
        values.map((value) => (value.kind === 'reference' ? value.id : '')),
      )})`
    }
    return null
  }
  if (other.kind === 'label') {
    const label = labelExpression(
      objectTermExpression(other.term, entityAliases, relationAliases, ownerId),
    )
    if (mappedOp === 'eq') return sql`${valuesAlias}.text_value = ${label}`
    if (mappedOp === 'ne') return sql`${valuesAlias}.text_value <> ${label}`
    if (mappedOp === 'contains') {
      return propertyOnLeft
        ? sql`${valuesAlias}.text_value ILIKE ('%' || ${label} || '%')`
        : sql`${label} ILIKE ('%' || ${valuesAlias}.text_value || '%')`
    }
    if (mappedOp === 'startsWith') {
      return propertyOnLeft
        ? sql`${valuesAlias}.text_value ILIKE (${label} || '%')`
        : sql`${label} ILIKE (${valuesAlias}.text_value || '%')`
    }
    return null
  }
  return null
}

function compileScalarComparison(
  left: Operand,
  right: Operand,
  op: string,
  entityAliases: Map<string, string>,
  relationAliases: Map<string, string>,
  ownerId: string,
): Fragment {
  if (left.kind === 'types' || right.kind === 'types') {
    const typesOperand = left.kind === 'types' ? left : (right as { kind: 'types'; term: Term })
    const other = left.kind === 'types' ? right : left
    if (other.kind !== 'list' || !other.values.every((value) => value.kind === 'text')) {
      throw queryError('types can only be compared with a list of type keys', 'UNSUPPORTED')
    }
    const keys = other.values.map((value) => (value.kind === 'text' ? value.value : ''))
    const array = sql`ARRAY[${sql.join(
      keys.map((key) => sql`${key}`),
      sql`, `,
    )}]::text[]`
    const expression = typesExpression(
      objectTermExpression(typesOperand.term, entityAliases, relationAliases, ownerId),
    )
    const typesOnLeft = left.kind === 'types'
    if (op === 'eq') return sql`${expression} = ${array}`
    if (op === 'ne') return sql`${expression} <> ${array}`
    if (op === 'contains' || op === 'in') {
      return typesOnLeft ? sql`${expression} @> ${array}` : sql`${array} @> ${expression}`
    }
    throw queryError(`Operator ${op} is not valid for types`, 'UNSUPPORTED')
  }
  if (
    (!labelsAreText(left) || !labelsAreText(right)) &&
    !['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'before', 'after', 'in'].includes(op)
  ) {
    throw queryError(`Operator ${op} needs text or label operands`)
  }
  const leftSql = scalarOperand(left, entityAliases, relationAliases, ownerId)
  const rightSql = scalarOperand(right, entityAliases, relationAliases, ownerId)
  if (!leftSql || !rightSql) throw queryError('This comparison needs literal or object operands')
  const mapped = op === 'before' ? 'lt' : op === 'after' ? 'gt' : op
  switch (mapped) {
    case 'eq':
      return sql`${leftSql} = ${rightSql}`
    case 'ne':
      return sql`${leftSql} <> ${rightSql}`
    case 'lt':
      return sql`${leftSql} < ${rightSql}`
    case 'lte':
      return sql`${leftSql} <= ${rightSql}`
    case 'gt':
      return sql`${leftSql} > ${rightSql}`
    case 'gte':
      return sql`${leftSql} >= ${rightSql}`
    case 'contains':
      return sql`${leftSql} ILIKE ('%' || ${rightSql} || '%')`
    case 'startsWith':
      return sql`${leftSql} ILIKE (${rightSql} || '%')`
    default:
      throw queryError(`Operator ${op} is not supported for these operands`)
  }
}

function scalarOperand(
  operand: Operand,
  entityAliases: Map<string, string>,
  relationAliases: Map<string, string>,
  ownerId: string,
): Fragment | null {
  if (operand.kind === 'var' || operand.kind === 'object' || operand.kind === 'me') {
    return objectTermExpression(operand, entityAliases, relationAliases, ownerId)
  }
  if (operand.kind === 'value') {
    const value = canonicalizeValue(operand.value)
    if (value.kind === 'text') return sql`${value.value}`
    if (value.kind === 'boolean') return sql`${value.value}`
    if (value.kind === 'integer' || value.kind === 'decimal') return sql`${value.value}::numeric`
    if (value.kind === 'date') return sql`${partialDateRange(value.value).start}::date`
    if (value.kind === 'instant') return sql`${value.value}::timestamptz`
    if (value.kind === 'reference') return sql`${value.id}::uuid`
    return null
  }
  if (operand.kind === 'label') {
    return labelExpression(
      objectTermExpression(operand.term, entityAliases, relationAliases, ownerId),
    )
  }
  return null
}

interface QueryCursor {
  o: number
  h: string
  k: number
  v: string
  w: string
}

export function encodeCursor(input: QueryCursor): string {
  return Buffer.from(JSON.stringify(input), 'utf8').toString('base64url')
}

function validIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number) as [number, number, number]
  const probe = new Date(Date.UTC(year, month - 1, day))
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  )
}

export function decodeCursor(cursor: string): QueryCursor {
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as Partial<QueryCursor>
    if (
      !Number.isInteger(parsed.o) ||
      (parsed.o as number) < 0 ||
      typeof parsed.h !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(parsed.h) ||
      !Number.isInteger(parsed.k) ||
      (parsed.k as number) < 0 ||
      typeof parsed.v !== 'string' ||
      !validIsoDate(parsed.v) ||
      typeof parsed.w !== 'string' ||
      !validIsoDate(parsed.w) ||
      parsed.v > parsed.w
    ) {
      throw new Error('malformed')
    }
    return parsed as QueryCursor
  } catch {
    throw queryError('Invalid query cursor', 'STALE_CURSOR')
  }
}

async function loadObjectRefs(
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

function flattenProvenance(value: unknown): string[] {
  const output = new Set<string>()
  const visit = (item: unknown) => {
    if (typeof item === 'string' && /^[0-9a-f-]{36}$/i.test(item)) output.add(item)
    else if (Array.isArray(item)) for (const child of item) visit(child)
  }
  visit(value)
  return [...output]
}

async function evidenceForAssertions(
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

export { compileQuery }
