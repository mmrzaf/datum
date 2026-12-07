import { z } from 'zod'
import type { ClarificationView, ProposalSummary } from './api-capture'
import type { ObjectSummary } from './api-object'
import { definitionKeySchema } from './ids'

/**
 * A roster is the owner's canonical list of identities for a Foundation
 * bootstrap. Entities are created or reused before the narrative is read, so a
 * section reader can attach statements to fixed IDs instead of inventing new
 * identities from prose.
 */
export const foundationRosterEntitySchema = z.object({
  key: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9-]*$/)
    .optional(),
  label: z.string().trim().min(1).max(300),
  types: z.array(definitionKeySchema).min(1).max(8),
  aliases: z.array(z.string().trim().min(1).max(300)).max(10).default([]),
  description: z.string().trim().max(5_000).optional(),
})

export const foundationRosterSchema = z.object({
  version: z.literal(1).default(1),
  entities: z.array(foundationRosterEntitySchema).min(1).max(200),
})

export type FoundationRosterEntity = z.infer<typeof foundationRosterEntitySchema>
export type FoundationRoster = z.infer<typeof foundationRosterSchema>

/**
 * A foundation reading is one large narrative read in bounded segments. The
 * original source is committed before the run starts; progress is a series of
 * durable checkpoints rather than an in-memory job.
 */
export const foundationRequestSchema = z.object({
  text: z.string().min(1).max(1_000_000),
  title: z.string().trim().max(300).optional(),
  contextObjectIds: z.array(z.uuid()).max(20).optional(),
  clientTimezone: z.string().max(64).optional(),
  locale: z.string().max(20).optional(),
  roster: foundationRosterSchema.optional(),
})

export const foundationReprocessRequestSchema = z
  .object({
    roster: foundationRosterSchema.optional(),
  })
  .optional()

export type FoundationRequest = z.infer<typeof foundationRequestSchema>
export type FoundationReprocessRequest = z.infer<typeof foundationReprocessRequestSchema>

export type FoundationStatus =
  | 'queued'
  | 'running'
  | 'waiting_model'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type FoundationStage =
  | 'queued'
  | 'briefing'
  | 'reading'
  | 'reconciling'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface FoundationTimeRange {
  from: string | null
  to: string | null
  approximate: boolean
}

export interface FoundationStats {
  characters: number
  segments: number
  completedSegments: number
  failedSegments: number
  entities: number
  relations: number
  claims: number
  autoApplied: {
    entities: number
    relations: number
    claims: number
  }
  review: {
    entities: number
    relations: number
    claims: number
  }
  unresolved: number
  questions: number
  suggestions: number
  timeRange: FoundationTimeRange | null
}

export interface FoundationBriefSection {
  ordinal: number
  heading: string | null
  characters: number
}

export interface FoundationBrief {
  overview: string
  eras: Array<{ label: string; from: string | null; to: string | null; summary: string }>
  recurringPeople: string[]
  themes: string[]
  cautions: string[]
  source: 'model' | 'structure'
  sections?: FoundationBriefSection[]
}

export interface FoundationSegmentView {
  id: string
  ordinal: number
  heading: string | null
  start: number
  end: number
  characters: number
  status: 'pending' | 'extracting' | 'extracted' | 'completed' | 'failed' | 'cancelled'
  summary: string | null
  error: { code: string; message: string } | null
  startedAt: string | null
  completedAt: string | null
}

export interface FoundationIdentityCandidate {
  label: string
  reason: string
  entities: Array<{
    id: string
    label: string
    typeLabels: string[]
  }>
}

export interface FoundationSynthesis {
  summary: string
  sections: number
  characters: number
  truncated: boolean
}

export interface FoundationReconciliation {
  identityCandidates: FoundationIdentityCandidate[]
  conflictCount: number
  duplicateClaims: number
  duplicateRelations: number
  notes: string[]
  synthesis?: FoundationSynthesis | null
}

export interface FoundationRunSummary {
  id: string
  sourceId: string
  sourceTitle: string
  sourceExcerpt: string
  threadId: string | null
  title: string
  status: FoundationStatus
  stage: FoundationStage
  generation: number
  previousRunId: string | null
  provider: string | null
  model: string | null
  createdAt: string
  updatedAt: string
  startedAt: string | null
  completedAt: string | null
  cancelledAt: string | null
  progress: {
    total: number
    completed: number
    failed: number
    percent: number
  }
  stats: FoundationStats
  error: { code: string; message: string } | null
}

export interface FoundationRunDetail extends FoundationRunSummary {
  brief: FoundationBrief | null
  reconciliation: FoundationReconciliation | null
  segments: FoundationSegmentView[]
  proposals: ProposalSummary[]
  clarifications: ClarificationView[]
  importedEntities: ObjectSummary[]
}

export interface FoundationResponse {
  sourceId: string
  sourceRevisionId: string
  threadId: string | null
  runId: string
  status: FoundationStatus
  segments: number
}

export interface FoundationRunListResponse {
  runs: FoundationRunSummary[]
}
