import type { PossibleConnection } from '@datum/contracts'
import { ChevronDown } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { api, invalidateKnowledge } from '../../lib/api'
import { ObjectLink } from '../../lib/shell'
import { cn } from '../../lib/utils'
import { Badge, Button, Spinner } from '../ui'

const LABELS: Record<PossibleConnection['label'], { text: string; tone: 'accent' | 'outline' }> = {
  follows: { text: 'Follows from what you know', tone: 'accent' },
  plausible: { text: 'Possibly', tone: 'outline' },
  correlation: { text: 'Seen together', tone: 'outline' },
}

type Answer = 'confirm' | 'reject' | 'later'

/**
 * Something Datum worked out, shown as a question: why it thinks so, and the owner's answer.
 * Nothing here is a fact until confirmed; "Not true" is remembered so it is not asked again.
 */
export function PossibleConnectionCard({
  connection,
  compact = false,
  framed = true,
}: {
  connection: PossibleConnection
  compact?: boolean
  /** Without its own frame, for a place that already is one (the graph's selection panel). */
  framed?: boolean
}): React.ReactElement {
  const [busy, setBusy] = React.useState<Answer | null>(null)
  const [open, setOpen] = React.useState(false)
  const label = LABELS[connection.label]
  const answer = async (choice: Answer) => {
    setBusy(choice)
    try {
      await api.answerPossibleConnection(connection.id, choice)
      toast.success(
        choice === 'confirm'
          ? 'Added to what you know'
          : choice === 'reject'
            ? 'Noted as not true'
            : 'Hidden for now',
      )
      invalidateKnowledge()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(null)
    }
  }
  return (
    <div
      className={cn(
        !framed
          ? undefined
          : compact
            ? 'rounded-md border border-dashed border-line p-3'
            : 'surface p-3',
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 text-sm font-medium text-ink">{connection.headline}</div>
        <Badge tone={label.tone}>{label.text}</Badge>
      </div>
      <p className="mt-1 text-xs text-muted">{connection.explanation}</p>
      {connection.because.length ? (
        <div className="mt-2">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            className="inline-flex min-h-8 items-center gap-1 text-xs text-accent hover:underline"
          >
            Why
            <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-180')} />
          </button>
          {open ? (
            <ul className="mt-1 space-y-2">
              {connection.because.map((evidence) => (
                <li key={evidence.id}>
                  <blockquote className="border-l-2 border-accent/40 pl-2 text-xs italic text-ink-soft">
                    “{evidence.excerpt}”
                  </blockquote>
                  <ObjectLink
                    id={evidence.sourceId}
                    className="mt-0.5 block text-xs text-muted hover:underline"
                  >
                    {evidence.sourceTitle}
                  </ObjectLink>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" disabled={busy !== null} onClick={() => void answer('confirm')}>
          {busy === 'confirm' ? <Spinner /> : null}
          Confirm
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={busy !== null}
          onClick={() => void answer('reject')}
        >
          {busy === 'reject' ? <Spinner /> : null}
          Not true
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy !== null}
          onClick={() => void answer('later')}
        >
          {busy === 'later' ? <Spinner /> : null}
          Later
        </Button>
      </div>
    </div>
  )
}
