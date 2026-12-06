import { z } from 'zod'
import type { ProposalSummary } from './api-capture'
import type { EvidenceView, ObjectSummary } from './api-object'
import type { SuggestedDefinition } from './extraction'
import type { Validity } from './temporal'
import type { Value } from './value'

export interface ConflictClaim {
  assertionId: string
  revision: number
  propertyKey: string
  propertyLabel: string
  value: Value
  display: string
  validity: Validity
  basis: string
  status: string
  assertedBy?: string
  evidence: EvidenceView[]
}

export interface ConflictGroup {
  id: string
  subject: ObjectSummary
  propertyKey: string
  propertyLabel: string
  claims: ConflictClaim[]
  reason: string
}

export interface ReviewResponse {
  proposals: ProposalSummary[]
  conflicts: ConflictGroup[]
  unresolvedEntities: ObjectSummary[]
  suggestedDefinitions: Array<SuggestedDefinition & { proposalId: string }>
  counts: { proposals: number; conflicts: number; unresolved: number; suggestions: number }
}

export interface DeletionDependent {
  id: string
  kind: string
  label: string
  relation: string
  count?: number
}

export interface IdentityMergeView {
  id: string
  from: { id: string; label: string }
  to: { id: string; label: string }
  createdAt: string
  reason: string | null
}

export interface DeletionPreview {
  object: ObjectSummary
  dependents: DeletionDependent[]
  counts: Record<string, number>
  canDelete: boolean
  warnings: string[]
}

export interface AppStatus {
  version: string
  database: { healthy: boolean; latencyMs: number }
  ai: {
    configured: boolean
    provider: string
    model: string | null
    embeddingModel: string | null
    reachable: boolean | null
    semanticSearchAvailable: boolean
    extractionAvailable: boolean
    /** Where the configured endpoint runs relative to this machine. */
    location: 'local' | 'network' | 'unknown'
  }
  counts: {
    entities: number
    relations: number
    assertions: number
    sources: number
    definitions: number
    pendingProposals: number
  }
  search: { fresh: boolean; indexedDocuments: number; lastIndexedAt: string | null }
  artifactStorage: { configured: boolean; writable: boolean }
  uptimeSeconds: number
}

export interface ExportManifest {
  format: 'datum-export'
  version: 1
  exportedAt: string
  appVersion: string
  catalogRevision: number
  changesetSeq: number
  counts: Record<string, number>
  files: Array<{ path: string; sha256: string; size: number }>
}

export const importRequestSchema = z.object({
  dryRun: z.boolean().default(true),
})

export type ImportRequest = z.infer<typeof importRequestSchema>
