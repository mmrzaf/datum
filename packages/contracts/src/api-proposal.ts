import { z } from 'zod'
import type { ProposalSummary } from './api-capture'
import {
  type ExtractedUpdate,
  type ExtractionResult,
  extractionResultSchema,
  type SuggestedDefinition,
} from './extraction'

export const proposalReviseRequestSchema = z.object({
  instruction: z.string().trim().min(1).max(4_000),
})

export type ProposalReviseRequest = z.infer<typeof proposalReviseRequestSchema>

export const proposalUpdateRequestSchema = z.object({
  extraction: extractionResultSchema,
  note: z.string().max(2_000).optional(),
})

export type ProposalUpdateRequest = z.infer<typeof proposalUpdateRequestSchema>

export interface ProposalDetail extends ProposalSummary {
  extraction: ExtractionResult
  edited: boolean
  preview: {
    entities: Array<{
      tempId: string
      label: string
      typeLabels: string[]
      existingId?: string
      isNew: boolean
    }>
    relations: Array<{
      typeKey: string
      typeLabel: string
      roles: Array<{ role: string; label: string }>
    }>
    claims: Array<{ subjectLabel: string; propertyLabel: string; valueLabel: string }>
    /** Changes to connections already on record, as the owner reads them. */
    updates: Array<{
      change: ExtractedUpdate['change']
      connectionLabel: string
      fromLabel?: string
      toLabel?: string
      amountLabel?: string
      quote?: string
    }>
    suggestedDefinitions: SuggestedDefinition[]
    warnings: string[]
  }
  diagnostics: Array<{ code: string; message: string; item?: string }>
}
