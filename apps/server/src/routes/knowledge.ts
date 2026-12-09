import {
  createSavedQuery,
  deleteSavedQuery,
  getObjectDetail,
  getSavedQuery,
  listDefinitions,
  listSavedQueries,
  runSavedView,
  runSemanticQuery,
  type ServiceContext,
  touchSavedQuery,
  updateSavedQuery,
} from '@datum/application'
import {
  type BrowseResponse,
  type BrowseType,
  DatumError,
  type GraphViewResponse,
  graphRequestSchema,
  queryRequestSchema,
  type SearchResponse,
  savedQueryRequestSchema,
  searchRequestSchema,
  semanticQueryJsonSchema,
  timelineRequestSchema,
} from '@datum/contracts'
import { loadCatalog } from '@datum/database'
import {
  hybridSearch,
  possibleConnectionsAmong,
  semanticCandidateProvider,
  semanticSearch,
} from '@datum/intelligence'
import {
  buildTimeline,
  type GraphContext,
  type QueryContext,
  searchKnowledge,
  traverseGraph,
} from '@datum/query'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { parseBody, requireAuth, requireWrite } from '../http'
import type { ServerServices } from '../service-context'
import { loadServiceContext } from '../service-context'

function queryContext(context: ServiceContext): QueryContext {
  return {
    db: context.db,
    ownerEntityId: context.ownerEntityId,
    timezone: context.timezone,
    locale: context.locale,
    baseCurrency: context.baseCurrency,
  }
}

function graphContext(context: ServiceContext): GraphContext {
  return queryContext(context)
}

