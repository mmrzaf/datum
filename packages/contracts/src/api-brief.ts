import { z } from 'zod'
import type { EvidenceView } from './api-object'
import type { CommitmentRow, FinancialSummaryRow, TaskRow } from './api-system'
import type { Validity } from './temporal'
import type { Value } from './value'

/** One thing that is due, waiting, recent or worth reopening in a brief. */
export interface BriefItem {
  kind:
    | 'task'
    | 'commitment'
    | 'obligation'
    | 'proposal'
    | 'question'
    | 'conflict'
    | 'identity'
    | 'source'
  id: string
  label: string
  detail: string
  date: string | null
  overdue: boolean
  objectId?: string
  sourceId?: string
}

export interface ResurfacingItem {
  kind: 'source' | 'commitment' | 'question' | 'proposal' | 'identity'
  id: string
  label: string
  detail: string
  ageDays: number
  objectId?: string
  sourceId?: string
}

export type BriefWindow = 'day' | 'week'

export interface BriefResponse {
  generatedAt: string
  window: BriefWindow
  range: { from: string; to: string }
  headline: string
  counts: {
    due: number
    overdue: number
    openTasks: number
    openCommitments: number
    openObligations: number
    waitingDecisions: number
    openQuestions: number
    conflicts: number
    unclassified: number
    recentCaptures: number
    resurfacing: number
  }
  due: BriefItem[]
  waiting: BriefItem[]
  recent: BriefItem[]
  resurfacing: ResurfacingItem[]
}

export const briefQuerySchema = z.object({
  window: z.enum(['day', 'week']).default('day'),
})

export type BriefQuery = z.infer<typeof briefQuerySchema>

export interface DossierSource {
  id: string
  title: string
  /** When the note was written, which for an imported note is earlier than when it was stored. */
  createdAt: string
  excerpt: string
}

/** Open commitments, money and recent sources for one identity. */
export interface ObjectDossier {
  commitments: CommitmentRow[]
  obligations: FinancialSummaryRow[]
  tasks: TaskRow[]
  recentSources: DossierSource[]
}

export interface ProvenanceRevision {
  revision: number
  status: string
  basis: string
  modality: string
  polarity: string
  validity: Validity
  assertedBy?: { id: string; label: string }
  recordedAt: string
  evidence: EvidenceView[]
}

export interface ProvenanceConflict {
  assertionId: string
  revision: number
  statement: string
  display: string
  status: string
  modality: string
}

/** Why one claim exists, what supports it and what disagrees with it. */
export interface ProvenanceView {
  assertionId: string
  statement: string
  propositionKind: string
  propertyKey?: string
  propertyLabel?: string
  value?: Value
  display: string
  subject?: { id: string; label: string }
  currentRevision: number
  revisions: ProvenanceRevision[]
  conflicts: ProvenanceConflict[]
}

export interface CalendarFeedToken {
  id: string
  token: string
  url: string
  createdAt: string
}
