import type {
  ObjectRef,
  Operand,
  ParsedSemanticQuery,
  QueryMetadata,
  QueryResult,
  QueryRow,
  QueryRowLineage,
  QueryWarning,
} from '@datum/contracts'
import { type CatalogSnapshot, type Database, loadCatalog } from '@datum/database'
import type { Kysely } from 'kysely'
import { sql } from 'kysely'
import { compileAggregate, compileExpression, compileProjection } from './compile-expression'
import { decodeCursor, encodeCursor, hashObject, type QueryCursor } from './cursor'
import { evidenceForAssertions, flattenProvenance, loadObjectRefs } from './evidence'
import { participantsOnly, requireLinked } from './patterns'
import type { ResolvedScope } from './scope'
import { resolveScope } from './scope'
import { withReadSnapshot } from './snapshot'
import {
  alias,
  anyClassificationExists,
  classificationExists,
  classificationProvenance,
  definitionIdsFor,
  type Fragment,
  idList,
  objectTermExpression,
  type ProvenanceBinding,
  propertyExists,
  propertyProvenance,
  provenanceColumn,
  queryError,
  quoteIdentifier,
  relationProvenance,
  valueEquality,
} from './sql-fragments'
import { queryScopeCtes } from './visibility'

export interface QueryContext {
  db: Kysely<Database>
  ownerEntityId: string
  timezone: string
  locale: string
  baseCurrency: string
}

const MAX_LIMIT = 500

const MAX_OFFSET = 1_000_000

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
      perspective: scope.perspective,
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
      perspective: scope.perspective,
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
  const aliasTables = new Map<string, 'entities' | 'objects' | 'relations' | 'relation_revisions'>()
  let counter = 0
  let provenanceCounter = 0

  if (query.search) {
    const bind = query.search.bind
    if (!query.patterns.some((pattern) => pattern.kind === 'entity' && pattern.bind === bind)) {
      throw queryError(`search.bind ${bind} must name an entity pattern`)
    }
    if (!searchPrepared) throw queryError('This query requires prepared search candidates')
  }

  requireLinked(query.patterns, query.where)
  for (const name of participantsOnly(query.patterns)) {
    const participant = `o${counter++}`
    boundNames.add(name)
    entityAliases.set(name, participant)
    aliasTables.set(participant, 'objects')
    fromParts.push(sql`JOIN objects ${alias(participant)} ON TRUE`)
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
      const typeIds = definitionIdsFor(
        catalog,
        pattern.type,
        pattern.includeSubtypes,
        'relation_type',
      )
      aliasTables.set(relName, 'relations')
      aliasTables.set(revName, 'relation_revisions')
      fromParts.push(sql`JOIN relations ${alias(relName)} ON TRUE`)
      fromParts.push(
        sql`JOIN visible_relation_revisions ${alias(`v${relName}`)} ON ${alias(`v${relName}`)}.relation_id = ${alias(relName)}.id`,
      )
      fromParts.push(
        sql`JOIN relation_revisions ${alias(revName)} ON ${alias(revName)}.id = ${alias(`v${relName}`)}.relation_revision_id`,
      )
      whereParts.push(sql`${alias(revName)}.definition_id IN (${idList(typeIds)})`)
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
    if (projection.kind === 'role' || projection.kind === 'period') {
      useTerm(projection.relation)
    } else if (projection.kind === 'property') useTerm(projection.subject)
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
    } else if (projection.kind === 'role' || projection.kind === 'period') {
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
