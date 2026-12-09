import { z } from 'zod'
import {
  assertionStatusSchema,
  epistemicBasisSchema,
  evidenceInputSchema,
  modalitySchema,
  polaritySchema,
} from './epistemic'
import { definitionKeySchema } from './ids'
import { definitionKindSchema, definitionStatusSchema } from './ontology'
import { validitySchema } from './temporal'
import { moneyValueSchema, valueSchema } from './value'

const validityInput = validitySchema.optional()
const evidenceList = z.array(evidenceInputSchema).max(50).optional()

const assertionQualifiers = {
  basis: epistemicBasisSchema.default('stated'),
  status: assertionStatusSchema.default('accepted'),
  modality: modalitySchema.default('actual'),
  polarity: polaritySchema.default('positive'),
  validity: validityInput,
  assertedById: z.uuid().optional(),
  reportedById: z.uuid().optional(),
  contextIds: z.array(z.uuid()).max(20).optional(),
  evidence: evidenceList,
}

export const createEntityCommandSchema = z.object({
  kind: z.literal('createEntity'),
  label: z.string().trim().min(1).max(300),
  typeKeys: z.array(definitionKeySchema).max(20).default([]),
  aliases: z.array(z.string().trim().min(1).max(300)).max(20).optional(),
  description: z.string().max(20_000).optional(),
  evidence: evidenceList,
})
export type CreateEntityCommand = z.infer<typeof createEntityCommandSchema>

export const classifyEntityCommandSchema = z.object({
  kind: z.literal('classifyEntity'),
  subjectId: z.uuid(),
  typeKey: definitionKeySchema,
  ...assertionQualifiers,
})
export type ClassifyEntityCommand = z.infer<typeof classifyEntityCommandSchema>

export const recordPropertyCommandSchema = z.object({
  kind: z.literal('recordProperty'),
  subjectId: z.uuid(),
  propertyKey: definitionKeySchema,
  value: valueSchema,
  ...assertionQualifiers,
})
export type RecordPropertyCommand = z.infer<typeof recordPropertyCommandSchema>

export const relationParticipantInputSchema = z.union([
  z.object({ entityId: z.uuid() }),
  z.object({ value: valueSchema }),
])
export type RelationParticipantInput = z.infer<typeof relationParticipantInputSchema>

export const recordRelationCommandSchema = z.object({
  kind: z.literal('recordRelation'),
  typeKey: definitionKeySchema,
  roles: z.record(
    z.string().regex(/^[a-z][a-zA-Z0-9_]*$/),
    z.union([relationParticipantInputSchema, z.array(relationParticipantInputSchema).max(100)]),
  ),
  properties: z
    .array(
      z.object({
        propertyKey: definitionKeySchema,
        value: valueSchema,
      }),
    )
    .max(30)
    .optional(),
  ...assertionQualifiers,
})
export type RecordRelationCommand = z.infer<typeof recordRelationCommandSchema>

export const reviseAssertionCommandSchema = z.object({
  kind: z.literal('reviseAssertion'),
  assertionId: z.uuid(),
  expectedRevision: z.number().int().min(1),
  note: z.string().max(2_000).optional(),
  replacementValue: valueSchema.optional(),
  status: assertionStatusSchema.optional(),
  basis: epistemicBasisSchema.optional(),
  modality: modalitySchema.optional(),
  polarity: polaritySchema.optional(),
  validity: validitySchema.optional(),
  evidence: evidenceList,
})
export type ReviseAssertionCommand = z.infer<typeof reviseAssertionCommandSchema>

export const retractAssertionCommandSchema = z.object({
  kind: z.literal('retractAssertion'),
  assertionId: z.uuid(),
  expectedRevision: z.number().int().min(1),
  reason: z.string().max(2_000).optional(),
})
export type RetractAssertionCommand = z.infer<typeof retractAssertionCommandSchema>

/**
 * The owner takes someone else's claim as their own: a new claim of the owner's, with the other
 * person as the one who reported it. The original stays theirs.
 */
export const adoptAssertionCommandSchema = z.object({
  kind: z.literal('adoptAssertion'),
  assertionId: z.uuid(),
  expectedRevision: z.number().int().min(1),
})
export type AdoptAssertionCommand = z.infer<typeof adoptAssertionCommandSchema>

export const reviseRelationCommandSchema = z.object({
  kind: z.literal('reviseRelation'),
  relationId: z.uuid(),
  expectedRevision: z.number().int().min(1),
  roles: z.record(
    z.string().regex(/^[a-z][a-zA-Z0-9_]*$/),
    z.union([relationParticipantInputSchema, z.array(relationParticipantInputSchema).max(100)]),
  ),
  note: z.string().max(2_000).optional(),
})
export type ReviseRelationCommand = z.infer<typeof reviseRelationCommandSchema>

export const mergeEntitiesCommandSchema = z.object({
  kind: z.literal('mergeEntities'),
  fromId: z.uuid(),
  intoId: z.uuid(),
  reason: z.string().max(2_000).optional(),
})
export type MergeEntitiesCommand = z.infer<typeof mergeEntitiesCommandSchema>

/** Removes a name that does not belong to an identity. The identity always keeps one name. */
export const removeAliasCommandSchema = z.object({
  kind: z.literal('removeAlias'),
  entityId: z.uuid(),
  label: z.string().trim().min(1).max(300),
  reason: z.string().max(2_000).optional(),
})
export type RemoveAliasCommand = z.infer<typeof removeAliasCommandSchema>

/** Records that two identities are different, so they are never offered as one again. */
export const markDistinctCommandSchema = z.object({
  kind: z.literal('markDistinct'),
  firstId: z.uuid(),
  secondId: z.uuid(),
  reason: z.string().max(2_000).optional(),
})
export type MarkDistinctCommand = z.infer<typeof markDistinctCommandSchema>

