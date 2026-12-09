import { z } from 'zod'
import { validitySchema } from './temporal'
import { isRealDate } from './value'

export const epistemicBasisSchema = z.enum([
  'observed',
  'stated',
  'reported',
  'inferred',
  'assumed',
  'imported',
  'calculated',
])
export type EpistemicBasis = z.infer<typeof epistemicBasisSchema>

export const assertionStatusSchema = z.enum(['unverified', 'accepted', 'disputed', 'retracted'])
export type AssertionStatus = z.infer<typeof assertionStatusSchema>

export const modalitySchema = z.enum([
  'actual',
  'possible',
  'intended',
  'desired',
  'hypothetical',
  'normative',
  'counterfactual',
])
export type Modality = z.infer<typeof modalitySchema>

export const polaritySchema = z.enum(['positive', 'negative'])
export type Polarity = z.infer<typeof polaritySchema>

export const assertionContextSchema = z.object({
  assertedById: z.uuid().optional(),
  reportedById: z.uuid().optional(),
  basis: epistemicBasisSchema.default('stated'),
  status: assertionStatusSchema.default('accepted'),
  modality: modalitySchema.default('actual'),
  polarity: polaritySchema.default('positive'),
  validity: validitySchema.default({ kind: 'unknown' }),
  contextIds: z.array(z.uuid()).max(20).optional(),
})

export type AssertionContext = z.infer<typeof assertionContextSchema>

export const evidenceInputSchema = z
  .object({
    sourceRevisionId: z.uuid().optional(),
    start: z.number().int().min(0).optional(),
    end: z.number().int().min(0).optional(),
    excerpt: z.string().max(20_000).optional(),
    relation: z.enum(['supports', 'contradicts', 'qualifies']).default('supports'),
  })
  .superRefine((value, ctx) => {
    if ((value.start === undefined) !== (value.end === undefined)) {
      ctx.addIssue({ code: 'custom', message: 'Evidence needs both a start and an end' })
    }
    if (value.start !== undefined && value.end !== undefined && value.end <= value.start) {
      ctx.addIssue({ code: 'custom', message: 'Evidence ends before it starts' })
    }
  })
export type EvidenceInput = z.input<typeof evidenceInputSchema>

const isoDaySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => isRealDate(value), 'Expected a real calendar date')

export const queryScopeSchema = z
  .object({
    validAt: isoDaySchema.optional(),
    validFrom: isoDaySchema.optional(),
    validTo: isoDaySchema.optional(),
    knownAt: z
      .union([
        z.literal('current'),
        z.object({ seq: z.number().int().nonnegative() }),
        z.object({ at: z.iso.datetime({ offset: true }) }),
      ])
      .optional(),
    assertions: z.enum(['accepted', 'unverified', 'all']).default('accepted'),
    includeRetracted: z.boolean().optional(),
    modality: z
      .union([modalitySchema, z.literal('any'), z.array(modalitySchema).min(1).max(7)])
      .default('actual'),
    includeUnknownValidity: z.boolean().default(true),
    includeNegative: z.boolean().default(false),
    /**
     * Whose claims count. `owner`: what the owner asserts (a claim with no asserter is the
     * owner's) or has adopted, which is what the owner holds true. `everyone`: also what others
     * said, accurately recorded but attributed to them.
     */
    perspective: z.enum(['owner', 'everyone']).default('owner'),
  })
  .strict()
export type QueryScope = z.input<typeof queryScopeSchema>
export type ResolvedQueryScope = {
  validFrom: string
  validTo: string
  knownAtSeq: number
  knownAt: string
  assertions: 'accepted' | 'unverified' | 'all'
  includeRetracted: boolean
  modalities: Modality[] | 'any'
  includeUnknownValidity: boolean
  includeNegative: boolean
  perspective: 'owner' | 'everyone'
  current: boolean
}
