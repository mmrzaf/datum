import { z } from 'zod'
import { queryScopeSchema } from './epistemic'
import {
  type ExtractionResult,
  extractionResultSchema,
  type SuggestedDefinition,
} from './extraction'
import {
  type DefinitionKind,
  type DefinitionStatus,
  definitionKindSchema,
  definitionStatusSchema,
} from './ontology'
import { type QueryResult, type SemanticQuery, semanticQuerySchema } from './query'
import type { Validity } from './temporal'
import { type Value, valueSchema } from './value'

export const setupRequestSchema = z.object({
  password: z.string().min(10).max(200),
  displayName: z.string().trim().min(1).max(120),
  timezone: z.string().min(1).max(64),
  locale: z.string().min(2).max(20).default('en'),
  baseCurrency: z.string().length(3).default('EUR'),
})
export type SetupRequest = z.infer<typeof setupRequestSchema>

export const loginRequestSchema = z.object({
  password: z.string().min(1).max(200),
})
export type LoginRequest = z.infer<typeof loginRequestSchema>

export interface SessionInfo {
  authenticated: boolean
  needsSetup: boolean
  user?: {
    id: string
    displayName: string
    username: string
    timezone: string
    locale: string
    baseCurrency: string
    ownerEntityId: string
  }
}

export const captureRequestSchema = z.object({
  text: z.string().min(1).max(1_000_000),
  title: z.string().max(300).optional(),
  sourceKind: z.enum(['capture', 'observation', 'import', 'document']).default('capture'),
  clientTimezone: z.string().max(64).optional(),
  locale: z.string().max(20).optional(),
  interpret: z.boolean().default(true),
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
  unresolvedCount: number
  requiresReview: boolean
  reviewReasons: string[]
  createdAt: string
  reviewedAt: string | null
  autoApplied?: {
    entities: number
    relations: number
    claims: number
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
  state: 'saved' | 'reading' | 'failed' | 'understood' | 'review' | 'clarify' | 'quiet'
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
    unresolvedCount: number
    requiresReview: boolean
    reviewReasons: string[]
    warningCount: number
    autoApplied: { entities: number; relations: number; claims: number } | null
  } | null
  clarifications: ClarificationView[]
}

export interface TrailResponse {
  entries: TrailEntry[]
  counts: {
    openClarifications: number
    reading: number
    failed: number
  }
}

/**
 * A foundation reading is one large narrative read in bounded segments. The
 * original source is committed before the run starts; progress is a series of
 * durable checkpoints rather than an in-memory job.
 */
export const foundationRequestSchema = z.object({
  text: z.string().min(1).max(1_000_000),
  title: z.string().trim().max(300).optional(),
  contextObjectIds: z.array(z.uuid()).max(20).optional(),
  clientTimezone: z.string().max(64).optional(),
  locale: z.string().max(20).optional(),
})
export type FoundationRequest = z.infer<typeof foundationRequestSchema>

export type FoundationStatus =
  | 'queued'
  | 'running'
  | 'waiting_model'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type FoundationStage =
  | 'queued'
  | 'briefing'
  | 'reading'
  | 'reconciling'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface FoundationTimeRange {
  from: string | null
  to: string | null
  approximate: boolean
}

export interface FoundationStats {
  characters: number
  segments: number
  completedSegments: number
  failedSegments: number
  entities: number
  relations: number
  claims: number
  autoApplied: {
    entities: number
    relations: number
    claims: number
  }
  review: {
    entities: number
    relations: number
    claims: number
  }
  unresolved: number
  questions: number
  suggestions: number
  timeRange: FoundationTimeRange | null
}

export interface FoundationBrief {
  overview: string
  eras: Array<{ label: string; from: string | null; to: string | null; summary: string }>
  recurringPeople: string[]
  themes: string[]
  cautions: string[]
  source: 'model' | 'structure'
}

export interface FoundationSegmentView {
  id: string
  ordinal: number
  heading: string | null
  start: number
  end: number
  characters: number
  status: 'pending' | 'extracting' | 'extracted' | 'completed' | 'failed' | 'cancelled'
  summary: string | null
  error: { code: string; message: string } | null
  startedAt: string | null
  completedAt: string | null
}

export interface FoundationIdentityCandidate {
  label: string
  reason: string
  entities: Array<{
    id: string
    label: string
    typeLabels: string[]
  }>
}

export interface FoundationReconciliation {
  identityCandidates: FoundationIdentityCandidate[]
  conflictCount: number
  duplicateClaims: number
  duplicateRelations: number
  notes: string[]
}

export interface FoundationRunSummary {
  id: string
  sourceId: string
  sourceTitle: string
  sourceExcerpt: string
  threadId: string | null
  title: string
  status: FoundationStatus
  stage: FoundationStage
  generation: number
  previousRunId: string | null
  provider: string | null
  model: string | null
  createdAt: string
  updatedAt: string
  startedAt: string | null
  completedAt: string | null
  cancelledAt: string | null
  progress: {
    total: number
    completed: number
    failed: number
    percent: number
  }
  stats: FoundationStats
  error: { code: string; message: string } | null
}

export interface FoundationRunDetail extends FoundationRunSummary {
  brief: FoundationBrief | null
  reconciliation: FoundationReconciliation | null
  segments: FoundationSegmentView[]
  proposals: ProposalSummary[]
  clarifications: ClarificationView[]
  importedEntities: ObjectSummary[]
}

export interface FoundationResponse {
  sourceId: string
  sourceRevisionId: string
  threadId: string | null
  runId: string
  status: FoundationStatus
  segments: number
}

export interface FoundationRunListResponse {
  runs: FoundationRunSummary[]
}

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
    suggestedDefinitions: SuggestedDefinition[]
    warnings: string[]
  }
  diagnostics: Array<{ code: string; message: string; item?: string }>
}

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

