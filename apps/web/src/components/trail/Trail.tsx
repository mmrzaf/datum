import type { ClarificationView, TrailEntry } from '@datum/contracts'
import { useQueries } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ArrowUpRight,
  Check,
  CircleAlert,
  CornerDownRight,
  GitBranch,
  MessageCircleQuestion,
  RotateCw,
  Sparkles,
} from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { api } from '../../lib/api'
import {
  useAnswerClarification,
  useInterpretSource,
  useSkipClarification,
  useStatus,
} from '../../lib/hooks'
import { cn, relativeTime } from '../../lib/utils'
import { Spinner } from '../ui'

function countPhrase(claims: number, relations: number, entities: number): string {
  const parts: string[] = []
  if (claims > 0) parts.push(`${claims} ${claims === 1 ? 'claim' : 'claims'}`)
  if (relations > 0) parts.push(`${relations} ${relations === 1 ? 'connection' : 'connections'}`)
  if (!parts.length && entities > 0) {
    parts.push(`${entities} ${entities === 1 ? 'identity' : 'identities'}`)
  }
  return parts.join(' and ')
}

function ContextObjects({ ids }: { ids: string[] }): React.ReactElement | null {
  const queries = useQueries({
    queries: ids.slice(0, 3).map((id) => ({
      queryKey: ['object', id],
      queryFn: () => api.object(id),
      staleTime: 60_000,
      retry: false,
    })),
  })
  if (!ids.length) return null
  return (
    <span className="inline-flex flex-wrap items-center gap-1 text-[10.5px] text-faint">
      <CornerDownRight className="h-3 w-3" />
      {queries.map((query, index) => {
        const id = ids[index]
        if (!id) return null
        return (
          <Link key={id} to="/objects/$id" params={{ id }} className="text-brass hover:underline">
            {query.data?.object.label ?? 'linked object'}
          </Link>
        )
      })}
    </span>
  )
}

export function ClarificationPrompt({
  clarification,
  onAnswered,
}: {
  clarification: ClarificationView
  onAnswered?: (() => void) | undefined
}): React.ReactElement {
  const [answer, setAnswer] = React.useState('')
  const [open, setOpen] = React.useState(false)
  const answerMutation = useAnswerClarification()
  const skip = useSkipClarification()
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    const trimmed = answer.trim()
    if (!trimmed) return
    answerMutation.mutate(
      { id: clarification.id, answer: trimmed },
      {
        onSuccess: () => {
          toast.success('Answer saved', {
            description: 'It is now part of the record as a continuation of the original.',
          })
          setAnswer('')
          setOpen(false)
          onAnswered?.()
        },
        onError: (error) => toast.error(error.message),
      },
    )
  }
  return (
    <div className="mt-3 border-l border-brass/50 pl-3.5">
      <div className="flex items-start gap-2">
        <MessageCircleQuestion className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brass" />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] leading-relaxed text-ink-soft">{clarification.question}</p>
          {clarification.rationale ? (
            <p className="mt-1 text-[11px] leading-relaxed text-muted">{clarification.rationale}</p>
          ) : null}
        </div>
      </div>
      {!open ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 pl-5">
          {clarification.candidates.slice(0, 4).map((candidate) => (
            <button
              key={candidate}
              type="button"
              onClick={() => {
                setAnswer(candidate)
                setOpen(true)
              }}
              className="rounded-full border border-line bg-panel px-2.5 py-1 text-[11.5px] text-ink-soft transition-colors hover:border-brass/40 hover:text-ink"
            >
              {candidate}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="rounded-full border border-line border-dashed px-2.5 py-1 text-[11.5px] text-muted transition-colors hover:border-line-strong hover:text-ink"
          >
            Say it differently
          </button>
          <button
            type="button"
            disabled={skip.isPending}
            onClick={() =>
              skip.mutate(clarification.id, {
                onSuccess: () => onAnswered?.(),
                onError: (error) => toast.error(error.message),
              })
            }
            className="ml-1 text-[11px] text-faint transition-colors hover:text-ink disabled:opacity-50"
          >
            Dismiss
          </button>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-2.5 pl-5">
          <textarea
            // biome-ignore lint/a11y/noAutofocus: opening the answer field is an explicit action
            autoFocus
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') submit(event)
              if (event.key === 'Escape') setOpen(false)
            }}
            rows={2}
            placeholder="A sentence is enough. It is saved as a continuation of the original."
            aria-label="Answer the clarification"
            className="w-full resize-none rounded-md border border-line bg-panel-raised px-3 py-2 text-[13px] leading-relaxed text-ink outline-none placeholder:text-faint focus:border-brass"
          />
          <div className="mt-1.5 flex items-center gap-2">
            <button
              type="submit"
              disabled={!answer.trim() || answerMutation.isPending}
              className="inline-flex h-7 items-center gap-1.5 rounded bg-accent px-2.5 text-[11.5px] font-medium text-accent-ink disabled:opacity-40"
            >
              {answerMutation.isPending ? (
                <Spinner className="border-accent-ink/40 border-t-accent-ink" />
              ) : null}
              Save answer
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-[11px] text-faint hover:text-ink"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={skip.isPending}
              onClick={() =>
                skip.mutate(clarification.id, {
                  onSuccess: () => onAnswered?.(),
                  onError: (error) => toast.error(error.message),
                })
              }
              className="ml-auto text-[11px] text-faint hover:text-ink"
            >
              Dismiss
            </button>
          </div>
        </form>
      )}
    </div>
  )
}

