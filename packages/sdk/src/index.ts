import type {
  ApiErrorBody,
  ApiTokenCreate,
  ApiTokenView,
  AppStatus,
  BriefResponse,
  BriefWindow,
  BrowseResponse,
  CalendarFeedToken,
  CaptureRequest,
  CaptureResponse,
  ClarificationView,
  CommandOutcome,
  CommitmentsResponse,
  ConversationEvent,
  ConversationMessage,
  ConversationPage,
  ConversationSayRequest,
  DefinitionSummaryView,
  DeletionPreview,
  FinancialSummary,
  FoundationRequest,
  FoundationResponse,
  FoundationRunDetail,
  FoundationRunListResponse,
  GraphRequest,
  GraphViewResponse,
  IdentityMergeView,
  InterpretationAttemptSummary,
  JobSummary,
  KnowledgeCommand,
  MergePreview,
  ObjectDetail,
  ObjectDossier,
  ObjectSummary,
  OwnerDossier,
  Portrait,
  PossibleConnection,
  ProposalDetail,
  ProposalSummary,
  ProposalUpdateRequest,
  ProvenanceView,
  QueryResult,
  RelationDedupeReport,
  ReviewResponse,
  RunCommandsRequest,
  SavedQueryRequest,
  SavedQueryView,
  SavedViewRun,
  SearchRequest,
  SearchResponse,
  SessionInfo,
  SettingsUpdate,
  SettingsView,
  SetupRequest,
  TasksResponse,
  TimelineRequest,
  TimelineResponse,
  TrailResponse,
  WritingArticle,
  WritingRequest,
} from '@datum/contracts'

export class DatumApiError extends Error {
  readonly code: string
  readonly status: number
  readonly details: unknown | undefined
  readonly correlationId: string | undefined

  constructor(
    code: string,
    message: string,
    options: { status: number; details?: unknown; correlationId?: string },
  ) {
    super(message)
    this.name = 'DatumApiError'
    this.code = code
    this.status = options.status
    this.details = options.details
    this.correlationId = options.correlationId
  }
}

export interface DatumClientOptions {
  baseUrl?: string
  token?: string
  fetch?: typeof fetch
}

export interface ConversationHandlers {
  onEvent: (event: ConversationEvent) => void
  /** Stops following the reply; Datum finishes writing it all the same. */
  signal?: AbortSignal
}

export class DatumClient {
  private readonly baseUrl: string
  private readonly token: string | undefined
  private readonly fetchImpl: typeof fetch

