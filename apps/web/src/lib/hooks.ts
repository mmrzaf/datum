import type {
  ApiTokenCreate,
  CaptureRequest,
  ConversationMessage,
  ConversationPage,
  FoundationRequest,
  GraphRequest,
  KnowledgeCommand,
  ProposalUpdateRequest,
  RunCommandsRequest,
  SavedQueryRequest,
  SearchRequest,
  SettingsUpdate,
  SetupRequest,
  TimelineRequest,
  TrailEntry,
  WritingRequest,
} from '@datum/contracts'
import {
  type InfiniteData,
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
} from '@tanstack/react-query'
import { api, invalidateKnowledge, queryClient } from './api'
import { clearBrowserDrafts } from './drafts'

export const queryKeys = {
  session: ['session'] as const,
  sources: ['sources'] as const,
  trail: ['trail'] as const,
  conversation: ['conversation'] as const,
  portrait: ['portrait'] as const,
  clarifications: ['clarifications'] as const,
  foundations: ['foundations'] as const,
  foundation: (id: string) => ['foundation', id] as const,
  status: ['status'] as const,
  brief: (window: string) => ['brief', window] as const,
  dossier: (id: string) => ['dossier', id] as const,
  possibleConnections: (id: string) => ['possible-connections', id] as const,
  provenance: (id: string) => ['provenance', id] as const,
  jobs: ['jobs'] as const,
  settings: ['settings'] as const,
  browse: ['browse'] as const,
  object: (id: string) => ['object', id] as const,
  definitions: ['definitions'] as const,
  review: ['review'] as const,
  proposals: ['proposals'] as const,
  proposal: (id: string) => ['proposal', id] as const,
  finance: ['finance'] as const,
  commitments: ['commitments'] as const,
  tasks: ['tasks'] as const,
  views: ['views'] as const,
  view: (id: string) => ['view', id] as const,
  attempt: (id: string) => ['attempt', id] as const,
}

export function useSession() {
  return useQuery({
    queryKey: queryKeys.session,
    queryFn: () => api.session(),
    staleTime: 30_000,
    // A restart or a dropped connection must not leave the shell on its error
    // screen until the owner reloads by hand.
    refetchInterval: (query) => (query.state.status === 'error' ? 10_000 : false),
  })
}

export function useSources() {
  return useQuery({
    queryKey: queryKeys.sources,
    queryFn: () => api.sources(20),
  })
}

const settlingNote = (entry: TrailEntry): boolean =>
  entry.state === 'reading' || entry.state === 'review' || entry.state === 'clarify'

export function useTrail(limit = 24) {
  return useQuery({
    queryKey: [...queryKeys.trail, limit],
    queryFn: () => api.trail({ limit }),
    refetchInterval: ({ state: { data } }) =>
      data?.more || data?.entries.some(settlingNote) ? 2_500 : 30_000,
  })
}

/** Every note, latest first, a page at a time. */
export function useNotes() {
  return useInfiniteQuery({
    queryKey: [...queryKeys.trail, 'all'],
    queryFn: ({ pageParam }) =>
      api.trail({ limit: 30, ...(pageParam ? { before: pageParam } : {}) }),
    initialPageParam: null as string | null,
    getNextPageParam: (page) =>
      page.entries.length === 30 ? (page.entries.at(-1)?.source.id ?? null) : null,
    refetchInterval: (query) =>
      query.state.data?.pages.some(
        (page) => page.more || page.entries.some((entry) => entry.state === 'reading'),
      )
        ? 2_500
        : 60_000,
  })
}

export function useFoundations() {
  return useQuery({
    queryKey: queryKeys.foundations,
    queryFn: () => api.foundations(),
    refetchInterval: (query) => {
      const runs = query.state.data?.runs ?? []
      return runs.some((run) => run.status === 'queued' || run.status === 'running')
        ? 2_500
        : 30_000
    },
  })
}

export function useFoundation(id: string) {
  return useQuery({
    queryKey: queryKeys.foundation(id),
    queryFn: () => api.foundation(id),
    enabled: !!id,
    refetchInterval: (query) => {
      const status = query.state.data?.status
      return status === 'queued' || status === 'running' ? 2_000 : 30_000
    },
  })
}

