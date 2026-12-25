import type { JsonValue } from '@datum/contracts'
import type { ColumnType, Generated } from 'kysely'

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>
type JsonColumn = JsonValue | string | null

export interface ObjectsTable {
  id: Generated<string>
  kind: 'entity' | 'relation' | 'proposition' | 'assertion' | 'definition' | 'source'
  created_at: Generated<Timestamp>
}

export interface EntitiesTable {
  id: string
  kind: Generated<'entity'>
}

export interface ChangesetsTable {
  id: Generated<string>
  actor_id: string | null
  kind: string
  idempotency_key: string | null
  request_hash: string | null
  committed_seq: string
  committed_at: Generated<Timestamp>
  created_at: Generated<Timestamp>
  note: string | null
  metadata: Generated<JsonColumn>
  result: Generated<JsonColumn>
}

export interface ChangeItemsTable {
  id: Generated<string>
  changeset_id: string
  ordinal: number
  kind: string
  object_id: string | null
  label: string | null
  payload: Generated<JsonColumn>
}

export interface DefinitionsTable {
  id: Generated<string>
  object_kind: Generated<'definition'>
  kind: 'entity_type' | 'relation_type' | 'property'
  key: string
  namespace: string
  created_at: Generated<Timestamp>
  current_revision: Generated<number>
  created_changeset_id: string | null
}

export interface DefinitionRevisionsTable {
  id: Generated<string>
  definition_id: string
  revision: number
  label: string
  description: string
  aliases: Generated<string[]>
  status: 'provisional' | 'active' | 'deprecated' | 'retired'
  body: JsonColumn
  compatible: Generated<boolean>
  author_id: string | null
  note: string | null
  changeset_id: string | null
  created_at: Generated<Timestamp>
}

export interface IdentityAliasesTable {
  id: Generated<string>
  entity_id: string
  label: string
  normalized: string
  kind: Generated<'name' | 'alias' | 'external' | 'description'>
  language: string | null
  source_id: string | null
  is_preferred: Generated<boolean>
  created_changeset_id: string | null
  created_at: Generated<Timestamp>
}

export interface IdentityMappingsTable {
  id: Generated<string>
  from_entity_id: string
  to_entity_id: string
  kind: Generated<'merge'>
  changeset_id: string | null
  created_at: Generated<Timestamp>
  reverted_at: Timestamp | null
  reverted_by_changeset_id: string | null
  payload: Generated<JsonColumn>
}

export interface IdentityDistinctionsTable {
  id: Generated<string>
  first_entity_id: string
  second_entity_id: string
  changeset_id: string | null
  reason: string | null
  created_at: Generated<Timestamp>
}

export interface DerivationsTable {
  id: Generated<string>
  kind: 'rule' | 'hypothesis'
  rule_key: string
  rule_version: number
  conclusion_key: string
  conclusion: JsonColumn
  participant_ids: string[]
  explanation: string
  label: 'follows' | 'plausible' | 'correlation'
  score: Generated<number>
  premise_count: number
  /** For a hypothesis, the premises the judge was shown, so it is not asked twice. */
  judged_on: string | null
  state: Generated<'current' | 'withdrawn' | 'unsupported' | 'confirmed' | 'rejected'>
  state_reason: string | null
  assertion_id: string | null
  snoozed_until: Timestamp | null
  computed_seq: string
  created_at: Generated<Timestamp>
  updated_at: Generated<Timestamp>
}

export interface DerivationPremisesTable {
  derivation_id: string
  assertion_revision_id: string
}

export interface UnderstandingStateTable {
  id: Generated<number>
  processed_seq: Generated<string>
  updated_at: Generated<Timestamp>
}

export interface ConversationMessagesTable {
  id: Generated<string>
  /** The order things were said in. */
  seq: Generated<string>
  role: 'owner' | 'datum'
  content: string
  state: Generated<'complete' | 'writing' | 'stopped' | 'failed'>
  reply_to: string | null
  /** What became of the owner's words; null on a reply, which is never a note. */
  keeping: 'deciding' | 'kept' | 'passing' | null
  source_id: string | null
  about_id: string | null
  details: Generated<JsonColumn>
  created_at: Generated<Timestamp>
}

export interface PortraitLinesTable {
  id: Generated<string>
  theme: 'now' | 'mind' | 'matters' | 'self'
  content: string
  state: Generated<'current' | 'rejected'>
  ordinal: Generated<number>
  created_at: Generated<Timestamp>
  updated_at: Generated<Timestamp>
}

