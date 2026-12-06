import type { ClarificationView } from '@datum/contracts'
import { MessageCircleQuestion } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { useAnswerClarification, useSkipClarification } from '../../lib/hooks'
import { Button, Spinner } from '../ui'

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

  const send = (value: string) => {
    const trimmed = value.trim()
    if (!trimmed) return
    answerMutation.mutate(
      { id: clarification.id, answer: trimmed },
      {
        onSuccess: () => {
          toast.success('Answer saved')
          setAnswer('')
          setOpen(false)
          onAnswered?.()
        },
        onError: (error) => toast.error(error.message),
      },
    )
  }

  return (
    <div className="rounded-lg border border-line bg-accent-soft/40 p-3.5">
      <div className="flex items-start gap-2.5">
        <MessageCircleQuestion className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-ink">{clarification.question}</p>
          {clarification.rationale ? (
            <p className="mt-0.5 text-sm text-muted">{clarification.rationale}</p>
          ) : null}
        </div>
      </div>
      {open ? (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            send(answer)
          }}
          className="mt-3"
        >
          <textarea
            // biome-ignore lint/a11y/noAutofocus: the answer field opens on an explicit action
            autoFocus
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') send(answer)
              if (event.key === 'Escape') setOpen(false)
            }}
            rows={2}
            placeholder="A sentence is enough."
            aria-label="Your answer"
            className="w-full resize-none rounded-md border border-line bg-panel px-3 py-2 text-sm text-ink outline-none placeholder:text-faint focus:border-accent"
          />
          <div className="mt-2 flex items-center gap-2">
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={!answer.trim() || answerMutation.isPending}
            >
              {answerMutation.isPending ? <Spinner className="h-3.5 w-3.5" /> : null}
              Save answer
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {clarification.candidates.slice(0, 4).map((candidate) => (
            <button
              key={candidate}
              type="button"
              disabled={answerMutation.isPending}
              onClick={() => send(candidate)}
              className="rounded-full border border-line bg-panel px-3 py-1 text-sm text-ink-soft transition-colors hover:border-accent hover:text-ink disabled:opacity-50"
            >
              {candidate}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="rounded-full border border-dashed border-line-strong px-3 py-1 text-sm text-muted transition-colors hover:text-ink"
          >
            Something else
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
            className="ml-auto text-sm text-muted transition-colors hover:text-ink disabled:opacity-50"
          >
            Skip
          </button>
        </div>
      )}
    </div>
  )
}