export function useStartFoundation() {
  return useMutation({
    mutationFn: ({ body, idempotencyKey }: { body: FoundationRequest; idempotencyKey: string }) =>
      api.startFoundation(body, idempotencyKey),
    onSuccess: () => invalidateKnowledge(),
  })
}

export function useCancelFoundation() {
  return useMutation({
    mutationFn: (id: string) => api.cancelFoundation(id),
    onSuccess: (run) => {
      queryClient.setQueryData(queryKeys.foundation(run.id), run)
      invalidateKnowledge()
    },
  })
}

export function useResumeFoundation() {
  return useMutation({
    mutationFn: (id: string) => api.resumeFoundation(id),
    onSuccess: (run) => {
      queryClient.setQueryData(queryKeys.foundation(run.id), run)
      invalidateKnowledge()
    },
  })
}

export function useReprocessFoundation() {
  return useMutation({
    mutationFn: (id: string) => api.reprocessFoundation(id),
    onSuccess: (run) => {
      queryClient.setQueryData(queryKeys.foundation(run.id), run)
      invalidateKnowledge()
    },
  })
}

export function useClarifications(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.clarifications,
    queryFn: () => api.clarifications('open'),
    enabled: options.enabled ?? true,
  })
}

export function useAnswerClarification() {
  return useMutation({
    mutationFn: ({ id, answer }: { id: string; answer: string }) =>
      api.answerClarification(id, answer),
    onSuccess: () => invalidateKnowledge(),
  })
}

export function useSkipClarification() {
  return useMutation({
    mutationFn: (id: string) => api.skipClarification(id),
    onSuccess: () => invalidateKnowledge(),
  })
}

export function useStatus(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.status,
    queryFn: () => api.status(),
    refetchInterval: 60_000,
    enabled: options.enabled ?? true,
  })
}

export function useBrief(window: 'day' | 'week') {
  return useQuery({
    queryKey: queryKeys.brief(window),
    queryFn: () => api.brief(window),
    refetchInterval: 60_000,
  })
}

export function usePossibleConnections(id: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.possibleConnections(id),
    queryFn: () => api.possibleConnections(id),
    enabled: enabled && !!id,
  })
}

export function useDossier(id: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.dossier(id),
    queryFn: () => api.dossier(id),
    enabled: enabled && !!id,
  })
}

export function useProvenance(assertionId: string | null) {
  return useQuery({
    queryKey: queryKeys.provenance(assertionId ?? ''),
    queryFn: () => api.provenance(assertionId ?? ''),
    enabled: !!assertionId,
  })
}

export function useSettings() {
  return useQuery({ queryKey: queryKeys.settings, queryFn: () => api.settings() })
}

/** What to call something: the owner is always "You", everything else by its own name. */
export function useOwnerLabel(): (object: { id: string; label: string }) => string {
  const owner = useSettings().data?.ownerEntityId
  return (object) => (object.id === owner ? 'You' : object.label)
}

export function useJobs(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.jobs,
    queryFn: () => api.jobs(),
    refetchInterval: 5_000,
    enabled: options.enabled ?? true,
  })
}

export function useRetryJob() {
  return useMutation({
    mutationFn: (id: string) => api.retryJob(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.jobs }),
  })
}

export function useCancelJob() {
  return useMutation({
    mutationFn: (id: string) => api.cancelJob(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.jobs }),
  })
}

export function useObject(id: string) {
  return useQuery({
    queryKey: queryKeys.object(id),
    queryFn: () => api.object(id),
    enabled: !!id,
  })
}

export function useBrowse() {
  return useQuery({ queryKey: queryKeys.browse, queryFn: () => api.browse() })
}

export function useDefinitions() {
  return useQuery({ queryKey: queryKeys.definitions, queryFn: () => api.definitions() })
}

export function useMerges() {
  return useQuery({ queryKey: ['merges'], queryFn: () => api.merges() })
}

export function useReview(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.review,
    queryFn: () => api.review(),
    enabled: options.enabled ?? true,
  })
}

