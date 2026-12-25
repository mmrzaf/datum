import type { InterpretationAttemptSummary, ProposalSummary } from './api-capture'
import type { DefinitionKind, DefinitionStatus } from './ontology'
import type { Validity } from './temporal'
import type { Value } from './value'

export interface ObjectSummary {
  id: string
  kind: 'entity' | 'relation' | 'assertion' | 'definition' | 'source' | 'proposition'
  label: string
  subtitle?: string
  typeKeys: string[]
  typeLabels: string[]
  createdAt: string
  badges?: string[]
}

export interface PropertyClaimView {
  assertionId: string
  revision: number
  propertyKey: string
  propertyLabel: string
  value: Value
  display: string
  validity: Validity
  basis: string
  status: string
  modality: string
  polarity: string
  assertedBy?: { id: string; label: string }
  evidenceCount: number
  conflictsWith?: string[]
}

export interface RelationRoleView {
  roleKey: string
  roleLabel: string
  object?: ObjectSummary
  value?: Value
  display: string
}

export interface RelationAppearanceView {
  relationId: string
  typeKey: string
  typeLabel: string
  roles: RelationRoleView[]
  validity: Validity
  status: string
  modality: string
  evidenceCount: number
  isSubject: boolean
  /** What it is about in the owner's words: what was promised, the job, the amount and the day. */
  about: string | null
  /** Who says so, when the owner holds no claim of it. */
  assertedBy?: string
}

export interface AssertionSummaryView {
  id: string
  revision: number
  summary: string
  propositionKind: string
  basis: string
  status: string
  modality: string
  polarity: string
  validity: Validity
  /** Who made the claim, when it is not the owner. */
  assertedBy?: string
  evidenceCount: number
  createdAt: string
}

export interface EvidenceView {
  id: string
  assertionId: string
  sourceId: string
  sourceTitle: string
  sourceRevisionId: string
  excerpt: string
  start: number | null
  end: number | null
  relation: string
  createdAt: string
}

export interface HistoryEntryView {
  changesetId: string
  seq: number
  at: string
  kind: string
  summary: string
  details?: Record<string, unknown>
}

export interface DefinitionSummaryView {
  id: string
  key: string
  kind: DefinitionKind
  label: string
  description: string
  status: DefinitionStatus
  revision: number
  aliases: string[]
  parents: string[]
  roles?: Array<{
    key: string
    label: string
    accepts: string[]
    cardinality: string
  }>
  usedBy: number
  updatedAt: string
}

export interface DefinitionDetailView extends DefinitionSummaryView {
  body: unknown
  bodyDisplay: unknown
  revisions: Array<{
    id: string
    revision: number
    label: string
    description: string
    status: DefinitionStatus
    changedAt: string
    note: string | null
  }>
  roleDescriptions: Array<{
    key: string
    label: string
    description?: string
    cardinality: string
    accepts: string[]
  }>
  propertySuggestions: Array<{
    key: string
    label: string
    valueKinds: string[]
    cardinality: string
  }>
}

export interface EntityDetailView {
  typeKeys: string[]
  typeLabels: string[]
  aliases: Array<{ label: string; kind: string; isPreferred: boolean }>
  names: string[]
  description?: string
  mergedInto?: { id: string; label: string }
  counts: { assertions: number; relations: number; sources: number }
  /** The notes that say anything about it, by when each was written, not when it was stored. */
  noted?: { notes: number; first: string; last: string }
}

export interface RelationDetailView {
  typeKey: string
  typeLabel: string
  definitionRevision: number
  relationRevision: number
  roles: RelationRoleView[]
  properties: PropertyClaimView[]
  existence?: AssertionSummaryView
}

export interface SourceAttachmentView {
  id: string
  filename: string
  mediaType: string
  size: number
  sha256: string
}

export interface SourceDetailView {
  kind: string
  title: string
  content: string
  contentHash: string
  mediaType: string
  recordedAt: string
  attachments: SourceAttachmentView[]
  attempts: InterpretationAttemptSummary[]
  proposal?: ProposalSummary
}

export interface AssertionDetailView {
  summary: string
  propositionKind: string
  revision: number
  /** Whose claim it is now; absent when it is the owner's. */
  assertedBy?: { id: string; label: string }
  /** The owner's own claim of the same thing, once they agree with someone else's. */
  agreedAs?: string
  /** The value a property claim gives, so it can be corrected. */
  value?: Value
  revisions: AssertionSummaryView[]
  evidence: EvidenceView[]
}

export interface ObjectDetail {
  object: ObjectSummary
  entity?: EntityDetailView
  relation?: RelationDetailView
  definition?: DefinitionDetailView
  source?: SourceDetailView
  assertion?: AssertionDetailView
  properties: PropertyClaimView[]
  relations: RelationAppearanceView[]
  assertions: AssertionSummaryView[]
  evidence: EvidenceView[]
  history: HistoryEntryView[]
  graphStats: { nodes: number; edges: number }
}
