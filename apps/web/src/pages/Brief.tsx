import type { BriefItem, ResurfacingItem } from '@datum/contracts'
import { Link } from '@tanstack/react-router'
import {
  ArrowUpRight,
  CalendarClock,
  CircleAlert,
  Clock3,
  Inbox,
  ListTodo,
  RefreshCw,
  Sparkles,
} from 'lucide-react'
import * as React from 'react'
import { Badge, Button, EmptyState, PageHeader, Segmented, Spinner } from '../components/ui'
import { useBrief } from '../lib/hooks'
import { formatDate, formatDateTime, relativeTime } from '../lib/utils'

function itemIcon(kind: BriefItem['kind']): React.ReactElement {
  if (kind === 'task') return <ListTodo className="h-3.5 w-3.5" />
  if (kind === 'commitment') return <Sparkles className="h-3.5 w-3.5" />
  if (kind === 'obligation') return <CircleAlert className="h-3.5 w-3.5" />
  if (kind === 'proposal') return <Inbox className="h-3.5 w-3.5" />
  if (kind === 'question') return <Clock3 className="h-3.5 w-3.5" />
  if (kind === 'conflict') return <CircleAlert className="h-3.5 w-3.5" />
  return <RefreshCw className="h-3.5 w-3.5" />
}

function BriefLink({
  item,
  children,
  className,
}: {
  item: BriefItem
  children: React.ReactNode
  className?: string
}): React.ReactElement {
  if (item.kind === 'proposal') {
    return (
      <Link to="/review" search={{ proposal: item.id }} className={className}>
        {children}
      </Link>
    )
  }
  if (item.kind === 'question') {
    return (
      <Link to="/review" search={{ tab: 'questions' }} className={className}>
        {children}
      </Link>
    )
  }
  if (item.kind === 'conflict') {
    return (
      <Link to="/review" search={{ tab: 'conflicts' }} className={className}>
        {children}
      </Link>
    )
  }
  const id = item.objectId ?? item.id
  return (
    <Link to="/objects/$id" params={{ id }} className={className}>
      {children}
    </Link>
  )
}

function ResurfacingLink({
  item,
  children,
  className,
}: {
  item: ResurfacingItem
  children: React.ReactNode
  className?: string
}): React.ReactElement {
  if (item.kind === 'question') {
    return (
      <Link to="/review" search={{ tab: 'questions' }} className={className}>
        {children}
      </Link>
    )
  }
  if (item.kind === 'proposal') {
    return (
      <Link to="/review" search={{ proposal: item.id }} className={className}>
        {children}
      </Link>
    )
  }
  return (
    <Link to="/objects/$id" params={{ id: item.objectId ?? item.id }} className={className}>
      {children}
    </Link>
  )
}

function DueRow({ item }: { item: BriefItem }): React.ReactElement {
  return (
    <BriefLink
      item={item}
      className="group flex items-start gap-3 border-b border-line py-3 last:border-b-0"
    >
      <span className={item.overdue ? 'mt-0.5 text-danger' : 'mt-0.5 text-faint'}>
        {itemIcon(item.kind)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] text-ink group-hover:text-brass">{item.label}</span>
        <span className="mt-0.5 block text-[11px] text-faint">
          {item.detail}
          {item.overdue ? ' · overdue' : ''}
        </span>
      </span>
      <span
        className={`shrink-0 font-mono text-[10.5px] ${item.overdue ? 'text-danger' : 'text-muted'}`}
      >
        {item.date ? formatDate(item.date) : ''}
      </span>
    </BriefLink>
  )
}

function WaitingRow({ item }: { item: BriefItem }): React.ReactElement {
  return (
    <BriefLink
      item={item}
      className="group flex items-start gap-3 border-b border-line py-3 last:border-b-0"
    >
      <span className="mt-0.5 text-brass">{itemIcon(item.kind)}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] text-ink group-hover:text-brass">{item.label}</span>
        <span className="mt-0.5 block text-[11px] text-faint">{item.detail}</span>
      </span>
      <ArrowUpRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint group-hover:text-brass" />
    </BriefLink>
  )
}