export function registerKnowledgeRoutes(app: FastifyInstance, services: ServerServices): void {
  app.get('/api/objects/:id', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const detail = await getObjectDetail(context, params.id)
    if (!detail) throw new DatumError('NOT_FOUND', 'Object not found')
    return detail
  })

  app.get('/api/browse', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const definitions = await listDefinitions(context.db)
    const classificationCounts = await sql<{ definition_id: string; count: string }>`
      SELECT p.definition_id, count(DISTINCT p.subject_id)::text AS count
        FROM propositions p
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
       WHERE p.kind = 'classification' AND ar.status = 'accepted' AND ar.polarity = 'positive'
       GROUP BY p.definition_id
    `.execute(context.db)
    const relationCounts = await sql<{ definition_id: string; count: string }>`
      SELECT definition_id, count(*)::text AS count FROM relations GROUP BY definition_id
    `.execute(context.db)
    const classificationMap = new Map(
      classificationCounts.rows.map((row) => [row.definition_id, Number(row.count)]),
    )
    const relationMap = new Map(
      relationCounts.rows.map((row) => [row.definition_id, Number(row.count)]),
    )
    const types: BrowseType[] = definitions
      .filter(
        (definition) => definition.kind === 'entity_type' || definition.kind === 'relation_type',
      )
      .map((definition) => ({
        key: definition.key,
        id: definition.id,
        label: definition.label,
        description: definition.description,
        kind: definition.kind,
        count:
          definition.kind === 'entity_type'
            ? (classificationMap.get(definition.id) ?? 0)
            : (relationMap.get(definition.id) ?? 0),
      }))
    const uncategorized = await sql<{ count: string }>`
      SELECT count(*)::text AS count FROM entities e
       WHERE NOT EXISTS (
         SELECT 1 FROM propositions p
           JOIN assertions a ON a.current_proposition_id = p.id
           JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
          WHERE p.kind = 'classification' AND p.subject_id = e.id
            AND ar.status = 'accepted' AND ar.polarity = 'positive'
       )
       AND NOT EXISTS (
         SELECT 1 FROM identity_mappings m
          WHERE m.from_entity_id = e.id AND m.reverted_at IS NULL
       )
    `.execute(context.db)
    const totals = await sql<{
      entities: string
      relations: string
      definitions: string
      sources: string
      assertions: string
    }>`
      SELECT (SELECT count(*)::text FROM entities) AS entities,
             (SELECT count(*)::text FROM relations) AS relations,
             (SELECT count(*)::text FROM definitions) AS definitions,
             (SELECT count(*)::text FROM sources) AS sources,
             (SELECT count(*)::text FROM assertions) AS assertions
    `.execute(context.db)
    const counts = totals.rows[0]
    return {
      types,
      uncategorizedEntities: Number(uncategorized.rows[0]?.count ?? '0'),
      totals: {
        entities: Number(counts?.entities ?? '0'),
        relations: Number(counts?.relations ?? '0'),
        definitions: Number(counts?.definitions ?? '0'),
        sources: Number(counts?.sources ?? '0'),
        assertions: Number(counts?.assertions ?? '0'),
      },
    } satisfies BrowseResponse
  })

  app.post('/api/query', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const body = parseBody(queryRequestSchema, request)
    return runSemanticQuery({
      context,
      query: body.query,
      semantic: semanticCandidateProvider(context, services.provider),
      statementTimeoutMs: services.config.queryTimeoutMs,
      maxRows: services.config.queryMaxRows,
    })
  })

  app.get('/api/query/schema', async (request) => {
    requireAuth(request)
    return semanticQueryJsonSchema()
  })

  app.post('/api/search', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const body = parseBody(searchRequestSchema, request)
    let result: SearchResponse
    if (body.mode === 'lexical') {
      result = await searchKnowledge(context.db, {
        query: body.query,
        mode: 'lexical',
        limit: body.limit,
        ...(body.kinds ? { kinds: body.kinds } : {}),
      })
    } else if (body.mode === 'semantic') {
      if (!services.provider?.embeddingModel) {
        result = await searchKnowledge(context.db, {
          query: body.query,
          mode: 'lexical',
          limit: body.limit,
          ...(body.kinds ? { kinds: body.kinds } : {}),
        })
        result.warnings.push({
          code: 'SEMANTIC_UNAVAILABLE',
          message: 'No embedding model is configured; lexical search results are shown instead.',
        })
      } else {
        const started = performance.now()
        const semantic = await semanticSearch(context, services.provider, body.query, {
          limit: body.limit,
          ...(body.kinds ? { kinds: body.kinds } : {}),
        })
        result = {
          hits: semantic.hits,
          metadata: {
            mode: 'semantic',
            semanticUsed: true,
            candidates: semantic.hits.length,
            truncated: semantic.hits.length >= body.limit,
            indexFreshness: 'current' as const,
            executionMs: Math.round(performance.now() - started),
          },
          warnings: semantic.warning
            ? [{ code: 'SEMANTIC_UNAVAILABLE', message: semantic.warning }]
            : [],
        }
      }
    } else {
      result = await hybridSearch(context, services.provider, {
        query: body.query,
        limit: body.limit,
        ...(body.kinds ? { kinds: body.kinds } : {}),
      })
    }
    if (body.types?.length) {
      const catalog = await loadCatalog(context.db)
      const allowed = new Set<string>()
      for (const key of body.types) {
        if (!catalog.byKey.has(key)) continue
        for (const descendant of catalog.subtypeKeysIncluding(key)) allowed.add(descendant)
      }
      result.hits = result.hits.filter(
        (hit) => hit.kind !== 'entity' || hit.typeKeys.some((key) => allowed.has(key)),
      )
    }
    return result
  })

  app.post('/api/graph', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const body = parseBody(graphRequestSchema, request)
    const graph = await traverseGraph(graphContext(context), {
      ...body,
      limits: {
        nodes: Math.min(body.limits?.nodes ?? services.config.graphMaxNodes, 300),
        relations: Math.min(body.limits?.relations ?? 240, 500),
      },
    })
    const entityIds = graph.nodes.filter((node) => node.kind === 'entity').map((node) => node.id)
    const response: GraphViewResponse = {
      ...graph,
      possible: await possibleConnectionsAmong(context.db, context.ownerEntityId, entityIds),
    }
    return response
  })

  app.post('/api/timeline', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const body = parseBody(timelineRequestSchema, request)
    return buildTimeline(queryContext(context), body)
  })

  app.get('/api/views', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    return listSavedQueries(context.db)
  })

  app.post('/api/views', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const body = parseBody(savedQueryRequestSchema, request)
    return createSavedQuery(context.db, body)
  })

  app.get('/api/views/:id', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const view = await getSavedQuery(context.db, params.id)
    if (!view) throw new DatumError('NOT_FOUND', 'Saved view not found')
    return view
  })

  app.put('/api/views/:id', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const body = parseBody(savedQueryRequestSchema, request)
    return updateSavedQuery(context.db, params.id, body)
  })

  app.delete('/api/views/:id', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    await deleteSavedQuery(context.db, params.id)
    return { ok: true }
  })

  app.post('/api/views/:id/run', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const view = await getSavedQuery(context.db, params.id)
    if (!view) throw new DatumError('NOT_FOUND', 'Saved view not found')
    const result = await runSavedView(context, view, {
      semantic: semanticCandidateProvider(context, services.provider),
      limits: {
        graphNodes: services.config.graphMaxNodes,
        statementTimeoutMs: services.config.queryTimeoutMs,
        maxRows: services.config.queryMaxRows,
      },
    })
    await touchSavedQuery(context.db, params.id)
    return result
  })
}
