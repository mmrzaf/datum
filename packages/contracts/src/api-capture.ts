import { z } from 'zod'

/** Captures at least this long are read in sections instead of in one pass. */
export const LONG_TEXT_CHARACTERS = 30_000

export const captureRequestSchema = z.object({
  text: z.string().min(1).max(1_000_000),
  title: z.string().max(300).optional(),
  sourceKind: z.enum(['capture', 'observation', 'import', 'document']).default('capture'),
  clientTimezone: z.string().max(64).optional(),
  locale: z.string().max(20).optional(),
  interpret: z.boolean().default(true),
  /** When the owner wrote it, if earlier than now: an offline capture or a dated import. */
  recordedAt: z.iso.datetime({ offset: true }).optional(),
  attachmentIds: z.array(z.uuid()).max(20).optional(),
  threadId: z.uuid().optional(),
  contextObjectIds: z.array(z.uuid()).max(20).optional(),
})

export type CaptureRequest = z.infer<typeof captureRequestSchema>

export interface CaptureResponse {
  sourceId: string
  sourceRevisionId: string
  changesetId: string
  threadId: string | null
  attemptId?: string
  foundationRunId?: string
  interpretation: 'queued' | 'disabled' | 'none' | 'foundation'
  notice?: string
}

export interface InterpretationAttemptSummary {
  id: string
  sourceId: string
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'
  provider: string | null
  model: string | null
  startedAt: string | null
  completedAt: string | null
  errorCode: string | null
  errorMessage: string | null
  proposalId: string | null
}

export interface ProposalSummary {
  id: string
  sourceId: string
  sourceTitle: string
  status: 'pending' | 'approved' | 'rejected' | 'superseded'
  summary: string
  entityCount: number
  relationCount: number
  claimCount: number
  /** Changes to connections already on record: an end or corrected dates. */
  updateCount: number
  unresolvedCount: number
  requiresReview: boolean
  reviewReasons: string[]
  createdAt: string
  reviewedAt: string | null
  autoApplied?: {
    entities: number
    relations: number
    claims: number
    updates: number
  }
  ingestionRunId?: string
}

export interface ClarificationView {
  id: string
  sourceId: string
  sourceTitle: string
  sourceExcerpt: string
  question: string
  rationale: string | null
  candidates: string[]
  status: 'open' | 'answered' | 'skipped' | 'superseded'
  answer: string | null
  answerSourceId: string | null
  createdAt: string
  answeredAt: string | null
}

export const clarificationAnswerSchema = z.object({
  answer: z.string().trim().min(1).max(10_000),
})

export type ClarificationAnswerRequest = z.infer<typeof clarificationAnswerSchema>

/**
 * A trail entry is one durable capture plus the state of its later
 * interpretation. It deliberately separates what was stored from what the model
 * or the owner has since made of it.
 */
export interface TrailEntry {
  source: {
    id: string
    title: string
    excerpt: string
    createdAt: string
    threadId: string | null
    threadSize: number
    contextObjectIds: string[]
  }
  /** `waiting`: to be read as soon as the model, which is out, is back. */
  state: 'saved' | 'reading' | 'waiting' | 'failed' | 'understood' | 'review' | 'clarify' | 'quiet'
  attempt: {
    id: string
    status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'
    errorMessage: string | null
    proposalId: string | null
  } | null
  proposal: {
    id: string
    status: 'pending' | 'approved' | 'rejected' | 'superseded'
    summary: string
    entityCount: number
    relationCount: number
    claimCount: number
    updateCount: number
    unresolvedCount: number
    requiresReview: boolean
    reviewReasons: string[]
    warningCount: number
    autoApplied: { entities: number; relations: number; claims: number; updates: number } | null
  } | null
  clarifications: ClarificationView[]
  /** The people and things this note added something about, for naming what was understood. */
  touched: Array<{ id: string; label: string }>
  /** What this note settled or dated: a promise done, money paid, something due another day. */
  outcomes: NoteOutcome[]
}

export interface NoteOutcome {
  kind: 'done' | 'paid' | 'dropped' | 'due'
  /** For `due`: the day, as precise as it was given. */
  date: string | null
}

export const trailQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(60).default(24),
  /** The last note of the page before, for the ones written earlier. */
  before: z.uuid().optional(),
})

export interface TrailResponse {
  entries: TrailEntry[]
  /** Something was said just now that may still become a note. */
  more: boolean
  counts: {
    openClarifications: number
    reading: number
    failed: number
  }
}