  constructor(options: DatumClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '')
    this.token = options.token
    this.fetchImpl = (options.fetch ?? globalThis.fetch).bind(globalThis)
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
    extraHeaders: Record<string, string> = {},
  ): Promise<T> {
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...extraHeaders,
    }
    if (this.token) headers.authorization = `Bearer ${this.token}`
    if (init.body && !(init.body instanceof FormData) && !headers['content-type']) {
      headers['content-type'] = 'application/json'
    }
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
      credentials: 'same-origin',
    })
    if (!response.ok) {
      let body: ApiErrorBody | null = null
      try {
        body = (await response.json()) as ApiErrorBody
      } catch {
        // Non-JSON failure; keep a generic message.
      }
      throw new DatumApiError(
        body?.error.code ?? `HTTP_${response.status}`,
        body?.error.message ?? `Request failed with status ${response.status}`,
        {
          status: response.status,
          ...(body?.error.details !== undefined ? { details: body.error.details } : {}),
          ...(body?.error.correlationId ? { correlationId: body.error.correlationId } : {}),
        },
      )
    }
    if (response.status === 204) return undefined as T
    return (await response.json()) as T
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>(path)
  }

  post<T>(path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
    return this.request<T>(
      path,
      { method: 'POST', ...(body !== undefined ? { body: JSON.stringify(body) } : {}) },
      headers,
    )
  }

  put<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, { method: 'PUT', body: JSON.stringify(body) })
  }

  delete<T>(path: string): Promise<T> {
    return this.request<T>(path, { method: 'DELETE' })
  }

  async upload<T>(path: string, file: File): Promise<T> {
    const form = new FormData()
    form.append('file', file)
    return this.request<T>(path, { method: 'POST', body: form })
  }

  session(): Promise<SessionInfo> {
    return this.get<SessionInfo>('/api/session')
  }

  setup(body: SetupRequest): Promise<SessionInfo> {
    return this.post<SessionInfo>('/api/setup', body)
  }

  login(password: string): Promise<SessionInfo> {
    return this.post<SessionInfo>('/api/login', { password })
  }

  logout(): Promise<{ ok: boolean }> {
    return this.post<{ ok: boolean }>('/api/logout')
  }

  changePassword(currentPassword: string, newPassword: string): Promise<{ ok: boolean }> {
    return this.post<{ ok: boolean }>('/api/password', { currentPassword, newPassword })
  }

  settings(): Promise<SettingsView> {
    return this.get<SettingsView>('/api/settings')
  }

  updateSettings(body: SettingsUpdate): Promise<SettingsView> {
    return this.put<SettingsView>('/api/settings', body)
  }

  status(): Promise<AppStatus> {
    return this.get<AppStatus>('/api/status')
  }

  brief(window: BriefWindow = 'day'): Promise<BriefResponse> {
    return this.get<BriefResponse>(`/api/brief?window=${window}`)
  }

  dossier(id: string): Promise<ObjectDossier> {
    return this.get<ObjectDossier>(`/api/objects/${id}/dossier`)
  }

  provenance(assertionId: string): Promise<ProvenanceView> {
    return this.get<ProvenanceView>(`/api/assertions/${assertionId}/provenance`)
  }

  markSourceOpened(id: string): Promise<{ ok: boolean }> {
    return this.post<{ ok: boolean }>(`/api/sources/${id}/opened`)
  }

  createCalendarToken(): Promise<CalendarFeedToken> {
    return this.post<CalendarFeedToken>('/api/calendar/token')
  }

  jobs(limit = 30): Promise<{ jobs: JobSummary[] }> {
    return this.get<{ jobs: JobSummary[] }>(`/api/jobs?limit=${limit}`)
  }

  retryJob(id: string): Promise<{ ok: boolean }> {
    return this.post<{ ok: boolean }>(`/api/jobs/${id}/retry`)
  }

  cancelJob(id: string): Promise<{ ok: boolean }> {
    return this.post<{ ok: boolean }>(`/api/jobs/${id}/cancel`)
  }

  capture(body: CaptureRequest, idempotencyKey: string): Promise<CaptureResponse> {
    return this.post<CaptureResponse>('/api/captures', body, {
      'idempotency-key': idempotencyKey,
    })
  }

  startFoundation(body: FoundationRequest, idempotencyKey: string): Promise<FoundationResponse> {
    return this.post<FoundationResponse>('/api/foundations', body, {
      'idempotency-key': idempotencyKey,
    })
  }

  foundations(): Promise<FoundationRunListResponse> {
    return this.get<FoundationRunListResponse>('/api/foundations')
  }

  foundation(id: string): Promise<FoundationRunDetail> {
    return this.get<FoundationRunDetail>(`/api/foundations/${id}`)
  }

  cancelFoundation(id: string): Promise<FoundationRunDetail> {
    return this.post<FoundationRunDetail>(`/api/foundations/${id}/cancel`)
  }

  resumeFoundation(id: string): Promise<FoundationRunDetail> {
    return this.post<FoundationRunDetail>(`/api/foundations/${id}/resume`)
  }

  reprocessFoundation(id: string): Promise<FoundationRunDetail> {
    return this.post<FoundationRunDetail>(`/api/foundations/${id}/reprocess`)
  }

  ownerDossier(): Promise<OwnerDossier> {
    return this.get<OwnerDossier>('/api/writing/dossier')
  }

  generateArticle(body: WritingRequest): Promise<WritingArticle> {
    return this.post<WritingArticle>('/api/writing/article', body)
  }

  interpretSource(sourceId: string): Promise<{ attemptId: string | null; status: string }> {
    return this.post(`/api/sources/${sourceId}/interpret`)
  }

  attempt(id: string): Promise<InterpretationAttemptSummary> {
    return this.get<InterpretationAttemptSummary>(`/api/attempts/${id}`)
  }

  cancelAttempt(id: string): Promise<{ ok: boolean }> {
    return this.post<{ ok: boolean }>(`/api/attempts/${id}/cancel`)
  }

  proposals(): Promise<ProposalSummary[]> {
    return this.get<ProposalSummary[]>('/api/proposals')
  }

  proposal(id: string): Promise<ProposalDetail> {
    return this.get<ProposalDetail>(`/api/proposals/${id}`)
  }

  updateProposal(id: string, body: ProposalUpdateRequest): Promise<ProposalDetail> {
    return this.put<ProposalDetail>(`/api/proposals/${id}`, body)
  }

  reviseProposal(
    id: string,
    instruction: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ProposalDetail> {
    return this.request<ProposalDetail>(`/api/proposals/${id}/revise`, {
      method: 'POST',
      body: JSON.stringify({ instruction }),
      ...(options.signal ? { signal: options.signal } : {}),
    })
  }

  pruneInvalidProposal(id: string): Promise<ProposalDetail> {
    return this.post<ProposalDetail>(`/api/proposals/${id}/prune-invalid`)
  }

  approveProposal(id: string): Promise<{
    changesetId: string
    affectedObjects: Array<{ id: string; kind: string; label: string }>
    warnings: Array<{ code: string; message: string }>
  }> {
    return this.post(`/api/proposals/${id}/approve`)
  }

  rejectProposal(id: string, note?: string): Promise<{ ok: boolean }> {
    return this.post<{ ok: boolean }>(`/api/proposals/${id}/reject`, { note })
  }

  sources(limit = 20): Promise<ObjectSummary[]> {
    return this.get<ObjectSummary[]>(`/api/sources?limit=${limit}`)
  }

  trail(options: { limit?: number; before?: string } = {}): Promise<TrailResponse> {
    const query = new URLSearchParams({ limit: String(options.limit ?? 24) })
    if (options.before) query.set('before', options.before)
    return this.get<TrailResponse>(`/api/trail?${query}`)
  }

  clarifications(status: 'open' | 'all' = 'open'): Promise<ClarificationView[]> {
    return this.get<ClarificationView[]>(`/api/clarifications?status=${status}`)
  }

  answerClarification(
    id: string,
    answer: string,
  ): Promise<{
    clarificationId: string
    sourceId: string
    attemptId?: string
    interpretation: 'queued' | 'disabled'
  }> {
    return this.post(`/api/clarifications/${id}/answer`, { answer })
  }

  skipClarification(id: string): Promise<{ ok: boolean }> {
    return this.post<{ ok: boolean }>(`/api/clarifications/${id}/skip`)
  }

  uploadArtifact(file: File): Promise<{
    id: string
    filename: string
    mediaType: string
    size: number
    sha256: string
  }> {
    return this.upload('/api/artifacts', file)
  }

  source(id: string): Promise<ObjectDetail> {
    return this.get<ObjectDetail>(`/api/sources/${id}`)
  }

  object(id: string): Promise<ObjectDetail> {
    return this.get<ObjectDetail>(`/api/objects/${id}`)
  }

  browse(): Promise<BrowseResponse> {
    return this.get<BrowseResponse>('/api/browse')
  }

  query(query: unknown): Promise<QueryResult> {
    return this.post<QueryResult>('/api/query', { query })
  }

  querySchema(): Promise<unknown> {
    return this.get<unknown>('/api/query/schema')
  }

  search(body: SearchRequest): Promise<SearchResponse> {
    return this.post<SearchResponse>('/api/search', body)
  }

  graph(body: GraphRequest): Promise<GraphViewResponse> {
    return this.post<GraphViewResponse>('/api/graph', body)
  }

  timeline(body: TimelineRequest): Promise<TimelineResponse> {
    return this.post<TimelineResponse>('/api/timeline', body)
  }

  commands(body: RunCommandsRequest): Promise<CommandOutcome> {
    return this.post<CommandOutcome>('/api/commands', body, {
      'idempotency-key': body.idempotencyKey,
    })
  }

  command(kind: KnowledgeCommand, idempotencyKey = crypto.randomUUID()): Promise<CommandOutcome> {
    return this.commands({ commands: [kind], idempotencyKey })
  }

  views(): Promise<SavedQueryView[]> {
    return this.get<SavedQueryView[]>('/api/views')
  }

  view(id: string): Promise<SavedQueryView> {
    return this.get<SavedQueryView>(`/api/views/${id}`)
  }

  createView(body: SavedQueryRequest): Promise<SavedQueryView> {
    return this.post<SavedQueryView>('/api/views', body)
  }

  updateView(id: string, body: SavedQueryRequest): Promise<SavedQueryView> {
    return this.put<SavedQueryView>(`/api/views/${id}`, body)
  }

  deleteView(id: string): Promise<{ ok: boolean }> {
    return this.delete<{ ok: boolean }>(`/api/views/${id}`)
  }

  runView(id: string): Promise<SavedViewRun> {
    return this.post<SavedViewRun>(`/api/views/${id}/run`)
  }

  definitions(): Promise<DefinitionSummaryView[]> {
    return this.get<DefinitionSummaryView[]>('/api/ontology')
  }

  definition(id: string): Promise<ObjectDetail> {
    return this.get<ObjectDetail>(`/api/ontology/${id}`)
  }

  definitionUsage(id: string): Promise<Array<{ kind: string; count: number }>> {
    return this.get<Array<{ kind: string; count: number }>>(`/api/ontology/${id}/usage`)
  }

  createDefinition(body: {
    definitionKind: 'entity_type' | 'relation_type' | 'property'
    key: string
    label: string
    description: string
    aliases: string[]
    body: unknown
    status: 'provisional' | 'active' | 'deprecated' | 'retired'
  }): Promise<CommandOutcome> {
    return this.post<CommandOutcome>('/api/ontology', body)
  }

  reviseDefinition(
    id: string,
    body: {
      expectedRevision: number
      label: string
      description: string
      aliases: string[]
      body: unknown
      status: 'provisional' | 'active' | 'deprecated' | 'retired'
      note: string
    },
  ): Promise<CommandOutcome> {
    return this.put<CommandOutcome>(`/api/ontology/${id}`, body)
  }

  setDefinitionStatus(
    id: string,
    status: 'provisional' | 'active' | 'deprecated' | 'retired',
    note?: string,
  ): Promise<CommandOutcome> {
    return this.post<CommandOutcome>(`/api/ontology/${id}/status`, { status, note })
  }

  review(): Promise<ReviewResponse> {
    return this.get<ReviewResponse>('/api/review')
  }

  conflicts(): Promise<ReviewResponse['conflicts']> {
    return this.get<ReviewResponse['conflicts']>('/api/review/conflicts')
  }

  finance(): Promise<FinancialSummary> {
    return this.get<FinancialSummary>('/api/finance')
  }

  commitments(): Promise<CommitmentsResponse> {
    return this.get<CommitmentsResponse>('/api/commitments')
  }

  tasks(): Promise<TasksResponse> {
    return this.get<TasksResponse>('/api/tasks')
  }

  createTask(body: {
    label: string
    description?: string
    due?: string
    projectIds?: string[]
  }): Promise<CommandOutcome> {
    return this.post<CommandOutcome>('/api/tasks', body)
  }

  recordPayment(body: {
    obligationId: string
    amount: { kind: 'money'; amount: string; currency: string }
    paidAt: string
    note?: string
  }): Promise<CommandOutcome> {
    return this.post<CommandOutcome>('/api/finance/payments', body)
  }

  completeCommitment(id: string, completedAt: string, note?: string): Promise<CommandOutcome> {
    return this.post<CommandOutcome>(`/api/commitments/${id}/complete`, { completedAt, note })
  }

  mergePreview(fromId: string, intoId: string): Promise<MergePreview> {
    return this.post<MergePreview>('/api/merge/preview', { fromId, intoId })
  }

  merge(fromId: string, intoId: string): Promise<CommandOutcome> {
    return this.post<CommandOutcome>('/api/merge', { fromId, intoId })
  }

  unmerge(mappingId: string): Promise<CommandOutcome> {
    return this.post<CommandOutcome>(`/api/unmerge/${mappingId}`)
  }

  /** Records that two identities are different, so they are never offered as one again. */
  markDistinct(firstId: string, secondId: string): Promise<CommandOutcome> {
    return this.commands({
      idempotencyKey: `distinct-${[firstId, secondId].sort().join('-')}`,
      commands: [{ kind: 'markDistinct', firstId, secondId }],
    })
  }

  /** What Datum worked out about an object, never facts until confirmed. */
  possibleConnections(objectId: string): Promise<{ items: PossibleConnection[]; total: number }> {
    return this.get(`/api/objects/${objectId}/possible-connections`)
  }

  /** The owner's answer: hold it true, hold it false, or look again later. */
  answerPossibleConnection(
    id: string,
    answer: 'confirm' | 'reject' | 'later',
  ): Promise<{ ok: true }> {
    return this.post<{ ok: true }>(`/api/possible-connections/${id}/${answer}`)
  }

  /** Looks across everything for connections no note states. */
  reflect(): Promise<{ jobId: string }> {
    return this.post<{ jobId: string }>('/api/reflect')
  }

  merges(): Promise<IdentityMergeView[]> {
    return this.get<IdentityMergeView[]>('/api/identity/merges')
  }

  splitEntity(
    id: string,
    body: {
      label: string
      typeKeys: string[]
      assertionIds: string[]
      participantIds?: string[]
      reason?: string
    },
  ): Promise<CommandOutcome> {
    return this.post<CommandOutcome>(`/api/entities/${id}/split`, body)
  }

  deletionPreview(id: string): Promise<DeletionPreview> {
    return this.get<DeletionPreview>(`/api/deletion/${id}/preview`)
  }

  deleteObject(id: string, confirmDependents: boolean, reason?: string): Promise<CommandOutcome> {
    return this.post<CommandOutcome>(`/api/deletion/${id}`, {
      mode: 'cascade',
      confirmDependents,
      reason,
    })
  }

  tokens(): Promise<ApiTokenView[]> {
    return this.get<ApiTokenView[]>('/api/tokens')
  }

  createToken(body: ApiTokenCreate): Promise<{ plaintextToken: string; token: ApiTokenView }> {
    return this.post('/api/tokens', body)
  }

  revokeToken(id: string): Promise<{ ok: boolean }> {
    return this.delete<{ ok: boolean }>(`/api/tokens/${id}`)
  }

  reindex(): Promise<{ indexed: number }> {
    return this.post<{ indexed: number }>('/api/maintenance/reindex')
  }

  dedupeRelations(): Promise<RelationDedupeReport> {
    return this.post<RelationDedupeReport>('/api/maintenance/relations/dedupe')
  }

  rebuildEmbeddings(): Promise<{ queued: boolean }> {
    return this.post<{ queued: boolean }>('/api/maintenance/embeddings')
  }

  indexStatus(): Promise<unknown> {
    return this.get('/api/maintenance/index-status')
  }

  async exportData(): Promise<Blob> {
    const response = await this.fetchImpl(`${this.baseUrl}/api/export`, {
      credentials: 'same-origin',
      headers: this.token ? { authorization: `Bearer ${this.token}` } : {},
    })
    if (!response.ok)
      throw new DatumApiError('EXPORT_FAILED', 'Export failed', { status: response.status })
    return await response.blob()
  }

  async importData(file: File, confirm?: string): Promise<unknown> {
    const form = new FormData()
    form.append('file', file)
    const params = new URLSearchParams()
    if (!confirm) params.set('dryRun', 'true')
    if (confirm) params.set('confirm', confirm)
    const response = await this.fetchImpl(`${this.baseUrl}/api/import?${params.toString()}`, {
      method: 'POST',
      body: form,
      credentials: 'same-origin',
      headers: this.token ? { authorization: `Bearer ${this.token}` } : {},
    })
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as ApiErrorBody | null
      throw new DatumApiError(
        body?.error.code ?? 'IMPORT_INVALID',
        body?.error.message ?? 'Import failed',
        { status: response.status, details: body?.error.details },
      )
    }
    return await response.json()
  }

  /** The conversation, latest page first; pass a page's `before` for what came earlier. */
  conversation(options: { before?: string; limit?: number } = {}): Promise<ConversationPage> {
    const query = new URLSearchParams()
    if (options.before) query.set('before', options.before)
    if (options.limit) query.set('limit', String(options.limit))
    return this.get<ConversationPage>(`/api/conversation${query.size ? `?${query}` : ''}`)
  }

  /** Says something and follows the reply as it is written. */
  say(body: ConversationSayRequest, handlers: ConversationHandlers): Promise<void> {
    return this.streamConversation('/api/conversation/messages', body, handlers)
  }

  /** Has the last thing said answered once more. */
  answerAgain(messageId: string, handlers: ConversationHandlers): Promise<void> {
    return this.streamConversation(`/api/conversation/messages/${messageId}/again`, {}, handlers)
  }

  stopReply(messageId: string): Promise<{ stopped: boolean }> {
    return this.post('/api/conversation/stop', { messageId })
  }

  /** Lets Datum speak first after a while away; null when it has nothing to bring up. */
  openConversation(): Promise<{ message: ConversationMessage | null }> {
    return this.post('/api/conversation/open')
  }

  /** Keeps what was said as a note, or lets it pass as talk. */
  keepMessage(messageId: string, keep: boolean): Promise<ConversationMessage> {
    return this.post(`/api/conversation/messages/${messageId}/keep`, { keep })
  }

  /** Removes a message and its reply, with the note it became. */
  removeMessage(messageId: string): Promise<{ ok: true }> {
    return this.request(`/api/conversation/messages/${messageId}`, { method: 'DELETE' })
  }

  portrait(): Promise<Portrait> {
    return this.get<Portrait>('/api/portrait')
  }

  refreshPortrait(): Promise<{ ok: true }> {
    return this.post('/api/portrait/refresh')
  }

  rejectPortraitLine(id: string): Promise<{ ok: true }> {
    return this.post(`/api/portrait/lines/${id}/reject`)
  }

  private async streamConversation(
    path: string,
    body: unknown,
    handlers: ConversationHandlers,
  ): Promise<void> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
      },
      body: JSON.stringify(body),
      credentials: 'same-origin',
      ...(handlers.signal ? { signal: handlers.signal } : {}),
    })
    if (!response.ok || !response.body) {
      const parsed = (await response.json().catch(() => null)) as ApiErrorBody | null
      throw new DatumApiError(
        parsed?.error.code ?? 'AI_UNAVAILABLE',
        parsed?.error.message ?? 'Datum could not be reached',
        { status: response.status },
      )
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const events = buffer.split('\n\n')
      buffer = events.pop() ?? ''
      for (const event of events) {
        const data = event
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim())
          .join('\n')
        if (!data) continue
        try {
          handlers.onEvent(JSON.parse(data) as ConversationEvent)
        } catch {
          // Ignore malformed keep-alive frames.
        }
      }
    }
  }
}

export function createBrowserClient(): DatumClient {
  return new DatumClient()
}
