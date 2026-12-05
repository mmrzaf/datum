import { z } from 'zod'
import { epistemicBasisSchema, modalitySchema, polaritySchema } from './epistemic.js'
import { definitionKeySchema, varNameSchema } from './ids.js'
import { definitionKindSchema } from './ontology.js'
import { validitySchema } from './temporal.js'
import { valueSchema } from './value.js'

/**
 * The extraction contract is deliberately friendlier than the canonical command
 * union: a local model works with temporary identifiers and quotes, while the
 * application resolves identities, computes source offsets and validates every
 * definition before anything can be integrated.
 */
export const extractionRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('temp'), id: varNameSchema }),
  z.object({ kind: z.literal('existing'), id: z.uuid() }),
  z.object({ kind: z.literal('me') }),
])
export type ExtractionRef = z.infer<typeof extractionRefSchema>

export const extractionValueSchema = z.union([
  valueSchema,
  z.object({ kind: z.literal('tempReference'), id: varNameSchema }),
])
export type ExtractionValue = z.infer<typeof extractionValueSchema>

export const quoteEvidenceSchema = z.object({
  quote: z.string().min(1).max(2_000),
  relation: z.enum(['supports', 'contradicts', 'qualifies']).default('supports'),
  /** Optional absolute code-point span, filled by a narrative segment reader. */
  start: z.number().int().nonnegative().optional(),
  end: z.number().int().nonnegative().optional(),
})
export type QuoteEvidence = z.infer<typeof quoteEvidenceSchema>

const qualifiers = {
  basis: epistemicBasisSchema.default('reported'),
  modality: modalitySchema.default('actual'),
  polarity: polaritySchema.default('positive'),
  validity: validitySchema.optional(),
  assertedBy: extractionRefSchema.optional(),
  context: extractionRefSchema.optional(),
  confidence: z.number().min(0).max(1).optional(),
  evidence: z.array(quoteEvidenceSchema).max(20).default([]),
}

export const extractedEntitySchema = z.object({
  tempId: varNameSchema,
  label: z.string().trim().min(1).max(300),
  types: z.array(definitionKeySchema).max(8).default([]),
  existingId: z.uuid().optional(),
  aliases: z.array(z.string().trim().min(1).max(300)).max(10).optional(),
  description: z.string().max(5_000).optional(),
  /** A verbatim quote that establishes a reference to an established identity. */
  identityEvidence: z.string().max(2_000).optional(),
  identityReason: z.string().max(500).optional(),
  confidence: z.number().min(0).max(1).optional(),
})
export type ExtractedEntity = z.infer<typeof extractedEntitySchema>

export const extractedRelationSchema = z.object({
  type: definitionKeySchema,
  roles: z.record(
    z.string().regex(/^[a-z][a-zA-Z0-9_]*$/),
    z.union([extractionRefSchema, z.object({ value: extractionValueSchema })]),
  ),
  properties: z
    .array(z.object({ property: definitionKeySchema, value: extractionValueSchema }))
    .max(30)
    .default([]),
  ...qualifiers,
})
export type ExtractedRelation = z.infer<typeof extractedRelationSchema>

export const extractedClaimSchema = z.object({
  subject: extractionRefSchema,
  property: definitionKeySchema,
  value: extractionValueSchema,
  ...qualifiers,
})
export type ExtractedClaim = z.infer<typeof extractedClaimSchema>

export const unresolvedMentionSchema = z.object({
  mention: z.string().min(1).max(500),
  reason: z.string().max(1_000),
  candidateIds: z.array(z.uuid()).max(10).optional(),
})
export type UnresolvedMention = z.infer<typeof unresolvedMentionSchema>

export const suggestedDefinitionSchema = z.object({
  key: definitionKeySchema,
  kind: definitionKindSchema,
  label: z.string().trim().min(1).max(200),
  description: z.string().max(5_000),
  parentKeys: z.array(definitionKeySchema).max(10).optional(),
  valueKinds: z.array(z.string()).max(10).optional(),
  rationale: z.string().max(2_000).optional(),
})
export type SuggestedDefinition = z.infer<typeof suggestedDefinitionSchema>

/**
 * A clarification is a short, consequential question from interpretation. It is
 * optional by design: the source is already durable, and unanswered questions
 * never prevent later information from being recorded.
 */
export const clarificationSuggestionSchema = z.object({
  question: z.string().trim().min(3).max(300),
  rationale: z.string().trim().max(500).optional(),
  candidates: z.array(z.string().trim().min(1).max(200)).max(6).default([]),
})
export type ClarificationSuggestion = z.infer<typeof clarificationSuggestionSchema>

export const extractionResultSchema = z.object({
  summary: z.string().max(2_000).default(''),
  entities: z.array(extractedEntitySchema).max(200).default([]),
  relations: z.array(extractedRelationSchema).max(200).default([]),
  claims: z.array(extractedClaimSchema).max(500).default([]),
  unresolved: z.array(unresolvedMentionSchema).max(100).default([]),
  suggestedDefinitions: z.array(suggestedDefinitionSchema).max(30).default([]),
  clarifications: z.array(clarificationSuggestionSchema).max(3).default([]),
  warnings: z.array(z.string().max(1_000)).max(60).default([]),
})
export type ExtractionResult = z.infer<typeof extractionResultSchema>

export const extractionModelOutputSchema = extractionResultSchema

export interface ExtractionDiagnostic {
  code: string
  message: string
  item?: string
}

/**
 * Diagnostics that must be fixed before a proposal can become canonical data.
 * Other diagnostics and review reasons stay visible but do not block approval.
 */
const BLOCKING_DIAGNOSTICS = new Set([
  'DUPLICATE_TEMP_ID',
  'EVIDENCE_NOT_FOUND',
  'INVALID_ROLE_PARTICIPANT',
  'INVALID_ROLE_VALUE',
  'INVALID_VALUE_KIND',
  'ROLE_TYPE_MISMATCH',
])

export function isBlockingDiagnostic(code: string): boolean {
  return (
    BLOCKING_DIAGNOSTICS.has(code) || code.startsWith('UNKNOWN_') || code.startsWith('UNRESOLVED_')
  )
}

export interface ExtractionReview {
  requiresReview: boolean
  reasons: string[]
  diagnostics: ExtractionDiagnostic[]
}

export interface ProposedEntitySummary {
  tempId: string
  label: string
  typeLabels: string[]
  existingId?: string
  isNew: boolean
}

export interface ProposalPreview {
  summary: string
  entities: ProposedEntitySummary[]
  relationCount: number
  claimCount: number
  unresolved: number
  warnings: string[]
  suggestedDefinitions: SuggestedDefinition[]
  review: ExtractionReview
}