function StateLine({ entry }: { entry: TrailEntry }): React.ReactElement {
  const interpret = useInterpretSource()
  const status = useStatus()
  const proposal = entry.proposal
  const auto = proposal?.autoApplied
  const applied = auto ? countPhrase(auto.claims, auto.relations, auto.entities) : ''
  const remaining =
    proposal && proposal.status === 'pending'
      ? countPhrase(proposal.claimCount, proposal.relationCount, proposal.entityCount)
      : ''
  if (entry.state === 'reading') {
    return (
      <span className="inline-flex items-center gap-1.5 text-muted">
        <Spinner className="h-3 w-3" />
        Saved. Reading…
      </span>
    )
  }
  if (entry.state === 'failed') {
    return (
      <span className="inline-flex flex-wrap items-center gap-2 text-muted">
        <CircleAlert className="h-3.5 w-3.5 text-warning" />
        The original is safe. Interpretation failed.
        {status.data?.ai.extractionAvailable ? (
          <button
            type="button"
            disabled={interpret.isPending}
            onClick={() =>
              interpret.mutate(entry.source.id, {
                onError: (error) => toast.error(error.message),
              })
            }
            className="inline-flex items-center gap-1 text-brass hover:underline disabled:opacity-50"
          >
            <RotateCw className="h-3 w-3" /> Retry
          </button>
        ) : null}
      </span>
    )
  }
  if (entry.state === 'clarify') {
    return (
      <span className="text-muted">
        Saved{applied ? ` · ${applied} already recorded` : ''}. One thing would improve the record.
      </span>
    )
  }
  if (entry.state === 'review') {
    return (
      <span className="text-muted">
        Saved{applied ? ` · ${applied} already recorded` : ''}.{' '}
        {remaining ? `${remaining} waiting for your judgment.` : 'A decision remains.'}
      </span>
    )
  }
  if (entry.state === 'understood') {
    const phrase =
      applied || countPhrase(proposal?.claimCount ?? 0, proposal?.relationCount ?? 0, 0)
    const notes = proposal?.warningCount ?? 0
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5 text-muted">
        <Check className="h-3.5 w-3.5 text-success" />
        {phrase ? `${phrase} recorded.` : 'Understood. The original remains the record.'}
        {notes > 0 && proposal ? (
          <Link
            to="/review"
            search={{ proposal: proposal.id }}
            className="inline-flex items-center gap-0.5 text-brass hover:underline"
          >
            {notes} model {notes === 1 ? 'note' : 'notes'}
            <ArrowUpRight className="h-3 w-3" />
          </Link>
        ) : null}
      </span>
    )
  }
  if (entry.state === 'quiet') {
    return (
      <span className="text-muted">Nothing further was inferred. The original is the record.</span>
    )
  }
  return (
    <span className="text-muted">
      Original saved.{' '}
      {status.data?.ai.configured ? 'Interpretation is paused.' : 'No model is configured.'}
    </span>
  )
}

