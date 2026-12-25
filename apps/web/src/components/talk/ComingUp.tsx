import type { BriefItem } from '@datum/contracts'
import { Link, useLocation } from '@tanstack/react-router'
import { Banknote, CalendarClock, ListTodo, Plus } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { useBrief, useCreateTask, useInboxCount } from '../../lib/hooks'
import { ObjectLink } from '../../lib/shell'
import { cn, dueLabel, today } from '../../lib/utils'
import { Button, Dialog, DialogContent, DialogTrigger, Input, Label, Spinner } from '../ui'

function itemIcon(kind: BriefItem['kind']): React.ReactElement {
  const className = 'h-4 w-4 shrink-0 text-faint'
  if (kind === 'task') return <ListTodo className={className} />
  if (kind === 'obligation') return <Banknote className={className} />
  return <CalendarClock className={className} />
}

function NewTask(): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const [label, setLabel] = React.useState('')
  const [due, setDue] = React.useState('')
  const create = useCreateTask()
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-panel-sunken hover:text-ink"
          aria-label="Add a task"
          title="Add a task"
        >
          <Plus className="h-4 w-4" />
        </button>
      </DialogTrigger>
      <DialogContent title="Add a task">
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (!label.trim()) return
            create.mutate(
              { label: label.trim(), ...(due ? { due } : {}) },
              {
                onSuccess: () => {
                  toast.success('Task added')
                  setOpen(false)
                  setLabel('')
                  setDue('')
                },
                onError: (error) => toast.error(error.message),
              },
            )
          }}
        >
          <div>
            <Label htmlFor="task-label">What needs doing?</Label>
            <Input
              id="task-label"
              autoFocus
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder="Renew passport"
            />
          </div>
          <div>
            <Label htmlFor="task-due">Due date (optional)</Label>
            <Input
              id="task-due"
              type="date"
              value={due}
              min={today()}
              onChange={(event) => setDue(event.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={create.isPending || !label.trim()}>
              {create.isPending ? <Spinner className="h-3.5 w-3.5" /> : null}
              Add task
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function Row({ item }: { item: BriefItem }): React.ReactElement {
  const target = item.objectId ?? item.sourceId
  const body = (
    <>
      <span className="mt-0.5">{itemIcon(item.kind)}</span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-sm text-ink">{item.label}</span>
        <span className="flex text-xs text-muted">
          <span className="min-w-0 truncate">{item.detail}</span>
          {item.date ? (
            <span className="shrink-0 whitespace-pre">
              {' · '}
              <span className={cn(item.overdue && 'font-medium text-danger')}>
                {item.overdue ? 'was due ' : ''}
                {dueLabel(item.date)}
              </span>
            </span>
          ) : null}
        </span>
      </span>
    </>
  )
  return target ? (
    <ObjectLink
      id={target}
      className="-mx-2 flex items-start gap-3 rounded-md px-2 py-2 hover:bg-panel-sunken"
    >
      {body}
    </ObjectLink>
  ) : (
    <div className="flex items-start gap-3 py-2">{body}</div>
  )
}

function ComingUpList({ items }: { items: BriefItem[] }): React.ReactElement {
  return (
    <div className="mt-2">
      {items.map((item) => (
        <Row key={`${item.kind}-${item.id}`} item={item} />
      ))}
    </div>
  )
}

/** Decisions waiting live in the inbox, which this points to. */
function Waiting(): React.ReactElement | null {
  const waiting = useInboxCount().total
  if (!waiting) return null
  return (
    <Link to="/inbox" className="mt-4 block text-sm text-muted hover:text-ink">
      {waiting} {waiting === 1 ? 'thing needs' : 'things need'} a decision
    </Link>
  )
}

export function ComingUp(): React.ReactElement {
  const brief = useBrief('week')
  const items = (brief.data?.due ?? []).slice(0, 8)
  return (
    <section aria-labelledby="coming-up-heading">
      <div className="flex items-center justify-between gap-2">
        <h2 id="coming-up-heading" className="section-title">
          Coming up
        </h2>
        <NewTask />
      </div>
      {brief.isLoading ? (
        <div className="mt-3 space-y-2">
          {[0, 1, 2].map((index) => (
            <div key={index} className="shimmer h-10 rounded-md" />
          ))}
        </div>
      ) : items.length ? (
        <ComingUpList items={items} />
      ) : (
        <p className="mt-2 text-sm text-muted">Nothing due this week.</p>
      )}
      <Waiting />
    </section>
  )
}

/** The same on a narrow screen: one line over the conversation that opens the rest. */
export function ComingUpBar(): React.ReactElement | null {
  const brief = useBrief('week')
  const [open, setOpen] = React.useState(false)
  const { search } = useLocation()
  const items = brief.data?.due ?? []
  const next = items.find((item) => !item.overdue) ?? items[0]
  // Opening one of the items puts it over the page; the list has done its job.
  // biome-ignore lint/correctness/useExhaustiveDependencies: closes when an item opens
  React.useEffect(() => setOpen(false), [search])
  if (!next) return null
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          className="sticky top-14 z-10 -mx-4 mb-4 flex items-center gap-2 border-b border-line bg-canvas/95 px-4 py-2 text-left text-xs text-muted backdrop-blur-md sm:-mx-6 sm:px-6 lg:hidden"
        >
          <CalendarClock className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 truncate">
            {next.label}
            {next.date ? `, ${next.overdue ? 'was due ' : ''}${dueLabel(next.date)}` : ''}
          </span>
          {items.length > 1 ? (
            <span className="ml-auto shrink-0 text-accent">{items.length - 1} more</span>
          ) : null}
        </button>
      </DialogTrigger>
      <DialogContent title="Coming up">
        <ComingUpList items={items} />
        <Waiting />
      </DialogContent>
    </Dialog>
  )
}