export interface PortraitEvidenceTable {
  line_id: string
  source_revision_id: string
  quote: string
}

export interface PortraitStateTable {
  id: Generated<number>
  /** The changeset up to which the notes have been read for the portrait. */
  read_through: Generated<string>
  updated_at: Generated<Timestamp>
}

export interface SourcesTable {
  id: Generated<string>
  object_kind: Generated<'source'>
  kind: 'capture' | 'document' | 'observation' | 'import' | 'derivation' | 'system'
  title: string
  created_at: Generated<Timestamp>
  current_revision: Generated<number>
  created_changeset_id: string | null
  thread_id: string | null
  context_object_ids: Generated<string[]>
  last_opened_at: Timestamp | null
}

export interface CaptureThreadsTable {
  id: Generated<string>
  title: string
  created_at: Generated<Timestamp>
  updated_at: Generated<Timestamp>
}

export interface SourceRevisionsTable {
  id: Generated<string>
  source_id: string
  revision: number
  content_text: string | null
  content_hash: string
  media_type: Generated<string>
  byte_size: Generated<number>
  metadata: Generated<JsonColumn>
  changeset_id: string | null
  created_at: Generated<Timestamp>
}

export interface ArtifactsTable {
  id: Generated<string>
  source_revision_id: string | null
  storage_key: string
  filename: string
  media_type: string
  byte_size: string
  sha256: string
  status: Generated<'staged' | 'ready' | 'deleted'>
  created_at: Generated<Timestamp>
}

export interface ValuesTable {
  id: Generated<string>
  kind:
    | 'text'
    | 'boolean'
    | 'integer'
    | 'decimal'
    | 'money'
    | 'rate'
    | 'quantity'
    | 'date'
    | 'instant'
    | 'duration'
    | 'interval'
    | 'range'
    | 'reference'
    | 'location'
    | 'json'
  payload: JsonColumn
  text_value: string | null
  boolean_value: boolean | null
  numeric_value: string | null
  numeric_value_2: string | null
  currency: string | null
  unit: string | null
  date_value: string | null
  instant_value: Timestamp | null
  reference_id: string | null
  language: string | null
  precision: string | null
  approximate: boolean | null
  created_at: Generated<Timestamp>
}

export interface RelationsTable {
  id: Generated<string>
  object_kind: Generated<'relation'>
  definition_id: string
  created_at: Generated<Timestamp>
  current_revision: Generated<number>
  created_changeset_id: string | null
}

export interface RelationRevisionsTable {
  id: Generated<string>
  relation_id: string
  revision: number
  definition_id: string
  definition_revision_id: string
  changeset_id: string | null
  created_at: Generated<Timestamp>
}

export interface RelationParticipantsTable {
  id: Generated<string>
  relation_revision_id: string
  role_key: string
  ordinal: Generated<number>
  object_id: string | null
  value_id: string | null
}

export interface PropositionsTable {
  id: Generated<string>
  object_kind: Generated<'proposition'>
  kind: 'classification' | 'property' | 'relation'
  subject_id: string | null
  definition_id: string
  definition_revision_id: string
  value_id: string | null
  relation_id: string | null
  relation_revision_id: string | null
  content_hash: string
  created_at: Generated<Timestamp>
}

export interface AssertionsTable {
  id: Generated<string>
  object_kind: Generated<'assertion'>
  created_at: Generated<Timestamp>
  current_revision: Generated<number>
  current_proposition_id: string | null
  created_changeset_id: string | null
}

export interface AssertionRevisionsTable {
  id: Generated<string>
  assertion_id: string
  revision: number
  proposition_id: string
  asserted_by_id: string | null
  reported_by_id: string | null
  basis: 'observed' | 'stated' | 'reported' | 'inferred' | 'assumed' | 'imported' | 'calculated'
  status: 'unverified' | 'accepted' | 'disputed' | 'retracted'
  modality:
    | 'actual'
    | 'possible'
    | 'intended'
    | 'desired'
    | 'hypothetical'
    | 'normative'
    | 'counterfactual'
  polarity: 'positive' | 'negative'
  validity_kind: 'atemporal' | 'interval' | 'unknown'
  valid_from: JsonColumn | null
  valid_to: JsonColumn | null
  valid_from_date: string | null
  valid_to_date: string | null
  approximate: Generated<boolean>
  changeset_id: string | null
  created_at: Generated<Timestamp>
}