export function Trail({
  entries,
  onContinue,
  empty,
}: {
  entries: TrailEntry[]
  onContinue?: (entry: TrailEntry) => void
  empty?: React.ReactNode
}): React.ReactElement {
  const [answered, setAnswered] = React.useState<Record<string, boolean>>({})
  if (!entries.length) {
    return (
      <div className="border-t border-line py-12 text-center">
        <p className="display text-[20px] text-ink">The record begins with one sentence.</p>
        <p className="mx-auto mt-2 max-w-sm text-[12.5px] leading-relaxed text-muted">
          {empty ??
            'Nothing is too small or too tangled. Tell Datum the whole thing; structure can wait.'}
        </p>
      </div>
    )
  }
  return (
    <ol className="divide-y divide-line">
      {entries.map((entry) => {
        const openClarifications = entry.clarifications.filter(
          (clarification) => !answered[clarification.id],
        )
        return (
          <li key={entry.source.id} className="py-5 first:pt-4">
            <div className="flex items-start gap-3">
              <span
                className={cn(
                  'mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full',
                  entry.state === 'failed'
                    ? 'bg-warning'
                    : entry.state === 'reading'
                      ? 'bg-brass'
                      : entry.state === 'clarify' || entry.state === 'review'
                        ? 'bg-brass'
                        : entry.state === 'understood'
                          ? 'bg-success'
                          : 'bg-line-strong',
                )}
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] text-faint">
                  <time dateTime={entry.source.createdAt}>
                    {relativeTime(entry.source.createdAt)}
                  </time>
                  {entry.source.threadSize > 1 ? (
                    <span className="text-faint">· in a thread</span>
                  ) : null}
                  <ContextObjects ids={entry.source.contextObjectIds} />
                </div>
                <Link
                  to="/objects/$id"
                  params={{ id: entry.source.id }}
                  className="mt-1 line-clamp-3 block text-[15px] leading-[1.6] text-ink-soft transition-colors hover:text-ink"
                >
                  {entry.source.excerpt || entry.source.title}
                </Link>
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px]">
                  <StateLine entry={entry} />
                  {entry.proposal?.status === 'pending' ? (
                    <Link
                      to="/review"
                      search={{ proposal: entry.proposal.id }}
                      className="inline-flex items-center gap-1 text-brass hover:underline"
                    >
                      Inspect
                      <ArrowUpRight className="h-3 w-3" />
                    </Link>
                  ) : null}
                  {entry.state === 'clarify' || entry.state === 'review' ? (
                    <button
                      type="button"
                      onClick={() => onContinue?.(entry)}
                      className="text-muted hover:text-ink"
                    >
                      Add more
                    </button>
                  ) : entry.source.threadId &&
                    entry.state !== 'reading' &&
                    entry.state !== 'failed' ? (
                    <button
                      type="button"
                      onClick={() => onContinue?.(entry)}
                      className="text-faint hover:text-ink"
                    >
                      {entry.source.threadSize > 1 ? 'Continue thought' : 'Add a follow-up'}
                    </button>
                  ) : null}
                  {entry.clarifications.length ? (
                    <span className="inline-flex items-center gap-1 text-faint">
                      <MessageCircleQuestion className="h-3 w-3" />
                      {entry.clarifications.length}
                    </span>
                  ) : null}
                </div>
                {entry.state === 'failed' && entry.attempt?.errorMessage ? (
                  <p className="mt-1 max-w-2xl text-[10.5px] leading-relaxed text-faint">
                    {entry.attempt.errorMessage}
                  </p>
                ) : null}
                {openClarifications.map((clarification) => (
                  <ClarificationPrompt
                    key={clarification.id}
                    clarification={clarification}
                    onAnswered={() =>
                      setAnswered((current) => ({ ...current, [clarification.id]: true }))
                    }
                  />
                ))}
              </div>
            </div>
          </li>
        )
      })}
    </ol>
  )
}

export { GitBranch, Sparkles }
