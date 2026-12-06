import { z } from 'zod'
import type { GraphResponse, TimelineResponse } from './api-browse'
import { definitionKindSchema, definitionStatusSchema } from './ontology'
import { type QueryResult, type SemanticQuery, semanticQuerySchema } from './query'

export const savedQueryRequestSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2_000).optional(),
  query: semanticQuerySchema,
  presentation: z
    .object({
      type: z.enum(['table', 'list', 'graph', 'timeline']).default('table'),
      timelineMode: z.enum(['occurrence', 'validity', 'recorded', 'target']).optional(),
    })
    .default({ type: 'table' }),
})

export type SavedQueryRequest = z.infer<typeof savedQueryRequestSchema>

export interface SavedQueryView {
  id: string
  name: string
  description: string | null
  query: SemanticQuery
  presentation: {
    type: 'table' | 'list' | 'graph' | 'timeline'
    timelineMode?: 'occurrence' | 'validity' | 'recorded' | 'target'
  }
  createdAt: string
  updatedAt: string
  lastRunAt: string | null
  warnings: string[]
}

export interface SavedViewRun {
  kind: 'query' | 'graph' | 'timeline'
  result?: QueryResult
  query: QueryResult
  graph?: GraphResponse
  timeline?: TimelineResponse
  warnings: Array<{ code: string; message: string }>
}

export const ontologyCreateSchema = z.object({
  definitionKind: definitionKindSchema,
  key: z.string(),
  label: z.string().min(1).max(200),
  description: z.string().max(20_000),
  aliases: z.array(z.string().max(200)).max(30).default([]),
  body: z.unknown(),
  status: definitionStatusSchema.default('active'),
})

export type OntologyCreate = z.infer<typeof ontologyCreateSchema>

export const ontologyReviseSchema = z.object({
  expectedRevision: z.number().int().min(1),
  label: z.string().min(1).max(200),
  description: z.string().max(20_000),
  aliases: z.array(z.string().max(200)).max(30).default([]),
  body: z.unknown(),
  status: definitionStatusSchema,
  note: z.string().min(1).max(2_000),
})

export type OntologyRevise = z.infer<typeof ontologyReviseSchema>
