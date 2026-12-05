import { Link } from '@tanstack/react-router'
import { ArrowRight, CircleAlert, GitMerge, Inbox, ListTodo, Plus } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import {
  useClarifications,
  useCommitments,
  useCreateTask,
  useReview,
  useTasks,
} from '../../lib/hooks'
import { formatDate, today } from '../../lib/utils'
import { Button, Dialog, DialogContent, DialogTrigger, Input, Label, Spinner } from '../ui'

export function NeedsYou(): React.ReactElement {
  const review = useReview()
  const clarifications = useClarifications()
  const counts = review.data?.counts
  const questionCount = clarifications.data?.length ?? 0
  const total =
    (counts ? counts.proposals + counts.conflicts + counts.unresolved : 0) + questionCount
  const question = clarifications.data?.[0]
  const proposal = review.data?.proposals.find((item) => item.status === 'pending')
  const conflict = review.data?.conflicts[0]
  const unresolved = review.data?.unresolvedEntities[0]
  return (
    <section aria-labelledby="needs-you-heading">
      <div className="flex items-baseline justify-between gap-2">
        <h2 id="needs-you-heading" className="eyebrow">
          Needs you
        </h2>
        {total > 0 ? (
          <span className="font-mono text-[10.5px] text-brass">{total}</span>
        ) : (
          <span className="text-[10.5px] text-faint">clear</span>
        )}
      </div>
      {total === 0 ? (
        <p className="mt-3 text-[12.5px] leading-relaxed text-muted">
          Nothing is waiting. Ordinary captures are being accepted without a queue.
        </p>
      ) : (
        <div className="mt-3 space-y-3">
          {question ? (
            <Link
              to="/review"
              search={{ tab: 'questions' }}
              className="group block border-l border-brass/50 pl-3"
            >
              <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.12em] text-brass">
                <span className="h-3 w-3 rounded-full border border-brass/70" /> Question
              </div>
              <p className="mt-1 line-clamp-2 text-[12.5px] leading-snug text-ink-soft group-hover:text-ink">
                {question.question}
              </p>
              <p className="mt-0.5 text-[10.5px] text-faint">
                {questionCount} open · answering is optional
              </p>
            </Link>
          ) : null}
          {proposal ? (
            <Link
              to="/review"
              search={{ proposal: proposal.id }}
              className="group block border-l border-brass/50 pl-3"
            >
              <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.12em] text-brass">
                <Inbox className="h-3 w-3" /> Interpretation
              </div>
              <p className="mt-1 line-clamp-2 text-[12.5px] leading-snug text-ink-soft group-hover:text-ink">
                {proposal.summary || proposal.sourceTitle}
              </p>
              <p className="mt-0.5 line-clamp-1 text-[10.5px] text-faint">
                {proposal.reviewReasons[0] ?? 'A meaningful interpretation is waiting.'}
              </p>
            </Link>
          ) : null}
          {conflict ? (
            <Link
              to="/review"
              search={{ tab: 'conflicts' }}
              className="group block border-l border-line pl-3"
            >
              <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.12em] text-warning">
                <CircleAlert className="h-3 w-3" /> Conflict
              </div>
              <p className="mt-1 line-clamp-2 text-[12.5px] leading-snug text-ink-soft group-hover:text-ink">
                {conflict.subject.label} · {conflict.propertyLabel}
              </p>
              <p className="mt-0.5 text-[10.5px] text-faint">
                {conflict.claims.length} competing claims
              </p>
            </Link>
          ) : null}
          {unresolved ? (
            <Link
              to="/review"
              search={{ tab: 'unresolved' }}
              className="group block border-l border-line pl-3"
            >
              <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.12em] text-muted">
                <GitMerge className="h-3 w-3" /> Identity
              </div>
              <p className="mt-1 text-[12.5px] text-ink-soft group-hover:text-ink">
                {unresolved.label}
              </p>
              <p className="mt-0.5 text-[10.5px] text-faint">No accepted classification</p>
            </Link>
          ) : null}
          <Link
            to="/review"
            className="inline-flex items-center gap-1 text-[11.5px] text-muted hover:text-ink"
          >
            All decisions <ArrowRight className="h-3 w-3" />
          </Link>
        </div>
      )}
    </section>
  )
}