export interface BrowseType {
  key: string
  id: string
  label: string
  description: string
  kind: DefinitionKind
  count: number
}

export interface BrowseResponse {
  types: BrowseType[]
  uncategorizedEntities: number
  totals: {
    entities: number
    relations: number
    definitions: number
    sources: number
    assertions: number
  }
}

export const queryRequestSchema = z.object({
  query: semanticQuerySchema,
})
export type QueryRequest = z.infer<typeof queryRequestSchema>

export type QueryResponse = QueryResult

export const searchRequestSchema = z.object({
  query: z.string().min(1).max(500),
  mode: z.enum(['lexical', 'semantic', 'hybrid']).default('hybrid'),
  types: z.array(z.string()).max(30).optional(),
  kinds: z
    .array(z.enum(['entity', 'source', 'definition']))
    .max(3)
    .optional(),
  limit: z.number().int().min(1).max(100).default(30),
})
export type SearchRequest = z.input<typeof searchRequestSchema>

export interface SearchHit {
  id: string
  kind: 'entity' | 'source' | 'definition'
  label: string
  subtitle: string
  typeKeys: string[]
  snippet: string
  score: number
  matchedFields: string[]
  sourceId?: string
  semantic: boolean
}

export interface SearchResponse {
  hits: SearchHit[]
  metadata: {
    mode: string
    semanticUsed: boolean
    candidates: number
    truncated: boolean
    indexFreshness: 'current' | 'stale' | 'unavailable'
    executionMs: number
  }
  warnings: Array<{ code: string; message: string }>
}

export const graphRequestSchema = z.object({
  from: z.array(z.uuid()).min(1).max(50),
  depth: z.number().int().min(1).max(5).default(1),
  relationTypes: z.array(z.string()).max(40).optional(),
  scope: queryScopeSchema.optional(),
  limits: z
    .object({
      nodes: z.number().int().min(1).max(300).default(120),
      relations: z.number().int().min(1).max(500).default(240),
    })
    .optional(),
})
export type GraphRequest = z.input<typeof graphRequestSchema>

export interface GraphNode {
  id: string
  kind: 'entity' | 'relation' | 'assertion' | 'definition' | 'source' | 'proposition'
  label: string
  typeKeys: string[]
  typeLabels: string[]
  relationTypeKey?: string
  isFocus: boolean
  degree: number
}

export interface GraphEdge {
  id: string
  from: string
  to: string
  relationId: string
  roleKey: string
  roleLabel: string
}

export interface GraphResponse {
  nodes: GraphNode[]
  edges: GraphEdge[]
  focus: string[]
  truncated: boolean
  truncationReason?: string
  limits: { nodes: number; relations: number }
  depth: number
  scope: {
    validFrom: string
    validTo: string
    knownAtSeq: number
    knownAt: string
    current: boolean
    assertions: string
    includeRetracted: boolean
    modality: string[] | 'any'
    includeUnknownValidity: boolean
    includeNegative: boolean
  }
  incompleteRelations: Array<{ relationId: string; missingRoles: string[] }>
  warnings: Array<{ code: string; message: string }>
}