/** What is waiting for a decision, counted once so the header and the Inbox always agree. */
export function useInboxCount(options: { enabled?: boolean } = {}) {
  const enabled = options.enabled ?? true
  const review = useReview({ enabled })
  const clarifications = useClarifications({ enabled })
  const definitions = useDefinitions()
  const known = new Set((definitions.data ?? []).map((definition) => definition.key))
  const counts = review.data?.counts
  const proposals = counts?.proposals ?? 0
  const conflicts = counts?.conflicts ?? 0
  // "Who is this?" asks both what an unknown is and whether two identities are one.
  const unresolved = (counts?.unresolved ?? 0) + (counts?.duplicates ?? 0)
  const suggestions = new Set(
    // Which suggestions are new is known only with the types at hand.
    ((definitions.data && review.data?.suggestedDefinitions) || [])
      .filter((suggestion) => !known.has(suggestion.key))
      .map((suggestion) => suggestion.key),
  ).size
  const questions = clarifications.data?.length ?? 0
  // Worth a look, never waiting on a decision, so not counted as open.
  const connections = counts?.connections ?? 0
  return {
    /** Everything has been counted, so nothing waiting really means nothing. */
    ready: Boolean(review.data && clarifications.data && definitions.data),
    connections,
    proposals,
    conflicts,
    unresolved,
    suggestions,
    questions,
    total: proposals + conflicts + unresolved + suggestions + questions,
  }
}

export function useProposals() {
  return useQuery({ queryKey: queryKeys.proposals, queryFn: () => api.proposals() })
}

export function useProposal(id: string) {
  return useQuery({
    queryKey: queryKeys.proposal(id),
    queryFn: () => api.proposal(id),
    enabled: !!id,
  })
}

export function useFinance() {
  return useQuery({ queryKey: queryKeys.finance, queryFn: () => api.finance() })
}

export function useCommitments() {
  return useQuery({ queryKey: queryKeys.commitments, queryFn: () => api.commitments() })
}

export function useTasks() {
  return useQuery({ queryKey: queryKeys.tasks, queryFn: () => api.tasks() })
}

export function useViews() {
  return useQuery({ queryKey: queryKeys.views, queryFn: () => api.views() })
}

export function useView(id: string) {
  return useQuery({
    queryKey: queryKeys.view(id),
    queryFn: () => api.view(id),
    enabled: !!id,
  })
}

export function useAttempt(id: string | null) {
  return useQuery({
    queryKey: queryKeys.attempt(id ?? ''),
    queryFn: () => api.attempt(id ?? ''),
    enabled: !!id,
    refetchInterval: (query) => {
      const status = query.state.data?.status
      return status === 'pending' || status === 'running' ? 1200 : false
    },
  })
}

export function useSetup() {
  return useMutation({
    mutationFn: (body: SetupRequest) => api.setup(body),
    onSuccess: () => {
      void queryClient.invalidateQueries()
    },
  })
}

export function useLogin() {
  return useMutation({
    mutationFn: (password: string) => api.login(password),
    onSuccess: () => {
      void queryClient.invalidateQueries()
    },
  })
}

export function useLogout() {
  return useMutation({
    mutationFn: () => api.logout(),
    onSuccess: () => {
      queryClient.clear()
      clearBrowserDrafts()
    },
  })
}

export function useUploadArtifact() {
  return useMutation({ mutationFn: (file: File) => api.uploadArtifact(file) })
}

export function useInterpretSource() {
  return useMutation({
    mutationFn: (sourceId: string) => api.interpretSource(sourceId),
    onSuccess: () => invalidateKnowledge(),
  })
}

export function useCapture() {
  return useMutation({
    mutationFn: ({ body, idempotencyKey }: { body: CaptureRequest; idempotencyKey: string }) =>
      api.capture(body, idempotencyKey),
    onSuccess: () => {
      invalidateKnowledge()
      void queryClient.invalidateQueries({ queryKey: queryKeys.sources })
    },
  })
}

export function useCommands() {
  return useMutation({
    mutationFn: (body: RunCommandsRequest) => api.commands(body),
    onSuccess: () => invalidateKnowledge(),
  })
}

export function useCommand() {
  return useMutation({
    mutationFn: (command: KnowledgeCommand) => api.command(command),
    onSuccess: () => invalidateKnowledge(),
  })
}