function NewTaskDialog(): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const [label, setLabel] = React.useState('')
  const [due, setDue] = React.useState('')
  const create = useCreateTask()
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    if (!label.trim()) return
    create.mutate(
      { label: label.trim(), ...(due ? { due } : {}) },
      {
        onSuccess: () => {
          toast.success('Task recorded')
          setOpen(false)
          setLabel('')
          setDue('')
        },
        onError: (error) => toast.error(error.message),
      },
    )
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          className="inline-flex h-6 w-6 items-center justify-center rounded text-faint transition-colors hover:bg-panel-sunken hover:text-ink"
          aria-label="New task"
          title="New task"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </DialogTrigger>
      <DialogContent
        title="Record a task"
        description="An intended action, with or without a deadline."
      >
        <form className="space-y-4" onSubmit={submit}>
          <div>
            <Label htmlFor="desk-task-label">Action</Label>
            <Input
              id="desk-task-label"
              autoFocus
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder="Renew passport"
            />
          </div>
          <div>
            <Label htmlFor="desk-task-due">Due date (optional)</Label>
            <Input
              id="desk-task-due"
              type="date"
              value={due}
              onChange={(event) => setDue(event.target.value)}
              placeholder={today()}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={create.isPending || !label.trim()}>
              {create.isPending ? <Spinner /> : null}
              Record task
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function OpenLoops(): React.ReactElement {
  const tasks = useTasks()
  const commitments = useCommitments()
  const openTasks = (tasks.data?.rows ?? [])
    .filter((task) => task.status === 'open')
    .sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999'))
    .slice(0, 4)
  const openCommitments = (commitments.data?.rows ?? [])
    .filter((row) => row.status === 'open')
    .sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999'))
    .slice(0, 3)
  const total = openTasks.length + openCommitments.length
  return (
    <section aria-labelledby="open-loops-heading">
      <div className="flex items-baseline justify-between gap-2">
        <h2 id="open-loops-heading" className="eyebrow">
          In motion
        </h2>
        <span className="flex items-center gap-2 text-[10.5px] text-faint">
          {total ? `${total} open` : 'quiet'}
          <NewTaskDialog />
        </span>
      </div>
      {total === 0 ? (
        <p className="mt-3 text-[12.5px] leading-relaxed text-muted">
          No open tasks or promises. A quiet ledger.
        </p>
      ) : (
        <div className="mt-3 space-y-2.5">
          {openTasks.map((task) => (
            <Link
              key={task.taskId}
              to="/objects/$id"
              params={{ id: task.taskId }}
              className="group flex items-start gap-2"
            >
              <ListTodo className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" />
              <span className="min-w-0">
                <span className="block truncate text-[12.5px] text-ink-soft group-hover:text-ink">
                  {task.action ?? task.label}
                </span>
                <span className="text-[10.5px] text-faint">
                  {task.dueDate ? `due ${formatDate(task.dueDate)}` : 'no deadline'}
                  {task.overdue ? ' · overdue' : ''}
                </span>
              </span>
            </Link>
          ))}
          {openCommitments.map((commitment) => (
            <Link
              key={commitment.commitmentId}
              to="/objects/$id"
              params={{ id: commitment.commitmentId }}
              className="group flex items-start gap-2"
            >
              <span className="mt-[6px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
              <span className="min-w-0">
                <span className="block truncate text-[12.5px] text-ink-soft group-hover:text-ink">
                  {commitment.action ?? commitment.label}
                </span>
                <span className="text-[10.5px] text-faint">
                  to {commitment.beneficiary.label}
                  {commitment.dueDate ? ` · ${formatDate(commitment.dueDate)}` : ''}
                </span>
              </span>
            </Link>
          ))}
        </div>
      )}
    </section>
  )
}