export interface AssertionContextsTable {
  assertion_revision_id: string
  object_id: string
}

export interface EvidenceTable {
  id: Generated<string>
  assertion_revision_id: string
  source_revision_id: string
  start_offset: number | null
  end_offset: number | null
  excerpt: string
  relation: Generated<'supports' | 'contradicts' | 'qualifies'>
  changeset_id: string | null
  created_at: Generated<Timestamp>
}

export interface InterpretationAttemptsTable {
  id: Generated<string>
  source_revision_id: string
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'
  provider: string | null
  model: string | null
  prompt_version: string
  started_at: Timestamp | null
  completed_at: Timestamp | null
  error_code: string | null
  error_message: string | null
  raw_output: JsonColumn | null
  token_usage: JsonColumn | null
  proposal_id: string | null
  created_by: string | null
  created_at: Generated<Timestamp>
}

export interface ProposalsTable {
  id: Generated<string>
  source_revision_id: string
  attempt_id: string | null
  status: Generated<'pending' | 'approved' | 'rejected' | 'superseded'>
  extraction: JsonColumn
  original_extraction: JsonColumn | null
  diagnostics: Generated<JsonColumn>
  review: Generated<JsonColumn>
  created_at: Generated<Timestamp>
  reviewed_at: Timestamp | null
  reviewed_by: string | null
  changeset_id: string | null
  note: string | null
  auto_integrated: JsonColumn | null
  ingestion_run_id: string | null
}

export interface ClarificationsTable {
  id: Generated<string>
  source_id: string
  source_revision_id: string
  proposal_id: string | null
  question: string
  rationale: string | null
  candidates: Generated<JsonColumn>
  status: Generated<'open' | 'answered' | 'skipped' | 'superseded'>
  answer: string | null
  answer_source_id: string | null
  ingestion_run_id: string | null
  created_at: Generated<Timestamp>
  answered_at: Timestamp | null
}

export interface IngestionRunsTable {
  id: Generated<string>
  source_id: string
  source_revision_id: string
  previous_run_id: string | null
  generation: Generated<number>
  title: string
  status: Generated<'queued' | 'running' | 'waiting_model' | 'completed' | 'failed' | 'cancelled'>
  stage: Generated<
    'queued' | 'briefing' | 'reading' | 'reconciling' | 'completed' | 'failed' | 'cancelled'
  >
  provider: string | null
  model: string | null
  prompt_version: string
  settings: Generated<JsonColumn>
  brief: JsonColumn | null
  reconciliation: JsonColumn | null
  stats: Generated<JsonColumn>
  error_code: string | null
  error_message: string | null
  created_by: string | null
  started_at: Timestamp | null
  completed_at: Timestamp | null
  cancelled_at: Timestamp | null
  created_at: Generated<Timestamp>
  updated_at: Generated<Timestamp>
}

export interface IngestionSegmentsTable {
  id: Generated<string>
  run_id: string
  ordinal: number
  start_offset: number
  end_offset: number
  heading: string | null
  content_hash: string
  status: Generated<'pending' | 'extracting' | 'extracted' | 'completed' | 'failed' | 'cancelled'>
  attempt_id: string | null
  proposal_id: string | null
  summary: string | null
  error_code: string | null
  error_message: string | null
  started_at: Timestamp | null
  completed_at: Timestamp | null
  created_at: Generated<Timestamp>
  updated_at: Generated<Timestamp>
}

export interface IngestionRunEntitiesTable {
  run_id: string
  entity_id: string
  label: string
  aliases: Generated<string[]>
  type_keys: Generated<string[]>
  first_segment_ordinal: number
  last_segment_ordinal: number
  mentions: Generated<number>
  created_at: Generated<Timestamp>
}

export interface JobsTable {
  id: Generated<string>
  kind: string
  dedupe_key: string
  payload: Generated<JsonColumn>
  status: Generated<'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'>
  priority: Generated<number>
  attempts: Generated<number>
  max_attempts: Generated<number>
  run_after: Generated<Timestamp>
  lease_owner: string | null
  lease_expires_at: Timestamp | null
  error_code: string | null
  error_message: string | null
  result: JsonColumn | null
  created_at: Generated<Timestamp>
  updated_at: Generated<Timestamp>
  started_at: Timestamp | null
  completed_at: Timestamp | null
}

