import { z } from 'zod'
import type { ObjectSummary } from './api-object'
import { valueSchema } from './value'

export interface RelationDedupeReport {
  groups: number
  mergedRelations: number
  skippedGroups: number
  warnings: string[]
}

export interface JobSummary {
  id: string
  kind: string
  dedupeKey: string
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  attempts: number
  maxAttempts: number
  runAfter: string
  errorCode: string | null
  errorMessage: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

export interface SettingsView {
  displayName: string
  username: string
  timezone: string
  locale: string
  baseCurrency: string
  autoIntegrate: boolean
  confidenceThreshold: number
  ownerEntityId: string
  webOrigin: string
}

export const settingsUpdateSchema = z.object({
  displayName: z.string().trim().min(1).max(120).optional(),
  timezone: z.string().min(1).max(64).optional(),
  locale: z.string().min(2).max(20).optional(),
  baseCurrency: z.string().length(3).optional(),
  autoIntegrate: z.boolean().optional(),
  confidenceThreshold: z.number().min(0).max(1).optional(),
})

export type SettingsUpdate = z.infer<typeof settingsUpdateSchema>

export interface ApiErrorBody {
  error: {
    code: string
    message: string
    details?: unknown
    correlationId?: string
  }
}

export interface FinancialSummaryRow {
  obligationId: string
  obligationLabel: string
  creditor: { id?: string; label: string }
  debtor: { id?: string; label: string }
  currency: string
  principal: string | null
  allocated: string
  balance: string | null
  dueDate: string | null
  status: 'open' | 'paid' | 'overpaid' | 'incomplete' | 'conflict' | 'reported_settled'
  issues: string[]
  evidence: Array<{ id: string; excerpt: string; sourceId: string }>
}

export interface FinancialSummary {
  rows: FinancialSummaryRow[]
  totals: Array<{ currency: string; knownBalance: string; obligations: number; incomplete: number }>
  unallocatedPayments: Array<{
    paymentId: string
    amount: string
    currency: string
    paidAt: string | null
    label: string
  }>
  warnings: Array<{ code: string; message: string; count?: number }>
  completeness: 'complete' | 'partial'
}

export interface CommitmentRow {
  commitmentId: string
  label: string
  committer: { id?: string; label: string }
  beneficiary: { id?: string; label: string }
  action: string | null
  dueDate: string | null
  condition: string | null
  status: 'open' | 'done' | 'cancelled'
  overdue: boolean
  incomplete: boolean
  evidence: Array<{ id: string; excerpt: string; sourceId: string }>
}

export interface CommitmentsResponse {
  rows: CommitmentRow[]
  totals: { open: number; overdue: number; incomplete: number }
  warnings: Array<{ code: string; message: string }>
}

export interface TaskRow {
  taskId: string
  label: string
  action: string | null
  dueDate: string | null
  priority: string | null
  status: 'open' | 'done' | 'cancelled'
  overdue: boolean
  incomplete: boolean
}

export interface TasksResponse {
  rows: TaskRow[]
  totals: { open: number; overdue: number; done: number }
}

export const deletionObjectRequestSchema = z.object({
  mode: z.enum(['cascade', 'detach']).default('cascade'),
  confirmDependents: z.boolean().default(false),
  reason: z.string().max(2_000).optional(),
})

export type DeletionObjectRequest = z.infer<typeof deletionObjectRequestSchema>

export const mergePreviewSchema = z.object({
  fromId: z.uuid(),
  intoId: z.uuid(),
})

export type MergePreviewRequest = z.infer<typeof mergePreviewSchema>

export interface MergePreview {
  from: ObjectSummary
  into: ObjectSummary
  counts: {
    assertions: number
    aliases: number
    relationParticipants: number
    perspectives: number
  }
  warnings: string[]
  conflicts: Array<{ property: string; fromValue: string; intoValue: string }>
}

export { valueSchema }
