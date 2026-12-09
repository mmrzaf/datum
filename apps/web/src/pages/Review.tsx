import type { ConflictGroup, PossibleDuplicate, ProposalSummary } from '@datum/contracts'
import { canCreateSuggestion } from '@datum/contracts'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { AlertTriangle, ArrowRight, BookOpen, Check, Inbox, Link2, Sparkles } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { ClarificationPrompt } from '../components/home/Clarification'
import { ObjectChip, StatusBadge } from '../components/knowledge'
import { AddTypeButton } from '../components/ontology/AddTypeButton'
import { DefinitionEditor } from '../components/ontology/DefinitionEditor'
import { ProposalDialog } from '../components/review/ProposalDialog'
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  EmptyState,
  FieldHint,
  Label,
  PageHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../components/ui'
import { PossibleConnectionCard } from '../components/understanding/PossibleConnectionCard'
import { api, invalidateKnowledge, queryClient } from '../lib/api'
import {
  useClarifications,
  useCommand,
  useDefinitions,
  useInboxCount,
  useMerges,
  useProposals,
  useReview,
} from '../lib/hooks'
import { plural, relativeTime } from '../lib/utils'

function ClassifyDialog({ entity }: { entity: { id: string; label: string } }): React.ReactElement {
  const definitions = useDefinitions()
  const command = useCommand()
  const [open, setOpen] = React.useState(false)
  const [typeKey, setTypeKey] = React.useState('')
  const [error, setError] = React.useState<string | null>(null)
  const options = (definitions.data ?? []).filter(
    (definition) => definition.kind === 'entity_type' && definition.status !== 'retired',
  )

  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    if (!typeKey) {
      setError('Choose a type first.')
      return
    }
    command.mutate(
      {
        kind: 'classifyEntity',
        subjectId: entity.id,
        typeKey,
        basis: 'stated',
        status: 'accepted',
        modality: 'actual',
        polarity: 'positive',
      },
      {
        onSuccess: () => {
          toast.success('Type set')
          setOpen(false)
          setTypeKey('')
        },
        onError: (mutationError) => setError(mutationError.message),
      },
    )
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setError(null)
      }}
    >
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        Classify
      </Button>
      <DialogContent
        title={`Classify ${entity.label}`}
        description="This sets what kind of thing it is. You can change it later."
      >
        <form className="space-y-4" onSubmit={submit}>
          <div>
            <Label>Entity type</Label>
            <Select value={typeKey} onValueChange={setTypeKey}>
              <SelectTrigger ariaLabel="Entity type">
                <SelectValue placeholder="Choose an entity type" />
              </SelectTrigger>
              <SelectContent>
                {options.map((definition) => (
                  <SelectItem key={definition.key} value={definition.key}>
                    {definition.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldHint>
              Only entity types are listed. If nothing fits, create a definition in the ontology
              first.
            </FieldHint>
          </div>
          {error ? <p className="text-sm text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={command.isPending || !typeKey}>
              {command.isPending ? <Spinner /> : null}
              Classify
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

type Suggestion = NonNullable<ReturnType<typeof useReview>['data']>['suggestedDefinitions'][number]

const SUGGESTION_KIND: Record<string, string> = {
  entity_type: 'A new kind of thing',
  relation_type: 'A new kind of connection',
  property: 'A new detail to record',
}

function TypeSuggestions({ suggestions }: { suggestions: Suggestion[] }): React.ReactElement {
  const definitions = useDefinitions()
  const known = new Set((definitions.data ?? []).map((definition) => definition.key))
  const groups = new Map<string, { suggestion: Suggestion; proposals: string[] }>()
  for (const suggestion of suggestions) {
    if (known.has(suggestion.key)) continue
    const group = groups.get(suggestion.key)
    if (group) group.proposals.push(suggestion.proposalId)
    else groups.set(suggestion.key, { suggestion, proposals: [suggestion.proposalId] })
  }
  if (!groups.size) {
    return (
      <div className="surface">
        <EmptyState
          icon={<Sparkles className="h-6 w-6" />}
          title="No new types suggested"
          description="When a note doesn’t fit any kind you have, Datum suggests one here. Only you add it."
        />
      </div>
    )
  }
  return (
    <div className="space-y-2">
      {[...groups.values()].map(({ suggestion, proposals }) => (
        <SuggestionCard key={suggestion.key} suggestion={suggestion} proposals={proposals} />
      ))}
    </div>
  )
}

function SuggestionCard({
  suggestion,
  proposals,
}: {
  suggestion: Suggestion
  proposals: string[]
}): React.ReactElement {
  const prefill = {
    kind: suggestion.kind,
    key: suggestion.key,
    label: suggestion.label,
    description: suggestion.description,
    parents: suggestion.parentKeys ?? [],
  }
  const [first] = proposals
  return (
    <div className="surface p-4">
      <div className="text-xs text-muted">{SUGGESTION_KIND[suggestion.kind] ?? 'A new type'}</div>
      <h3 className="mt-0.5 text-base font-medium text-ink">{suggestion.label}</h3>
      <p className="mt-1 text-sm text-muted">{suggestion.description}</p>
      {suggestion.rationale ? (
        <p className="mt-2 text-sm text-faint">Why it was suggested: {suggestion.rationale}</p>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {!canCreateSuggestion(suggestion) ? (
          <DefinitionEditor
            prefill={prefill}
            onSaved={() => {
              invalidateKnowledge()
              void queryClient.invalidateQueries({ queryKey: ['definitions'] })
            }}
            trigger={
              <Button variant="primary" size="sm">
                Set up this connection
              </Button>
            }
          />
        ) : (
          <AddTypeButton suggestion={suggestion} variant="primary" />
        )}
        {first ? (
          <Link
            to="/inbox"
            search={{ proposal: first }}
            className="text-sm text-muted hover:text-ink"
          >
            {proposals.length > 1 ? `See the ${proposals.length} findings` : 'See the finding'}
          </Link>
        ) : null}
      </div>
      {!canCreateSuggestion(suggestion) ? (
        <p className="mt-2 text-xs text-faint">
          A connection needs its roles (who plays what), so you choose those first.
        </p>
      ) : null}
    </div>
  )
}

function ProposalCard({
  proposal,
  onOpen,
}: {
  proposal: ProposalSummary
  onOpen: () => void
}): React.ReactElement {
  const added = proposal.autoApplied
    ? proposal.autoApplied.claims +
      proposal.autoApplied.relations +
      proposal.autoApplied.entities +
      proposal.autoApplied.updates
    : 0
  return (
    <div className="surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <span className="text-xs text-muted">{relativeTime(proposal.createdAt)}</span>
          <h3 className="mt-1 text-base font-medium text-ink">{proposal.sourceTitle}</h3>
          <p className="mt-1 line-clamp-2 text-sm text-muted">
            {proposal.summary || 'Findings are ready to review.'}
          </p>
          {proposal.ingestionRunId ? (
            <Link
              to="/imports/$id"
              params={{ id: proposal.ingestionRunId }}
              className="mt-1 inline-flex items-center gap-1 text-xs text-accent hover:underline"
            >
              <BookOpen className="h-3 w-3" />
              From a long text
            </Link>
          ) : null}
          <p className="mt-2 flex flex-wrap gap-x-2 text-sm text-muted">
            {[
              plural(proposal.entityCount, 'thing', 'things'),
              plural(proposal.relationCount, 'connection', 'connections'),
              plural(proposal.claimCount, 'fact', 'facts'),
              plural(proposal.updateCount, 'change', 'changes'),
            ]
              .filter(Boolean)
              .map((part) => (
                <span key={part}>{part}</span>
              ))}
            {proposal.unresolvedCount ? (
              <span className="font-medium text-warning">{proposal.unresolvedCount} to check</span>
            ) : null}
            {added > 0 ? <span className="text-success">{added} already added</span> : null}
            {!proposal.entityCount &&
            !proposal.relationCount &&
            !proposal.claimCount &&
            !proposal.updateCount &&
            !proposal.unresolvedCount &&
            !added ? (
              <span>Nothing clear was found</span>
            ) : null}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to="/"
            search={{
              ask: `Let's sort out this pending finding (${proposal.id}): ${proposal.summary || proposal.sourceTitle}`,
            }}
            className="text-sm text-accent hover:underline"
          >
            Talk about it
          </Link>
          <Button variant="secondary" size="sm" onClick={onOpen}>
            Review
            <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </div>
  )
}

function ConflictCard({ conflict }: { conflict: ConflictGroup }): React.ReactElement {
  const command = useCommand()
  return (
    <div className="surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <ObjectChip object={conflict.subject} />
          <Badge tone="danger">
            <AlertTriangle className="h-3 w-3" />
            {conflict.propertyLabel}
          </Badge>
        </div>
        <span className="text-xs text-faint">{conflict.reason}</span>
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {conflict.claims.map((claim) => (
          <div
            key={claim.assertionId}
            className="rounded-md border border-line bg-panel-sunken/50 p-3"
          >
            <div className="text-sm font-medium text-ink">{claim.display}</div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <StatusBadge status={claim.status} />
              <Badge tone="outline">{claim.basis}</Badge>
              <span className="text-xs text-faint">
                {claim.validity.kind === 'unknown' ? 'time unknown' : claim.validity.kind}
              </span>
            </div>
            {claim.evidence[0] ? (
              <blockquote className="mt-2 border-l-2 border-accent/40 pl-2 text-xs italic text-muted">
                “{claim.evidence[0].excerpt}”
              </blockquote>
            ) : null}
            <div className="mt-2 flex gap-2">
              <Link
                to="/objects/$id"
                params={{ id: claim.assertionId }}
                className="text-xs text-accent hover:underline"
              >
                Where from
              </Link>
              <button
                type="button"
                className="text-xs text-danger hover:underline"
                onClick={() => {
                  command.mutate(
                    {
                      kind: 'retractAssertion',
                      assertionId: claim.assertionId,
                      expectedRevision: claim.revision,
                      reason: 'Resolved a conflict in the review centre',
                    },
                    {
                      onSuccess: () => toast.success('Fact removed'),
                      onError: (error) => toast.error(error.message),
                    },
                  )
                }}
              >
                Remove this fact
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function PossibleDuplicateCard({
  duplicate,
}: {
  duplicate: PossibleDuplicate
}): React.ReactElement {
  const [busy, setBusy] = React.useState<'merge' | 'distinct' | null>(null)
  const decide = async (decision: 'merge' | 'distinct') => {
    setBusy(decision)
    try {
      if (decision === 'merge') {
        await api.merge(duplicate.merge.id, duplicate.keep.id)
        toast.success(`Merged into ${duplicate.keep.label}`)
      } else {
        await api.markDistinct(duplicate.keep.id, duplicate.merge.id)
        toast.success('Kept apart')
      }
      invalidateKnowledge()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(null)
    }
  }
  return (
    <div className="surface p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <Link
          to="/objects/$id"
          params={{ id: duplicate.merge.id }}
          className="font-medium text-ink hover:underline"
        >
          {duplicate.merge.label}
        </Link>
        <span className="text-faint">and</span>
        <Link
          to="/objects/$id"
          params={{ id: duplicate.keep.id }}
          className="font-medium text-ink hover:underline"
        >
          {duplicate.keep.label}
        </Link>
      </div>
      <ul className="mt-1.5 space-y-0.5 text-xs text-muted">
        {duplicate.reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" disabled={busy !== null} onClick={() => void decide('merge')}>
          {busy === 'merge' ? <Spinner /> : null}
          Same, keep {duplicate.keep.label}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={busy !== null}
          onClick={() => void decide('distinct')}
        >
          {busy === 'distinct' ? <Spinner /> : null}
          Different
        </Button>
      </div>
    </div>
  )
}

/** The owner's deep pass: look across everything, not just what the latest notes touched. */
function ReflectBar(): React.ReactElement {
  const [busy, setBusy] = React.useState(false)
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <p className="text-xs text-muted">
        Worked out from what you hold true. Nothing here is a fact until you confirm it.
      </p>
      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={async () => {
          setBusy(true)
          try {
            await api.reflect()
            toast.success('Looking across everything; new finds will appear here')
          } catch (error) {
            toast.error(error instanceof Error ? error.message : String(error))
          } finally {
            setBusy(false)
          }
        }}
      >
        {busy ? <Spinner /> : <Sparkles className="h-3.5 w-3.5" />}
        Reflect
      </Button>
    </div>
  )
}

export function InboxPage(): React.ReactElement {
  const review = useReview()
  const proposals = useProposals()
  const clarifications = useClarifications()
  const merges = useMerges()
  const search = useSearch({ from: '/inbox' })
  const navigate = useNavigate({ from: '/inbox' })
  const [openProposal, setOpenProposal] = React.useState<string | null>(search.proposal ?? null)
  React.useEffect(() => {
    setOpenProposal(search.proposal ?? null)
  }, [search.proposal])

  const openProposalById = (id: string) => {
    setOpenProposal(id)
    void navigate({ search: { proposal: id, tab }, replace: true })
  }

  const close = () => {
    setOpenProposal(null)
    void navigate({ search: { tab }, replace: true })
  }
  const changeTab = (next: string) => {
    void navigate({
      search: {
        tab: next as
          | 'proposals'
          | 'conflicts'
          | 'unresolved'
          | 'suggestions'
          | 'questions'
          | 'connections',
        ...(openProposal ? { proposal: openProposal } : {}),
      },
      replace: true,
    })
  }

  const count = useInboxCount()
  // With no tab chosen, open the first one that has something waiting.
  const tab =
    search.tab ??
    (count.proposals ? 'proposals' : null) ??
    (count.conflicts ? 'conflicts' : null) ??
    (count.unresolved ? 'unresolved' : null) ??
    (count.suggestions ? 'suggestions' : null) ??
    (count.questions ? 'questions' : null) ??
    'proposals'
  const pendingProposals = (proposals.data ?? []).filter(
    (proposal) => proposal.status === 'pending',
  )

  return (
    <div>
      <PageHeader
        title="Inbox"
        description="Only things that need a decision show up here. Everything else is saved without asking."
        actions={
          count.total > 0 ? (
            <Badge tone="accent">{count.total} open</Badge>
          ) : (
            <Badge tone="success">All clear</Badge>
          )
        }
      />
      <Tabs value={tab} onValueChange={changeTab}>
        <TabsList>
          <TabsTrigger value="proposals">
            Findings{' '}
            {count.proposals ? <span className="ml-1 text-faint">{count.proposals}</span> : null}
          </TabsTrigger>
          <TabsTrigger value="conflicts">
            Conflicts{' '}
            {count.conflicts ? <span className="ml-1 text-faint">{count.conflicts}</span> : null}
          </TabsTrigger>
          <TabsTrigger value="unresolved">
            Who is this?{' '}
            {count.unresolved ? <span className="ml-1 text-faint">{count.unresolved}</span> : null}
          </TabsTrigger>
          <TabsTrigger value="suggestions">
            New types{' '}
            {count.suggestions ? (
              <span className="ml-1 text-faint">{count.suggestions}</span>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="questions">
            Questions{' '}
            {count.questions ? <span className="ml-1 text-faint">{count.questions}</span> : null}
          </TabsTrigger>
          <TabsTrigger value="connections">
            Worth a look{' '}
            {count.connections ? (
              <span className="ml-1 text-faint">{count.connections}</span>
            ) : null}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="proposals">
          {proposals.isLoading ? (
            <div className="space-y-2">
              {[0, 1].map((index) => (
                <Skeleton key={index} className="h-28" />
              ))}
            </div>
          ) : proposals.isError ? (
            <div className="rounded-lg border border-danger/25 bg-danger-soft px-4 py-3 text-sm text-danger">
              Proposals could not be loaded: {proposals.error.message}
            </div>
          ) : pendingProposals.length ? (
            <div className="space-y-2">
              {pendingProposals.map((proposal) => (
                <ProposalCard
                  key={proposal.id}
                  proposal={proposal}
                  onOpen={() => openProposalById(proposal.id)}
                />
              ))}
            </div>
          ) : (
            <div className="surface">
              <EmptyState
                icon={<Inbox className="h-6 w-6" />}
                title="Nothing to review"
                description="Findings from your notes that need a decision will appear here."
              />
            </div>
          )}
        </TabsContent>

        <TabsContent value="conflicts">
          {review.isLoading ? (
            <Skeleton className="h-40" />
          ) : review.isError ? (
            <div className="rounded-lg border border-danger/25 bg-danger-soft px-4 py-3 text-sm text-danger">
              Conflicts and review counts could not be loaded: {review.error.message}
            </div>
          ) : review.data?.conflicts.length ? (
            <div className="space-y-5">
              {[
                {
                  kind: 'conflict',
                  title: null,
                },
                {
                  kind: 'disagreement',
                  title: 'People disagree',
                },
              ].map(({ kind, title }) => {
                const groups = review.data.conflicts.filter((conflict) => conflict.kind === kind)
                if (!groups.length) return null
                return (
                  <div key={kind}>
                    {title ? <div className="section-title mb-2">{title}</div> : null}
                    <div className="space-y-2">
                      {groups.map((conflict) => (
                        <ConflictCard key={conflict.id} conflict={conflict} />
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="surface">
              <EmptyState
                icon={<Check className="h-6 w-6" />}
                title="No conflicts"
                description="When two facts disagree, both are kept and shown here."
              />
            </div>
          )}
        </TabsContent>

        <TabsContent value="unresolved">
          {review.data?.possibleDuplicates.length ? (
            <div className="mb-5">
              <div className="section-title mb-2">Possibly the same</div>
              <div className="space-y-2">
                {review.data.possibleDuplicates.map((duplicate) => (
                  <PossibleDuplicateCard
                    key={`${duplicate.keep.id}-${duplicate.merge.id}`}
                    duplicate={duplicate}
                  />
                ))}
              </div>
            </div>
          ) : null}
          {merges.data?.length ? (
            <div className="mb-5">
              <div className="section-title mb-2">Merged items</div>
              <div className="space-y-2">
                {merges.data.map((mapping) => (
                  <div
                    key={mapping.id}
                    className="surface flex flex-wrap items-center justify-between gap-3 p-3"
                  >
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="text-muted">{mapping.from.label}</span>
                      <ArrowRight className="h-3.5 w-3.5 text-faint" />
                      <span className="font-medium text-ink">{mapping.to.label}</span>
                      {mapping.reason ? (
                        <span className="text-xs text-faint">{mapping.reason}</span>
                      ) : null}
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={async () => {
                        try {
                          await api.unmerge(mapping.id)
                          toast.success('Merge undone')
                          invalidateKnowledge()
                        } catch (error) {
                          toast.error(error instanceof Error ? error.message : String(error))
                        }
                      }}
                    >
                      Unmerge
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          {review.data?.unresolvedEntities.length ? (
            <div className="grid gap-2 sm:grid-cols-2">
              {review.data.unresolvedEntities.map((entity) => (
                <div
                  key={entity.id}
                  className="surface flex flex-wrap items-center justify-between gap-3 p-3"
                >
                  <div>
                    <div className="text-sm font-medium text-ink">{entity.label}</div>
                    <div className="text-xs text-faint">No type yet</div>
                  </div>
                  <div className="flex items-center gap-1">
                    <ClassifyDialog entity={{ id: entity.id, label: entity.label }} />
                    <Link
                      to="/objects/$id"
                      params={{ id: entity.id }}
                      className="rounded-md px-2 py-1 text-sm text-muted hover:bg-panel-sunken hover:text-ink"
                    >
                      Inspect
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          ) : review.data?.possibleDuplicates.length ? null : (
            <div className="surface">
              <EmptyState
                icon={<Link2 className="h-6 w-6" />}
                title="Nothing to identify"
                description="Things without a type, and things that may be the same, appear here."
              />
            </div>
          )}
        </TabsContent>

        <TabsContent value="connections">
          <ReflectBar />
          {review.data?.possibleConnections.length ? (
            <div className="space-y-2">
              {review.data.possibleConnections.map((connection) => (
                <PossibleConnectionCard key={connection.id} connection={connection} />
              ))}
              {count.connections > review.data.possibleConnections.length ? (
                <p className="text-xs text-muted">
                  {count.connections - review.data.possibleConnections.length} more will follow as
                  you answer these.
                </p>
              ) : null}
            </div>
          ) : (
            <div className="surface">
              <EmptyState
                icon={<Sparkles className="h-6 w-6" />}
                title="Nothing new to look at"
                description="Connections no single note states, worked out from what you know, appear here. None become facts unless you confirm them."
              />
            </div>
          )}
        </TabsContent>

        <TabsContent value="suggestions">
          <TypeSuggestions suggestions={review.data?.suggestedDefinitions ?? []} />
        </TabsContent>

        <TabsContent value="questions">
          {clarifications.isLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-24" />
            </div>
          ) : clarifications.data?.length ? (
            <div className="divide-y divide-line border-t border-line">
              {clarifications.data.map((clarification) => (
                <div key={clarification.id} className="py-4">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-faint">
                    <span>{relativeTime(clarification.createdAt)}</span>
                    <Link
                      to="/objects/$id"
                      params={{ id: clarification.sourceId }}
                      className="text-accent hover:underline"
                    >
                      {clarification.sourceTitle}
                    </Link>
                  </div>
                  <ClarificationPrompt clarification={clarification} />
                </div>
              ))}
            </div>
          ) : (
            <div className="surface">
              <EmptyState
                icon={<Inbox className="h-6 w-6" />}
                title="No questions"
                description="Questions appear only when an answer would change what’s saved. They never hold up saving."
              />
            </div>
          )}
        </TabsContent>
      </Tabs>
      {openProposal ? <ProposalDialog proposalId={openProposal} onClose={close} /> : null}
    </div>
  )
}