export const unmergeEntitiesCommandSchema = z.object({
  kind: z.literal('unmergeEntities'),
  mappingId: z.uuid(),
  reason: z.string().max(2_000).optional(),
})
export type UnmergeEntitiesCommand = z.infer<typeof unmergeEntitiesCommandSchema>

export const splitEntityCommandSchema = z.object({
  kind: z.literal('splitEntity'),
  sourceId: z.uuid(),
  label: z.string().trim().min(1).max(300),
  typeKeys: z.array(definitionKeySchema).max(20).default([]),
  assertionIds: z.array(z.uuid()).max(500).default([]),
  participantIds: z.array(z.uuid()).max(500).default([]),
  reason: z.string().max(2_000).optional(),
})
export type SplitEntityCommand = z.infer<typeof splitEntityCommandSchema>

export const createDefinitionCommandSchema = z.object({
  kind: z.literal('createDefinition'),
  definitionKind: definitionKindSchema,
  key: definitionKeySchema,
  label: z.string().trim().min(1).max(200),
  description: z.string().max(20_000),
  aliases: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
  body: z.unknown(),
  status: definitionStatusSchema.default('active'),
  note: z.string().max(2_000).optional(),
})
export type CreateDefinitionCommand = z.infer<typeof createDefinitionCommandSchema>

export const reviseDefinitionCommandSchema = z.object({
  kind: z.literal('reviseDefinition'),
  definitionId: z.uuid(),
  expectedRevision: z.number().int().min(1),
  label: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(20_000).optional(),
  aliases: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
  body: z.unknown().optional(),
  status: definitionStatusSchema.optional(),
  note: z.string().max(2_000),
})
export type ReviseDefinitionCommand = z.infer<typeof reviseDefinitionCommandSchema>

export const setDefinitionStatusCommandSchema = z.object({
  kind: z.literal('setDefinitionStatus'),
  definitionId: z.uuid(),
  expectedRevision: z.number().int().min(1),
  status: definitionStatusSchema,
  note: z.string().max(2_000).optional(),
})
export type SetDefinitionStatusCommand = z.infer<typeof setDefinitionStatusCommandSchema>

export const deleteObjectCommandSchema = z.object({
  kind: z.literal('deleteObject'),
  objectId: z.uuid(),
  mode: z.enum(['cascade', 'detach']).default('cascade'),
  confirmDependents: z.boolean().default(false),
  reason: z.string().max(2_000).optional(),
})
export type DeleteObjectCommand = z.infer<typeof deleteObjectCommandSchema>

export const completeCommitmentCommandSchema = z.object({
  kind: z.literal('completeCommitment'),
  commitmentId: z.uuid(),
  completedAt: z.iso.date(),
  evidence: evidenceList,
  note: z.string().max(2_000).optional(),
})
export type CompleteCommitmentCommand = z.infer<typeof completeCommitmentCommandSchema>

export const recordPaymentCommandSchema = z.object({
  kind: z.literal('recordPayment'),
  obligationId: z.uuid(),
  amount: moneyValueSchema,
  paidAt: z.iso.date(),
  evidence: evidenceList,
  note: z.string().max(2_000).optional(),
})
export type RecordPaymentCommand = z.infer<typeof recordPaymentCommandSchema>

export const createTaskCommandSchema = z.object({
  kind: z.literal('createTask'),
  label: z.string().trim().min(1).max(300),
  description: z.string().max(20_000).optional(),
  due: z.union([z.iso.date(), z.iso.datetime({ offset: true })]).optional(),
  projectIds: z.array(z.uuid()).max(10).optional(),
  evidence: evidenceList,
})
export type CreateTaskCommand = z.infer<typeof createTaskCommandSchema>

export const knowledgeCommandSchema = z.discriminatedUnion('kind', [
  createEntityCommandSchema,
  classifyEntityCommandSchema,
  recordPropertyCommandSchema,
  recordRelationCommandSchema,
  reviseRelationCommandSchema,
  reviseAssertionCommandSchema,
  retractAssertionCommandSchema,
  adoptAssertionCommandSchema,
  mergeEntitiesCommandSchema,
  unmergeEntitiesCommandSchema,
  markDistinctCommandSchema,
  removeAliasCommandSchema,
  splitEntityCommandSchema,
  createDefinitionCommandSchema,
  reviseDefinitionCommandSchema,
  setDefinitionStatusCommandSchema,
  deleteObjectCommandSchema,
  completeCommitmentCommandSchema,
  recordPaymentCommandSchema,
  createTaskCommandSchema,
])
export type KnowledgeCommand = z.input<typeof knowledgeCommandSchema>
export type ParsedKnowledgeCommand = z.output<typeof knowledgeCommandSchema>

export const runCommandsRequestSchema = z.object({
  commands: z.array(knowledgeCommandSchema).min(1).max(100),
  idempotencyKey: z.string().min(8).max(200),
  note: z.string().max(2_000).optional(),
})
export type RunCommandsRequest = z.input<typeof runCommandsRequestSchema>
export type ParsedRunCommandsRequest = z.output<typeof runCommandsRequestSchema>

export interface CommandOutcome {
  status: 'committed'
  changesetId: string
  committedSeq: string
  affectedObjects: Array<{ id: string; kind: string; label: string }>
  warnings: Array<{ code: string; message: string }>
  idempotentReplay: boolean
}

export interface CommandRejected {
  status: 'rejected'
  code: string
  message: string
  details?: unknown
}

export interface CommandConflict {
  status: 'conflict'
  code: string
  message: string
  currentRevision?: number
}
