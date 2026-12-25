import type { NoteOutcome, TrailEntry } from '@datum/contracts'
import { Link } from '@tanstack/react-router'
import { Check, CircleAlert, RotateCw } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { useFoundations, useInterpretSource, useStatus } from '../../lib/hooks'
import { ObjectLink } from '../../lib/shell'
import { dueLabel, plural } from '../../lib/utils'
import { Spinner } from '../ui'
import { ClarificationPrompt } from './Clarification'

const NAMES = 3

/** The people and things a note is about, as links. */
function Touched({ items }: { items: TrailEntry['touched'] }): React.ReactElement | null {
  if (!items.length) return null
  const shown = items.slice(0, NAMES)
  return (
    <span className="min-w-0 text-muted">
      {shown.map((item, index) => (
        <React.Fragment key={item.id}>
          {index ? ', ' : ''}
          <ObjectLink id={item.id} className="hover:text-ink hover:underline">
            {item.label}
          </ObjectLink>
        </React.Fragment>
      ))}
      {items.length > NAMES ? ` and ${items.length - NAMES} more` : ''}
    </span>
  )
}

const SETTLED = { done: 'Done', paid: 'Paid', dropped: 'Off your list' } as const

function outcomeLabel(outcome: NoteOutcome): string {
  if (outcome.kind !== 'due') return SETTLED[outcome.kind]
  // A month or a year is no day to count to.
  return outcome.date?.length === 10 ? `Due ${dueLabel(outcome.date)}` : 'Due date set'
}

/** What the note changed about something to do or pay. */
function Outcomes({ items }: { items: NoteOutcome[] }): React.ReactElement | null {
  const labels = [...new Set(items.map(outcomeLabel))]
  if (!labels.length) return null
  return (
    <span className="inline-flex items-center gap-1 text-ink">
      <Check className="h-3.5 w-3.5 text-success" />
      {labels.slice(0, 3).join(', ')}
    </span>
  )
}

/** How far reading a note has come and what it touched, in one quiet line. */
export function NoteState({ entry }: { entry: TrailEntry }): React.ReactElement | null {
  const interpret = useInterpretSource()
  const status = useStatus()
  const foundations = useFoundations()
  const [asking, setAsking] = React.useState(false)
  const run = foundations.data?.runs.find((item) => item.sourceId === entry.source.id)
  const line = 'flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted'
  if (run && ['queued', 'running', 'waiting_model', 'failed'].includes(run.status)) {
    return (
      <div className={line}>
        {run.status === 'failed' ? (
          <span className="inline-flex items-center gap-1.5 text-warning">
            <CircleAlert className="h-3.5 w-3.5" />
            Reading stopped
          </span>
        ) : run.status === 'waiting_model' ? (
          <span>
            Waiting for the model, {run.progress.completed} of {run.progress.total} sections read
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5">
            <Spinner className="h-3 w-3" />
            Reading {run.progress.completed} of {run.progress.total} sections
          </span>
        )}
        <Link to="/imports/$id" params={{ id: run.id }} className="text-accent hover:underline">
          Details
        </Link>
      </div>
    )
  }
  if (entry.state === 'reading') {
    return (
      <div className={line}>
        <Spinner className="h-3 w-3" />
        Reading…
      </div>
    )
  }
  if (entry.state === 'waiting') {
    return <div className={line}>Kept. I’ll read it when the model is back.</div>
  }
  if (entry.state === 'failed') {
    return (
      <div className={line}>
        <span className="inline-flex items-center gap-1.5 text-warning">
          <CircleAlert className="h-3.5 w-3.5" />
          Kept, but couldn’t be read
        </span>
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
      </div>
    )
  }
  const questions = entry.clarifications
  const review = entry.state === 'review' && entry.proposal
  if (!entry.touched.length && !entry.outcomes.length && !questions.length && !review) return null
  return (
    <div>
      <div className={line}>
        <Outcomes items={entry.outcomes} />
        <Touched items={entry.touched} />
        {questions.length ? (
          <button
            type="button"
            aria-expanded={asking}
            onClick={() => setAsking((value) => !value)}
            className="text-accent hover:underline"
          >
            {plural(questions.length, 'question', 'questions')}
          </button>
        ) : null}
        {review ? (
          <Link
            to="/inbox"
            search={{ proposal: review.id }}
            className="text-accent hover:underline"
          >
            Something to check
          </Link>
        ) : null}
      </div>
      {asking && questions.length ? (
        <div className="mt-2 space-y-2 text-left">
          {questions.map((question) => (
            <ClarificationPrompt key={question.id} clarification={question} />
          ))}
        </div>
      ) : null}
    </div>
  )
}