export function useCreateTask() {
  return useMutation({
    mutationFn: (body: { label: string; description?: string; due?: string }) =>
      api.createTask(body),
    onSuccess: () => invalidateKnowledge(),
  })
}

export function useRecordPayment() {
  return useMutation({
    mutationFn: (body: {
      obligationId: string
      amount: { kind: 'money'; amount: string; currency: string }
      paidAt: string
      note?: string
    }) => api.recordPayment(body),
    onSuccess: () => invalidateKnowledge(),
  })
}

export function useCompleteCommitment() {
  return useMutation({
    mutationFn: ({ id, completedAt, note }: { id: string; completedAt: string; note?: string }) =>
      api.completeCommitment(id, completedAt, note),
    onSuccess: () => invalidateKnowledge(),
  })
}

export function useApproveProposal() {
  return useMutation({
    mutationFn: (id: string) => api.approveProposal(id),
    onSuccess: () => invalidateKnowledge(),
  })
}

export function useUpdateProposal() {
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: ProposalUpdateRequest }) =>
      api.updateProposal(id, body),
    onSuccess: (proposal) => {
      queryClient.setQueryData(queryKeys.proposal(proposal.id), proposal)
      invalidateKnowledge()
    },
  })
}

export function useReviseProposal() {
  return useMutation({
    mutationFn: ({
      id,
      instruction,
      signal,
    }: {
      id: string
      instruction: string
      signal?: AbortSignal
    }) => api.reviseProposal(id, instruction, signal ? { signal } : {}),
    onSuccess: (proposal) => {
      queryClient.setQueryData(queryKeys.proposal(proposal.id), proposal)
      invalidateKnowledge()
    },
  })
}

export function usePruneInvalidProposal() {
  return useMutation({
    mutationFn: (id: string) => api.pruneInvalidProposal(id),
    onSuccess: (proposal) => {
      queryClient.setQueryData(queryKeys.proposal(proposal.id), proposal)
      invalidateKnowledge()
    },
  })
}

export function useRejectProposal() {
  return useMutation({
    mutationFn: ({ id, note }: { id: string; note?: string }) => api.rejectProposal(id, note),
    onSuccess: () => invalidateKnowledge(),
  })
}

export function useUpdateSettings() {
  return useMutation({
    mutationFn: (body: SettingsUpdate) => api.updateSettings(body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.settings })
      void queryClient.invalidateQueries({ queryKey: queryKeys.session })
    },
  })
}

export function useCreateView() {
  return useMutation({
    mutationFn: (body: SavedQueryRequest) => api.createView(body),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.views }),
  })
}

export function useUpdateView(id: string) {
  return useMutation({
    mutationFn: (body: SavedQueryRequest) => api.updateView(id, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.views })
      void queryClient.invalidateQueries({ queryKey: queryKeys.view(id) })
      void queryClient.invalidateQueries({ queryKey: ['view-run', id] })
    },
  })
}

export function useDeleteView() {
  return useMutation({
    mutationFn: (id: string) => api.deleteView(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.views }),
  })
}

export function useSearchMutation() {
  return useMutation({ mutationFn: (body: SearchRequest) => api.search(body) })
}

export function useGraphQuery(request: GraphRequest | null) {
  return useQuery({
    queryKey: ['graph', request],
    queryFn: () => api.graph(request as GraphRequest),
    enabled: !!request,
    // Widening or expanding keeps the current picture on screen while the next one loads.
    placeholderData: keepPreviousData,
  })
}

export function useTimelineQuery(request: TimelineRequest, enabled = true) {
  return useQuery({
    queryKey: ['timeline', request],
    queryFn: () => api.timeline(request),
    enabled,
  })
}

export function useMergePreview(fromId: string, intoId: string) {
  return useQuery({
    queryKey: ['merge-preview', fromId, intoId],
    queryFn: () => api.mergePreview(fromId, intoId),
    enabled: !!fromId && !!intoId && fromId !== intoId,
  })
}

export function useTokens() {
  return useQuery({ queryKey: ['tokens'], queryFn: () => api.tokens() })
}

export function useCreateToken() {
  return useMutation({
    mutationFn: (body: ApiTokenCreate) => api.createToken(body),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['tokens'] }),
  })
}

