import type {
  GraphResponse,
  ObjectRef,
  QueryResult,
  SavedQueryView,
  TimelineResponse,
} from '@datum/contracts'
import { semanticQuerySchema, timelineScopeSchema } from '@datum/contracts'
import { buildTimeline, traverseGraph } from '@datum/query'
import type { ServiceContext } from './context'
import { runSemanticQuery, type SemanticCandidateProvider } from './query-service'

export interface SavedViewLimits {
  graphNodes: number
  statementTimeoutMs: number
  maxRows: number
}

export interface SavedViewRun {
  kind: 'query' | 'graph' | 'timeline'
  result?: QueryResult
  query: QueryResult
  graph?: GraphResponse
  timeline?: TimelineResponse
  warnings: Array<{ code: string; message: string }>
}

type TimelineMode = 'occurrence' | 'validity' | 'recorded' | 'target'

function objectRefs(result: QueryResult): ObjectRef[] {
  const seen = new Map<string, ObjectRef>()
  for (const row of result.data) {
    for (const value of Object.values(row)) {
      if (
        value &&
        typeof value === 'object' &&
        'id' in value &&
        'kind' in value &&
        typeof (value as ObjectRef).id === 'string'
      ) {
        const ref = value as ObjectRef
        if (ref.kind === 'entity' || ref.kind === 'relation') seen.set(ref.id, ref)
      }
    }
    for (const ref of Object.values(result.objects)) {
      if (ref.kind === 'entity' || ref.kind === 'relation') seen.set(ref.id, ref)
    }
  }
  return [...seen.values()]
}

/**
 * Run a saved view through exactly the same query service as HTTP, SDK and Ask.
 * Graph and timeline presentations are projections of the returned rows; they
 * never widen the result set and an empty result stays empty.
 */
export async function runSavedView(
  context: ServiceContext,
  view: SavedQueryView,
  options: { semantic?: SemanticCandidateProvider; limits: SavedViewLimits },
): Promise<SavedViewRun> {
  const query = semanticQuerySchema.parse(view.query)
  const result = await runSemanticQuery({
    context,
    query,
    ...(options.semantic ? { semantic: options.semantic } : {}),
    statementTimeoutMs: options.limits.statementTimeoutMs,
    maxRows: options.limits.maxRows,
  })
  const warnings = [...result.warnings]
  if (result.metadata.hasMore) {
    warnings.push({
      code: 'VIEW_FIRST_PAGE',
      message:
        'This presentation uses the first page of the saved query. More rows exist; refine the query or use the table result cursor.',
    })
  }
  const refs = objectRefs(result)
  if (view.presentation.type === 'graph') {
    const graphScope = query.scope
    const focus = refs.slice(0, 50).map((ref) => ref.id)
    if (refs.length > focus.length) {
      warnings.push({
        code: 'GRAPH_FOCUS_TRUNCATED',
        message: `The graph presentation can focus on ${focus.length} objects; ${refs.length - focus.length} further returned objects were not used as focus.`,
      })
    }
    if (focus.length === 0) {
      return {
        kind: 'graph',
        query: result,
        graph: emptyGraph(graphScope),
        warnings: [
          ...warnings,
          {
            code: 'GRAPH_EMPTY_RESULT',
            message: 'The saved query returned no entity or relation objects to graph.',
          },
        ],
      }
    }
    const graph = await traverseGraph(
      {
        db: context.db,
        ownerEntityId: context.ownerEntityId,
        timezone: context.timezone,
        locale: context.locale,
        baseCurrency: context.baseCurrency,
      },
      {
        from: focus,
        depth: 1,
        ...(graphScope ? { scope: graphScope } : {}),
        limits: { nodes: options.limits.graphNodes, relations: 240 },
      },
    )
    return { kind: 'graph', query: result, graph, warnings: [...warnings, ...graph.warnings] }
  }
  if (view.presentation.type === 'timeline') {
    if (refs.length === 0) {
      return {
        kind: 'timeline',
        query: result,
        timeline: emptyTimeline(
          (view.presentation.timelineMode as TimelineMode) ?? 'occurrence',
          query.scope,
        ),
        warnings: [
          ...warnings,
          {
            code: 'TIMELINE_EMPTY_RESULT',
            message:
              'The saved query returned no entity or relation objects to place on a timeline.',
          },
        ],
      }
    }
    const scope = query.scope
      ? timelineScopeSchema.parse({
          ...(query.scope.knownAt ? { knownAt: query.scope.knownAt } : {}),
          assertions: query.scope.assertions,
          ...(query.scope.includeRetracted !== undefined
            ? { includeRetracted: query.scope.includeRetracted }
            : {}),
          modality: query.scope.modality,
          includeUnknownValidity: query.scope.includeUnknownValidity,
          includeNegative: query.scope.includeNegative,
          perspective: query.scope.perspective,
        })
      : undefined
    const timeline = await buildTimeline(
      {
        db: context.db,
        ownerEntityId: context.ownerEntityId,
        timezone: context.timezone,
        locale: context.locale,
        baseCurrency: context.baseCurrency,
      },
      {
        mode: (view.presentation.timelineMode as TimelineMode) ?? 'occurrence',
        objectIds: refs.map((ref) => ref.id),
        limit: 200,
        ...(query.scope?.validAt
          ? { from: query.scope.validAt, to: query.scope.validAt }
          : {
              ...(query.scope?.validFrom ? { from: query.scope.validFrom } : {}),
              ...(query.scope?.validTo ? { to: query.scope.validTo } : {}),
            }),
        ...(scope ? { scope } : {}),
      },
    )
    return { kind: 'timeline', query: result, timeline, warnings }
  }
  return { kind: 'query', query: result, result, warnings }
}

function emptyGraph(scope: import('@datum/contracts').QueryScope | undefined): GraphResponse {
  return {
    nodes: [],
    edges: [],
    focus: [],
    truncated: false,
    limits: { nodes: 0, relations: 0 },
    depth: 1,
    scope: {
      validFrom: '',
      validTo: '',
      knownAtSeq: 0,
      knownAt: '',
      current: true,
      assertions: scope?.assertions ?? 'accepted',
      includeRetracted: scope?.includeRetracted ?? false,
      modality:
        scope?.modality === 'any'
          ? 'any'
          : Array.isArray(scope?.modality)
            ? scope.modality
            : ['actual'],
      includeUnknownValidity: scope?.includeUnknownValidity ?? true,
      includeNegative: scope?.includeNegative ?? false,
      perspective: scope?.perspective ?? 'owner',
    },
    incompleteRelations: [],
    warnings: [],
  }
}

function emptyTimeline(
  mode: TimelineMode,
  scope: import('@datum/contracts').QueryScope | undefined,
): TimelineResponse {
  const today = new Date().toISOString().slice(0, 10)
  return {
    items: [],
    truncated: false,
    mode,
    range: { from: today, to: today },
    scope: {
      knownAtSeq: 0,
      knownAt: '',
      current: true,
      assertions: scope?.assertions ?? 'accepted',
      includeRetracted: scope?.includeRetracted ?? false,
      modality:
        scope?.modality === 'any'
          ? 'any'
          : Array.isArray(scope?.modality)
            ? scope.modality
            : ['actual'],
      includeUnknownValidity: scope?.includeUnknownValidity ?? true,
      includeNegative: scope?.includeNegative ?? false,
      perspective: scope?.perspective ?? 'owner',
    },
    warnings: [],
  }
}
