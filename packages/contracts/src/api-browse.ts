import { z } from 'zod'
import type { ObjectSummary } from './api-object'
import type { PossibleConnection } from './api-review'
import { queryScopeSchema } from './epistemic'
import type { DefinitionKind } from './ontology'
import { type QueryResult, semanticQuerySchema } from './query'

export interface BrowseType {
  key: string
  id: string
  label: string
  description: string
  kind: DefinitionKind
  count: number
}

export interface BrowseResponse {
  types: BrowseType[]
  uncategorizedEntities: number
  totals: {
    entities: number
    relations: number
    definitions: number
    sources: number
    assertions: number
  }
}

export const queryRequestSchema = z.object({
  query: semanticQuerySchema,
})

export type QueryRequest = z.infer<typeof queryRequestSchema>

export type QueryResponse = QueryResult

export const searchRequestSchema = z.object({
  query: z.string().min(1).max(500),
  mode: z.enum(['lexical', 'semantic', 'hybrid']).default('hybrid'),
  types: z.array(z.string()).max(30).optional(),
  kinds: z
    .array(z.enum(['entity', 'source', 'definition']))
    .max(3)
    .optional(),
  limit: z.number().int().min(1).max(100).default(30),
})

export type SearchRequest = z.input<typeof searchRequestSchema>

export interface SearchHit {
  id: string
  kind: 'entity' | 'source' | 'definition'
  label: string
  subtitle: string
  typeKeys: string[]
  snippet: string
  score: number
  matchedFields: string[]
  sourceId?: string
  semantic: boolean
}

export interface SearchResponse {
  hits: SearchHit[]
  metadata: {
    mode: string
    semanticUsed: boolean
    candidates: number
    truncated: boolean
    indexFreshness: 'current' | 'stale' | 'unavailable'
    executionMs: number
  }
  warnings: Array<{ code: string; message: string }>
}

export const graphRequestSchema = z.object({
  from: z.array(z.uuid()).min(1).max(50),
  depth: z.number().int().min(1).max(5).default(1),
  relationTypes: z.array(z.string()).max(40).optional(),
  scope: queryScopeSchema.optional(),
  limits: z
    .object({
      nodes: z.number().int().min(1).max(300).default(120),
      relations: z.number().int().min(1).max(500).default(240),
    })
    .optional(),
})

export type GraphRequest = z.input<typeof graphRequestSchema>

export interface GraphNode {
  id: string
  kind: 'entity' | 'relation' | 'assertion' | 'definition' | 'source' | 'proposition'
  label: string
  typeKeys: string[]
  typeLabels: string[]
  relationTypeKey?: string
  /**
   * How the owner holds a connection: in their own words, on someone else's word, worked out by
   * Datum and confirmed, or only someone else's claim (shown when the scope includes everyone).
   */
  held?: ConnectionHolding
  /** For a relation: its roles can be read in either order, so neither party's role is special. */
  symmetric?: boolean
  /**
   * For a relation: between people as people (family, a manager, someone known), because at least
   * two of its roles accept only people. Says how someone stands to the owner; a payment does not.
   */
  interpersonal?: boolean
  /** For an entity: what it is at root, from the type hierarchy (a meeting is an event). */
  nature?: EntityNature
  /** For an entity: how many of the owner's notes say something about it, within the scope. */
  mentions?: number
  /** For an entity: when the latest of those notes was recorded. */
  lastMentioned?: string
  isFocus: boolean
  degree: number
}

export type ConnectionHolding = 'own' | 'told' | 'inferred' | 'theirs'

/**
 * The root kinds the graph tells apart. People are the actors; organizations, events, projects
 * and places are the settings that bring them together; ideas, tasks and things are subject matter.
 */
export const ENTITY_NATURES = [
  'person',
  'organization',
  'event',
  'project',
  'place',
  'idea',
  'task',
  'thing',
] as const
export type EntityNature = (typeof ENTITY_NATURES)[number]

export interface GraphEdge {
  id: string
  from: string
  to: string
  relationId: string
  roleKey: string
  roleLabel: string
}

export interface GraphResponse {
  nodes: GraphNode[]
  edges: GraphEdge[]
  focus: string[]
  truncated: boolean
  truncationReason?: string
  limits: { nodes: number; relations: number }
  depth: number
  scope: {
    validFrom: string
    validTo: string
    knownAtSeq: number
    knownAt: string
    current: boolean
    assertions: string
    includeRetracted: boolean
    modality: string[] | 'any'
    includeUnknownValidity: boolean
    includeNegative: boolean
    perspective: 'owner' | 'everyone'
  }
  incompleteRelations: Array<{ relationId: string; missingRoles: string[] }>
  warnings: Array<{ code: string; message: string }>
}

/** The graph as the app draws it: what is known, and what Datum works out among the same items. */
export interface GraphViewResponse extends GraphResponse {
  possible: PossibleConnection[]
}

export const timelineScopeSchema = queryScopeSchema.pick({
  knownAt: true,
  assertions: true,
  includeRetracted: true,
  modality: true,
  includeUnknownValidity: true,
  includeNegative: true,
})

export const timelineRequestSchema = z.object({
  mode: z.enum(['occurrence', 'validity', 'recorded', 'target']).default('occurrence'),
  from: z.string().optional(),
  to: z.string().optional(),
  typeKeys: z.array(z.string()).max(40).optional(),
  objectIds: z.array(z.uuid()).max(500).optional(),
  limit: z.number().int().min(1).max(500).default(100),
  scope: timelineScopeSchema.optional(),
})

export type TimelineRequest = z.input<typeof timelineRequestSchema>

export interface TimelineItem {
  id: string
  object: ObjectSummary
  date: string
  endDate?: string
  precision: string
  approximate: boolean
  mode: string
  title: string
  detail?: string
  basis?: string
  status?: string
}

export interface TimelineResponse {
  items: TimelineItem[]
  truncated: boolean
  mode: string
  range: { from: string; to: string }
  scope: {
    knownAtSeq: number
    knownAt: string
    current: boolean
    assertions: string
    includeRetracted: boolean
    modality: string[] | 'any'
    includeUnknownValidity: boolean
    includeNegative: boolean
    perspective: 'owner' | 'everyone'
  }
  warnings: Array<{ code: string; message: string }>
}