export const timelineScopeSchema = queryScopeSchema.pick({
  knownAt: true,
  assertions: true,
  includeRetracted: true,
  modality: true,
  includeUnknownValidity: true,
  includeNegative: true,
})

export const timelineRequestSchema = z.object({
  mode: z.enum(['occurrence', 'validity', 'recorded', 'target']).default('occurrence'),
  from: z.string().optional(),
  to: z.string().optional(),
  typeKeys: z.array(z.string()).max(40).optional(),
  objectIds: z.array(z.uuid()).max(500).optional(),
  limit: z.number().int().min(1).max(500).default(100),
  scope: timelineScopeSchema.optional(),
})
export type TimelineRequest = z.input<typeof timelineRequestSchema>

export interface TimelineItem {
  id: string
  object: ObjectSummary
  date: string
  endDate?: string
  precision: string
  approximate: boolean
  mode: string
  title: string
  detail?: string
  basis?: string
  status?: string
}

export interface TimelineResponse {
  items: TimelineItem[]
  truncated: boolean
  mode: string
  range: { from: string; to: string }
  scope: {
    knownAtSeq: number
    knownAt: string
    current: boolean
    assertions: string
    includeRetracted: boolean
    modality: string[] | 'any'
    includeUnknownValidity: boolean
    includeNegative: boolean
  }
  warnings: Array<{ code: string; message: string }>
}

export const savedQueryRequestSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2_000).optional(),
  query: semanticQuerySchema,
  presentation: z
    .object({
      type: z.enum(['table', 'list', 'graph', 'timeline']).default('table'),
      timelineMode: z.enum(['occurrence', 'validity', 'recorded', 'target']).optional(),
    })
    .default({ type: 'table' }),
})
export type SavedQueryRequest = z.infer<typeof savedQueryRequestSchema>

export interface SavedQueryView {
  id: string
  name: string
  description: string | null
  query: SemanticQuery
  presentation: {
    type: 'table' | 'list' | 'graph' | 'timeline'
    timelineMode?: 'occurrence' | 'validity' | 'recorded' | 'target'
  }
  createdAt: string
  updatedAt: string
  lastRunAt: string | null
  warnings: string[]
}

export interface SavedViewRun {
  kind: 'query' | 'graph' | 'timeline'
  result?: QueryResult
  query: QueryResult
  graph?: GraphResponse
  timeline?: TimelineResponse
  warnings: Array<{ code: string; message: string }>
}

export const ontologyCreateSchema = z.object({
  definitionKind: definitionKindSchema,
  key: z.string(),
  label: z.string().min(1).max(200),
  description: z.string().max(20_000),
  aliases: z.array(z.string().max(200)).max(30).default([]),
  body: z.unknown(),
  status: definitionStatusSchema.default('active'),
})
export type OntologyCreate = z.infer<typeof ontologyCreateSchema>

export const ontologyReviseSchema = z.object({
  expectedRevision: z.number().int().min(1),
  label: z.string().min(1).max(200),
  description: z.string().max(20_000),
  aliases: z.array(z.string().max(200)).max(30).default([]),
  body: z.unknown(),
  status: definitionStatusSchema,
  note: z.string().min(1).max(2_000),
})
export type OntologyRevise = z.infer<typeof ontologyReviseSchema>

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

export const askRequestSchema = z.object({
  question: z.string().min(1).max(10_000),
  conversation: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(30_000),
      }),
    )
    .max(20)
    .default([]),
})
export type AskRequest = z.infer<typeof askRequestSchema>

export type AskEvent =
  | { type: 'status'; message: string; step?: number }
  | { type: 'tool'; name: string; label: string; input: unknown }
  | { type: 'toolResult'; name: string; summary: string; objectIds: string[] }
  | { type: 'text'; delta: string }
  | { type: 'done'; text: string; citations: string[]; steps: number; truncated: boolean }
  | { type: 'error'; code: string; message: string }

export const apiTokenCreateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z
    .array(z.enum(['read', 'propose']))
    .min(1)
    .max(2)
    .default(['read']),
  expiresInDays: z.number().int().min(1).max(3650).optional(),
})
export type ApiTokenCreate = z.infer<typeof apiTokenCreateSchema>

export interface ApiTokenView {
  id: string
  name: string
  scopes: string[]
  createdAt: string
  lastUsedAt: string | null
  expiresAt: string | null
  revokedAt: string | null
}

export const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(10).max(200),
})
export type PasswordChange = z.infer<typeof passwordChangeSchema>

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