export function useCreateCalendarToken() {
  return useMutation({
    mutationFn: () => api.createCalendarToken(),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['tokens'] }),
  })
}

export function useGenerateArticle() {
  return useMutation({
    mutationFn: (body: WritingRequest) => api.generateArticle(body),
  })
}

export function useRevokeToken() {
  return useMutation({
    mutationFn: (id: string) => api.revokeToken(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['tokens'] }),
  })
}

/** The whole conversation, newest page first in the cache and read backwards from there. */
export function useConversation() {
  return useInfiniteQuery({
    queryKey: queryKeys.conversation,
    queryFn: ({ pageParam }) => api.conversation(pageParam ? { before: pageParam } : {}),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.before,
    refetchInterval: (query) => {
      const messages = query.state.data?.pages.flatMap((page) => page.messages) ?? []
      return messages.some(
        (message) =>
          message.state === 'writing' ||
          message.note?.keeping === 'deciding' ||
          message.note?.entry?.state === 'reading',
      )
        ? 2_500
        : 60_000
    },
  })
}

type ConversationCache = InfiniteData<ConversationPage, string | null>

/** Puts a message into the cached conversation: in place if it is there, at the end if new. */
export function placeMessage(message: ConversationMessage): void {
  queryClient.setQueryData<ConversationCache>(queryKeys.conversation, (current) => {
    const [latest, ...older] = current?.pages ?? [{ messages: [], before: null }]
    if (!latest) return current
    const known = current?.pages.some((page) =>
      page.messages.some((item) => item.id === message.id),
    )
    const pages = known
      ? [latest, ...older].map((page) => ({
          ...page,
          messages: page.messages.map((item) => (item.id === message.id ? message : item)),
        }))
      : [
          {
            ...latest,
            messages: [
              // A second answer takes the place of the first.
              ...latest.messages.filter(
                (item) => !message.replyTo || item.replyTo !== message.replyTo,
              ),
              message,
            ],
          },
          ...older,
        ]
    return { pages, pageParams: current?.pageParams ?? [null] }
  })
}

export function useKeepMessage() {
  return useMutation({
    mutationFn: ({ id, keep }: { id: string; keep: boolean }) => api.keepMessage(id, keep),
    onSuccess: (message) => {
      placeMessage(message)
      invalidateKnowledge()
    },
  })
}

export function useRemoveMessage() {
  return useMutation({
    mutationFn: (id: string) => api.removeMessage(id),
    onSuccess: () => invalidateKnowledge(),
  })
}

export function usePortrait() {
  return useQuery({
    queryKey: queryKeys.portrait,
    queryFn: () => api.portrait(),
    refetchInterval: (query) => (query.state.data?.refreshing ? 2_500 : false),
  })
}

export function useRefreshPortrait() {
  return useMutation({
    mutationFn: () => api.refreshPortrait(),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.portrait }),
  })
}

export function useRejectPortraitLine() {
  return useMutation({
    mutationFn: (id: string) => api.rejectPortraitLine(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.portrait }),
  })
}

/**
 * Search that answers at once with word matches and then upgrades to the
 * combined word-and-meaning ranking when a semantic model is available, so a
 * slow embedding call never holds the results back.
 */
export function useProgressiveSearch(request: Omit<SearchRequest, 'mode'>, enabled = true) {
  const status = useStatus()
  const semantic = !!status.data?.ai.semanticSearchAvailable
  const active = enabled && request.query.trim().length > 0
  const quick = useQuery({
    queryKey: ['search', 'lexical', request],
    queryFn: () => api.search({ ...request, mode: 'lexical' }),
    enabled: active,
    staleTime: 20_000,
  })
  const deep = useQuery({
    queryKey: ['search', 'hybrid', request],
    queryFn: () => api.search({ ...request, mode: 'hybrid' }),
    enabled: active && semantic,
    staleTime: 20_000,
  })
  const result = deep.data ? deep : quick
  return {
    data: result.data,
    isLoading: quick.isLoading,
    isError: quick.isError && !deep.data,
    error: quick.error,
    upgrading: semantic && deep.isFetching && !deep.data,
  }
}
