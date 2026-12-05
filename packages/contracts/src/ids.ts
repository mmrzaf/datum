import { z } from 'zod'

/**
 * Branded identifiers prevent accidental interchange of semantically different
 * objects at compile time. All identifiers are UUID strings at runtime.
 */
export type Brand<T, Name extends string> = T & { readonly __brand: Name }

export type ObjectId = Brand<string, 'ObjectId'>
export type EntityId = Brand<string, 'EntityId'>
export type RelationId = Brand<string, 'RelationId'>
export type PropositionId = Brand<string, 'PropositionId'>
export type AssertionId = Brand<string, 'AssertionId'>
export type DefinitionId = Brand<string, 'DefinitionId'>
export type DefinitionRevisionId = Brand<string, 'DefinitionRevisionId'>
export type SourceId = Brand<string, 'SourceId'>
export type SourceRevisionId = Brand<string, 'SourceRevisionId'>
export type ChangesetId = Brand<string, 'ChangesetId'>
export type ProposalId = Brand<string, 'ProposalId'>
export type SavedQueryId = Brand<string, 'SavedQueryId'>
export type UserId = Brand<string, 'UserId'>
export type SessionId = Brand<string, 'SessionId'>
export type ArtifactId = Brand<string, 'ArtifactId'>
export type EvidenceId = Brand<string, 'EvidenceId'>
export type ValueId = Brand<string, 'ValueId'>

export const uuidSchema = z.uuid()

export const varNameSchema = z.string().regex(/^[a-z][a-zA-Z0-9_]*$/, 'Names use lowerCamelCase')

export const objectIdSchema = uuidSchema.transform((value) => value as ObjectId)
export const entityIdSchema = uuidSchema.transform((value) => value as EntityId)
export const relationIdSchema = uuidSchema.transform((value) => value as RelationId)
export const assertionIdSchema = uuidSchema.transform((value) => value as AssertionId)
export const definitionIdSchema = uuidSchema.transform((value) => value as DefinitionId)
export const sourceIdSchema = uuidSchema.transform((value) => value as SourceId)
export const savedQueryIdSchema = uuidSchema.transform((value) => value as SavedQueryId)

export function asObjectId(value: string): ObjectId {
  return value as ObjectId
}
export function asEntityId(value: string): EntityId {
  return value as EntityId
}
export function asRelationId(value: string): RelationId {
  return value as RelationId
}
export function asAssertionId(value: string): AssertionId {
  return value as AssertionId
}
export function asDefinitionId(value: string): DefinitionId {
  return value as DefinitionId
}
export function asDefinitionRevisionId(value: string): DefinitionRevisionId {
  return value as DefinitionRevisionId
}
export function asSourceId(value: string): SourceId {
  return value as SourceId
}
export function asSourceRevisionId(value: string): SourceRevisionId {
  return value as SourceRevisionId
}
export function asChangesetId(value: string): ChangesetId {
  return value as ChangesetId
}
export function asProposalId(value: string): ProposalId {
  return value as ProposalId
}
export function asSavedQueryId(value: string): SavedQueryId {
  return value as SavedQueryId
}
export function asDefinitionKey(value: string): string {
  return value.trim().toLowerCase()
}

/** Keys are stable, human-readable handles. Identity remains the UUID. */
export const definitionKeySchema = z
  .string()
  .trim()
  .min(3)
  .max(120)
  .regex(
    /^[a-z][a-z0-9]*(\.[a-z0-9][a-z0-9_-]*)+$/,
    'Use a namespaced key such as core.person or finance.obligation',
  )
