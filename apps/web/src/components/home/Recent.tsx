import type { FoundationRunSummary, TrailEntry } from '@datum/contracts'
import { Link } from '@tanstack/react-router'
import { CircleAlert, RotateCw } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { useFoundations, useInterpretSource, useStatus, useTrail } from '../../lib/hooks'
import { ObjectLink } from '../../lib/shell'
import { relativeTime } from '../../lib/utils'
import { Spinner } from '../ui'
import { ClarificationPrompt } from './Clarification'

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

function learned(entry: TrailEntry): string {
  const proposal = entry.proposal
  if (!proposal) return ''
  const counts = proposal.autoApplied ?? {
    entities: 0,
    relations: proposal.relationCount,
    claims: proposal.claimCount,
    updates: proposal.updateCount,
  }
  const parts: string[] = []
  if (counts.claims) parts.push(count(counts.claims, 'fact', 'facts'))
  if (counts.relations) parts.push(count(counts.relations, 'connection', 'connections'))
  if (counts.updates) parts.push(count(counts.updates, 'change', 'changes'))
  if (!parts.length && counts.entities) parts.push(count(counts.entities, 'item', 'items'))
  return parts.length ? `Added ${parts.join(' and ')}` : ''
}

/** A title typed by the owner differs from the first line the server derives. */
function hasOwnTitle(entry: TrailEntry): boolean {
  const title = entry.source.title.replace(/…$/, '').trim()
  return !!title && !entry.source.excerpt.trimStart().startsWith(title)
}

function Status({
  entry,
  run,
}: {
  entry: TrailEntry
  run: FoundationRunSummary | undefined
}): React.ReactElement | null {
  const interpret = useInterpretSource()
  const status = useStatus()
  if (
    run &&
    (run.status === 'queued' || run.status === 'running' || run.status === 'waiting_model')
  ) {
    return (
      <span className="inline-flex items-center gap-2 text-sm text-muted">
        <Spinner className="h-3 w-3" />
        Reading {run.progress.completed} of {run.progress.total} sections
        <Link to="/imports/$id" params={{ id: run.id }} className="text-accent hover:underline">
          Details
        </Link>
      </span>
    )
  }
  if (run && run.status === 'failed') {
    return (
      <span className="inline-flex items-center gap-2 text-sm text-warning">
        <CircleAlert className="h-3.5 w-3.5" />
        Reading stopped
        <Link to="/imports/$id" params={{ id: run.id }} className="text-accent hover:underline">
          Details
        </Link>
      </span>
    )
  }
  if (entry.state === 'reading') {
    return (
      <span className="inline-flex items-center gap-2 text-sm text-muted">
        <Spinner className="h-3 w-3" />
        Reading…
      </span>
    )
  }
  if (entry.state === 'failed') {
    return (
      <span className="inline-flex flex-wrap items-center gap-2 text-sm text-warning">
        <CircleAlert className="h-3.5 w-3.5" />
        Saved, but couldn’t be read
        {status.data?.ai.extractionAvailable ? (
          <button
            type="button"
            disabled={interpret.isPending}
            onClick={() =>
              interpret.mutate(entry.source.id, { onError: (error) => toast.error(error.message) })
            }
            className="inline-flex items-center gap-1 text-accent hover:underline disabled:opacity-50"
          >
            <RotateCw className="h-3 w-3" /> Try again
          </button>
        ) : null}
      </span>
    )
  }
  if (entry.state === 'review' && entry.proposal) {
    const added = entry.proposal.autoApplied ? learned(entry) : ''
    return (
      <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        {added ? <span className="text-muted">{added}</span> : null}
        <Link
          to="/inbox"
          search={{ proposal: entry.proposal.id }}
          className="font-medium text-accent hover:underline"
        >
          Review what was found
        </Link>
      </span>
    )
  }
  const summary = entry.state === 'understood' ? learned(entry) : ''
  return summary ? <span className="text-sm text-muted">{summary}</span> : null
}

export function Recent({
  onContinue,
}: {
  onContinue: (entry: TrailEntry) => void
}): React.ReactElement {
  const trail = useTrail(30)
  const foundations = useFoundations()
  const [answered, setAnswered] = React.useState<Record<string, boolean>>({})
  const runsBySource = new Map(
    (foundations.data?.runs ?? []).map((run) => [run.sourceId, run] as const),
  )
  const entries = trail.data?.entries ?? []

  if (trail.isLoading) {
    return (
      <div className="space-y-5 py-2">
        {[0, 1, 2].map((index) => (
          <div key={index} className="shimmer h-14 rounded-lg" />
        ))}
      </div>
    )
  }
  if (trail.isError) {
    return <p className="py-4 text-sm text-danger">Recent notes couldn’t be loaded.</p>
  }
  if (!entries.length) {
    return (
      <p className="py-6 text-sm text-muted">
        Nothing yet. Whatever you write above shows up here.
      </p>
    )
  }
  return (
    <ol className="divide-y divide-line">
      {entries.map((entry) => {
        const open = entry.clarifications.filter((item) => !answered[item.id])
        return (
          <li key={entry.source.id} className="group py-4 first:pt-1">
            <div className="flex items-baseline justify-between gap-3">
              <time dateTime={entry.source.createdAt} className="text-xs text-muted">
                {relativeTime(entry.source.createdAt)}
              </time>
              {entry.source.threadId && entry.state !== 'reading' && entry.state !== 'failed' ? (
                <button
                  type="button"
                  onClick={() => onContinue(entry)}
                  className="text-xs text-muted hover:text-ink sm:opacity-0 sm:transition-opacity sm:focus-visible:opacity-100 sm:group-hover:opacity-100"
                >
                  Add a follow-up
                </button>
              ) : null}
            </div>
            <ObjectLink
              id={entry.source.id}
              className="mt-1 line-clamp-3 text-base leading-relaxed text-ink hover:text-accent"
              block
            >
              {entry.source.title?.startsWith('Answer: ') ? (
                <span className="mb-0.5 block text-sm text-muted">
                  Your answer to “{entry.source.title.slice('Answer: '.length)}”
                </span>
              ) : hasOwnTitle(entry) ? (
                <span className="font-medium text-ink">{entry.source.title} — </span>
              ) : null}
              <span className="text-ink-soft">{entry.source.excerpt}</span>
            </ObjectLink>
            <div className="mt-1.5">
              <Status entry={entry} run={runsBySource.get(entry.source.id)} />
            </div>
            {open.length ? (
              <div className="mt-3 space-y-2">
                {open.map((clarification) => (
                  <ClarificationPrompt
                    key={clarification.id}
                    clarification={clarification}
                    onAnswered={() =>
                      setAnswered((current) => ({ ...current, [clarification.id]: true }))
                    }
                  />
                ))}
              </div>
            ) : null}
          </li>
        )
      })}
    </ol>
  )
}