export function BriefPage(): React.ReactElement {
  const [window, setWindow] = React.useState<'day' | 'week'>('day')
  const brief = useBrief(window)

  return (
    <div className="mx-auto w-full max-w-[1080px]">
      <PageHeader
        eyebrow="Brief"
        title="What matters now"
        description="A deterministic reading of due work, open loops and quiet corners. It changes nothing in the record."
        actions={
          <Segmented
            value={window}
            onChange={setWindow}
            options={[
              { value: 'day', label: 'Today' },
              { value: 'week', label: 'This week' },
            ]}
          />
        }
      />

      {brief.isLoading ? (
        <div className="surface flex items-center justify-center py-20">
          <Spinner className="h-5 w-5" />
        </div>
      ) : brief.isError || !brief.data ? (
        <div className="surface">
          <EmptyState
            icon={<CalendarClock className="h-6 w-6" />}
            title="The brief could not be read"
            description={brief.error?.message ?? 'Try again in a moment.'}
            action={
              <Button variant="secondary" onClick={() => void brief.refetch()}>
                Try again
              </Button>
            }
          />
        </div>
      ) : (
        <div className="space-y-8">
          <section className="surface overflow-hidden">
            <div className="border-b border-line bg-accent px-5 py-5 text-accent-ink sm:px-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="text-[10px] uppercase tracking-[0.16em] text-accent-ink/60">
                    {formatDateTime(brief.data.generatedAt)}
                  </div>
                  <h2 className="display mt-1 max-w-xl text-[24px] leading-tight text-accent-ink sm:text-[28px]">
                    {brief.data.headline}
                  </h2>
                </div>
                <div className="flex flex-wrap gap-4 text-[11px] text-accent-ink/75">
                  <span>
                    <strong className="font-mono text-[15px] text-accent-ink">
                      {brief.data.counts.due}
                    </strong>{' '}
                    due
                  </span>
                  <span>
                    <strong className="font-mono text-[15px] text-accent-ink">
                      {brief.data.counts.waitingDecisions + brief.data.counts.openQuestions}
                    </strong>{' '}
                    waiting
                  </span>
                  <span>
                    <strong className="font-mono text-[15px] text-accent-ink">
                      {brief.data.counts.openCommitments + brief.data.counts.openTasks}
                    </strong>{' '}
                    open
                  </span>
                </div>
              </div>
            </div>
            <div className="grid gap-x-8 px-5 py-4 text-[11.5px] text-muted sm:grid-cols-3 sm:px-6">
              <span>
                {brief.data.range.from} → {brief.data.range.to}
              </span>
              <span>{brief.data.counts.recentCaptures} captures in this window</span>
              <span>{brief.data.counts.resurfacing} quiet or stale items worth a look</span>
            </div>
          </section>

          <div className="grid gap-8 lg:grid-cols-[minmax(0,1.15fr)_minmax(280px,0.85fr)]">
            <div className="space-y-8">
              <section aria-labelledby="brief-due">
                <div className="flex items-baseline justify-between gap-2 border-b border-line pb-2">
                  <h2 id="brief-due" className="eyebrow">
                    Due
                  </h2>
                  <span className="text-[10.5px] text-faint">
                    {brief.data.counts.overdue
                      ? `${brief.data.counts.overdue} overdue`
                      : 'nothing overdue'}
                  </span>
                </div>
                {brief.data.due.length ? (
                  <div className="mt-1">
                    {brief.data.due.map((item) => (
                      <DueRow key={`${item.kind}-${item.id}`} item={item} />
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 text-[12.5px] text-muted">
                    No task, promise or obligation is due in this window.
                  </p>
                )}
              </section>

              <section aria-labelledby="brief-waiting">
                <div className="flex items-baseline justify-between gap-2 border-b border-line pb-2">
                  <h2 id="brief-waiting" className="eyebrow">
                    Waiting for you
                  </h2>
                  <span className="text-[10.5px] text-faint">
                    {brief.data.counts.waitingDecisions + brief.data.counts.openQuestions} items
                  </span>
                </div>
                {brief.data.waiting.length ? (
                  <div className="mt-1">
                    {brief.data.waiting.map((item) => (
                      <WaitingRow key={`${item.kind}-${item.id}`} item={item} />
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 text-[12.5px] text-muted">
                    Nothing requires judgment. Ordinary work continues without a queue.
                  </p>
                )}
              </section>

              <section aria-labelledby="brief-recent">
                <div className="flex items-baseline justify-between gap-2 border-b border-line pb-2">
                  <h2 id="brief-recent" className="eyebrow">
                    Recently captured
                  </h2>
                  <Link to="/" className="text-[11px] text-muted hover:text-ink">
                    Open the trail
                  </Link>
                </div>
                {brief.data.recent.length ? (
                  <div className="mt-1">
                    {brief.data.recent.map((item) => (
                      <BriefLink
                        key={item.id}
                        item={item}
                        className="group block border-b border-line py-3 last:border-b-0"
                      >
                        <span className="flex items-baseline justify-between gap-3">
                          <span className="truncate text-[13px] text-ink group-hover:text-brass">
                            {item.label}
                          </span>
                          <span className="shrink-0 text-[10.5px] text-faint">
                            {item.date ? relativeTime(item.date) : ''}
                          </span>
                        </span>
                        <span className="mt-0.5 line-clamp-2 block text-[11.5px] text-muted">
                          {item.detail}
                        </span>
                      </BriefLink>
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 text-[12.5px] text-muted">Nothing captured in this window.</p>
                )}
              </section>
            </div>

            <aside className="space-y-8">
              <section aria-labelledby="brief-resurfacing">
                <div className="flex items-baseline justify-between gap-2 border-b border-line pb-2">
                  <h2 id="brief-resurfacing" className="eyebrow">
                    Worth revisiting
                  </h2>
                  <Badge tone={brief.data.counts.resurfacing ? 'brass' : 'outline'}>
                    {brief.data.counts.resurfacing}
                  </Badge>
                </div>
                {brief.data.resurfacing.length ? (
                  <div className="mt-1">
                    {brief.data.resurfacing.map((item) => (
                      <ResurfacingLink
                        key={`${item.kind}-${item.id}-${item.ageDays}`}
                        item={item}
                        className="group block border-b border-line py-3 last:border-b-0"
                      >
                        <span className="flex items-baseline justify-between gap-2">
                          <span className="text-[12.5px] text-ink-soft group-hover:text-ink">
                            {item.label}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-faint">
                            {item.ageDays}d
                          </span>
                        </span>
                        <span className="mt-0.5 block text-[11px] text-faint">{item.detail}</span>
                      </ResurfacingLink>
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 text-[12.5px] leading-relaxed text-muted">
                    Nothing is quietly rotting. Captures you have opened, promises you have kept and
                    questions you have answered do not appear here.
                  </p>
                )}
              </section>

              <section className="rounded-md border border-line bg-panel-sunken/50 p-4">
                <div className="flex items-center gap-2 text-[11px] uppercase tracking-[0.12em] text-muted">
                  <CalendarClock className="h-3.5 w-3.5" />
                  Calendar
                </div>
                <p className="mt-2 text-[12px] leading-relaxed text-muted">
                  Subscribe to the read-only feed in a calendar app. Tasks, promises and obligations
                  appear as all-day events; nothing is written back.
                </p>
                <Link
                  to="/settings"
                  className="mt-2 inline-flex items-center gap-1 text-[11.5px] text-brass hover:underline"
                >
                  Create a feed link <ArrowUpRight className="h-3 w-3" />
                </Link>
              </section>
            </aside>
          </div>
        </div>
      )}
    </div>
  )
}