export interface SavedQueriesTable {
  id: Generated<string>
  name: string
  description: string | null
  query: JsonColumn
  presentation: Generated<JsonColumn>
  created_at: Generated<Timestamp>
  updated_at: Generated<Timestamp>
  last_run_at: Timestamp | null
}

export interface SearchDocumentsTable {
  id: Generated<string>
  object_id: string | null
  source_revision_id: string | null
  kind: 'entity' | 'source' | 'definition'
  title: string
  body: Generated<string>
  search_vector: ColumnType<string | null, never, never>
  updated_at: Generated<Timestamp>
  content_hash: string
}

export interface EmbeddingsTable {
  id: Generated<string>
  owner_kind: 'entity' | 'source_revision' | 'definition' | 'definition_revision'
  owner_id: string
  model: string
  dimensions: number
  vector: number[]
  content_hash: string
  created_at: Generated<Timestamp>
}

export interface UsersTable {
  id: Generated<string>
  username: string
  display_name: string
  password_hash: string
  timezone: Generated<string>
  locale: Generated<string>
  base_currency: Generated<string>
  created_at: Generated<Timestamp>
  updated_at: Generated<Timestamp>
  last_login_at: Timestamp | null
}

export interface SessionsTable {
  id: Generated<string>
  user_id: string
  token_hash: string
  created_at: Generated<Timestamp>
  last_seen_at: Generated<Timestamp>
  expires_at: Timestamp
  ip: string | null
  user_agent: string | null
}

export interface ApiTokensTable {
  id: Generated<string>
  user_id: string
  name: string
  token_hash: string
  scopes: Generated<string[]>
  created_at: Generated<Timestamp>
  last_used_at: Timestamp | null
  expires_at: Timestamp | null
  revoked_at: Timestamp | null
}

export interface AppSettingsTable {
  key: string
  value: JsonColumn
  updated_at: Generated<Timestamp>
}

export interface IndexStateTable {
  id: Generated<number>
  generation: Generated<number>
  last_indexed_at: Timestamp | null
  dirty: Generated<boolean>
  last_error: string | null
}

export interface DeletionEventsTable {
  id: Generated<string>
  object_id: string
  object_kind: string
  object_label: string | null
  mode: string
  changeset_id: string | null
  deleted_at: Generated<Timestamp>
}

export interface Database {
  objects: ObjectsTable
  entities: EntitiesTable
  changesets: ChangesetsTable
  change_items: ChangeItemsTable
  definitions: DefinitionsTable
  definition_revisions: DefinitionRevisionsTable
  identity_aliases: IdentityAliasesTable
  identity_mappings: IdentityMappingsTable
  identity_distinctions: IdentityDistinctionsTable
  derivations: DerivationsTable
  derivation_premises: DerivationPremisesTable
  understanding_state: UnderstandingStateTable
  capture_threads: CaptureThreadsTable
  conversation_messages: ConversationMessagesTable
  portrait_lines: PortraitLinesTable
  portrait_evidence: PortraitEvidenceTable
  portrait_state: PortraitStateTable
  sources: SourcesTable
  source_revisions: SourceRevisionsTable
  artifacts: ArtifactsTable
  values: ValuesTable
  relations: RelationsTable
  relation_revisions: RelationRevisionsTable
  relation_participants: RelationParticipantsTable
  propositions: PropositionsTable
  assertions: AssertionsTable
  assertion_revisions: AssertionRevisionsTable
  assertion_contexts: AssertionContextsTable
  evidence: EvidenceTable
  interpretation_attempts: InterpretationAttemptsTable
  proposals: ProposalsTable
  clarifications: ClarificationsTable
  ingestion_runs: IngestionRunsTable
  ingestion_segments: IngestionSegmentsTable
  ingestion_run_entities: IngestionRunEntitiesTable
  jobs: JobsTable
  saved_queries: SavedQueriesTable
  search_documents: SearchDocumentsTable
  embeddings: EmbeddingsTable
  users: UsersTable
  sessions: SessionsTable
  api_tokens: ApiTokensTable
  app_settings: AppSettingsTable
  index_state: IndexStateTable
  deletion_events: DeletionEventsTable
}

export interface ObjectLabelRow {
  id: string
  kind: Database['objects']['kind']
  label: string
}
