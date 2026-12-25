import type { HistoryEntryView, RelationAppearanceView } from '@datum/contracts'
import { formatMoneyExact } from '@datum/kernel'
import { Link } from '@tanstack/react-router'
import { ArrowUpRight, Banknote, CalendarClock, FileText, ListTodo, Sparkles } from 'lucide-react'
import type * as React from 'react'
import { useDossier } from '../lib/hooks'
import { formatDate, formatDateTime } from '../lib/utils'
import { RelationCard, StatusBadge } from './knowledge'
import { EmptyState, Spinner } from './ui'

function Section({
  title,
  action,
  children,
}: {
  title: string
  action?: React.ReactNode
  children: React.ReactNode
}): React.ReactElement {
  return (
    <section>
      <div className="flex items-baseline justify-between gap-2 border-b border-line pb-2">
        <h3 className="section-title">{title}</h3>
        {action}
      </div>
      <div className="mt-2">{children}</div>
    </section>
  )
}

export function DossierPanel({
  objectId,
  relations,
  history,
}: {
  objectId: string
  relations: RelationAppearanceView[]
  history: HistoryEntryView[]
}): React.ReactElement {
  const dossier = useDossier(objectId)
  if (dossier.isLoading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Spinner className="h-5 w-5" />
      </div>
    )
  }
  if (dossier.isError || !dossier.data) {
    return (
      <div className="surface">
        <EmptyState
          icon={<FileText className="h-6 w-6" />}
          title="Couldn’t load this"
          description={dossier.error?.message ?? 'Try again in a moment.'}
        />
      </div>
    )
  }
  const data = dossier.data
  const open = data.commitments.length + data.obligations.length + data.tasks.length

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="space-y-7">
        <p className="text-sm leading-relaxed text-muted">
          {open
            ? `${open} open item${open === 1 ? '' : 's'} connect to this identity.`
            : 'No open promises, money or related tasks touch this identity.'}
        </p>

        <Section
          title="Promises"
          action={
            data.commitments.length ? (
              <span className="font-mono text-xs text-faint">{data.commitments.length}</span>
            ) : null
          }
        >
          {data.commitments.length ? (
            <div className="divide-y divide-line">
              {data.commitments.map((commitment) => (
                <Link
                  key={commitment.commitmentId}
                  to="/objects/$id"
                  params={{ id: commitment.commitmentId }}
                  className="group flex items-start gap-3 py-2.5"
                >
                  <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm text-ink-soft group-hover:text-ink">
                      {commitment.action ?? commitment.label}
                    </span>
                    <span className="mt-0.5 block text-xs text-faint">
                      {commitment.committer.id === objectId
                        ? `You promised ${commitment.beneficiary.label}`
                        : `Promised by ${commitment.committer.label}`}
                      {commitment.dueDate ? ` · due ${formatDate(commitment.dueDate)}` : ''}
                      {commitment.overdue ? ' · overdue' : ''}
                    </span>
                  </span>
                  <StatusBadge status={commitment.status} />
                </Link>
              ))}
            </div>
          ) : (
            <p className="text-sm text-faint">No open promises.</p>
          )}
        </Section>

        <Section title="Money">
          {data.obligations.length ? (
            <div className="divide-y divide-line">
              {data.obligations.map((obligation) => (
                <Link
                  key={obligation.obligationId}
                  to="/objects/$id"
                  params={{ id: obligation.obligationId }}
                  className="group flex items-start gap-3 py-2.5"
                >
                  <Banknote className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm text-ink-soft group-hover:text-ink">
                      {obligation.obligationLabel}
                    </span>
                    <span className="mt-0.5 block text-xs text-faint">
                      {obligation.balance !== null
                        ? `${formatMoneyExact(obligation.balance, obligation.currency)} left`
                        : obligation.principal !== null
                          ? formatMoneyExact(obligation.principal, obligation.currency)
                          : 'amount unknown'}
                      {obligation.dueDate ? ` · due ${formatDate(obligation.dueDate)}` : ''}
                    </span>
                  </span>
                  <StatusBadge status={obligation.status} />
                </Link>
              ))}
            </div>
          ) : (
            <p className="text-sm text-faint">No open payments.</p>
          )}
        </Section>

        <Section title="Tasks">
          {data.tasks.length ? (
            <div className="divide-y divide-line">
              {data.tasks.map((task) => (
                <Link
                  key={task.taskId}
                  to="/objects/$id"
                  params={{ id: task.taskId }}
                  className="group flex items-start gap-3 py-2.5"
                >
                  <ListTodo className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm text-ink-soft group-hover:text-ink">
                      {task.action ?? task.label}
                    </span>
                    <span className="mt-0.5 block text-xs text-faint">
                      {task.dueDate ? `due ${formatDate(task.dueDate)}` : 'no deadline'}
                      {task.overdue ? ' · overdue' : ''}
                    </span>
                  </span>
                  <StatusBadge status={task.status} />
                </Link>
              ))}
            </div>
          ) : (
            <p className="text-sm text-faint">No related tasks.</p>
          )}
        </Section>

        <Section title="Mentioned in">
          {data.recentSources.length ? (
            <div className="divide-y divide-line">
              {data.recentSources.map((source) => (
                <Link
                  key={source.id}
                  to="/objects/$id"
                  params={{ id: source.id }}
                  className="group block py-2.5"
                >
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="text-sm text-ink-soft group-hover:text-accent">
                      {source.title}
                    </span>
                    <span className="shrink-0 text-xs text-faint">
                      {formatDate(source.createdAt)}
                    </span>
                  </span>
                  {source.excerpt ? (
                    <span className="mt-0.5 line-clamp-2 text-xs text-muted">{source.excerpt}</span>
                  ) : null}
                </Link>
              ))}
            </div>
          ) : (
            <p className="text-sm text-faint">Not mentioned in any note yet.</p>
          )}
        </Section>
      </div>

      <aside className="space-y-6">
        <div className="surface p-4">
          <div className="section-title">Summary</div>
          <dl className="mt-2 space-y-1.5 text-xs">
            <div className="flex justify-between">
              <dt className="text-muted">Promises</dt>
              <dd className="font-mono text-ink-soft">{data.commitments.length}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted">Payments</dt>
              <dd className="font-mono text-ink-soft">{data.obligations.length}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted">Tasks</dt>
              <dd className="font-mono text-ink-soft">{data.tasks.length}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted">Sources</dt>
              <dd className="font-mono text-ink-soft">{data.recentSources.length}</dd>
            </div>
          </dl>
        </div>

        <div className="surface p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="section-title">Connections</div>
            <Link
              to="/explore"
              search={{ view: 'graph' }}
              className="text-xs text-accent hover:underline"
            >
              Graph <ArrowUpRight className="inline h-3 w-3" />
            </Link>
          </div>
          <div className="mt-3 space-y-2">
            {relations.slice(0, 5).map((relation) => (
              <RelationCard
                key={`${relation.relationId}-${relation.typeKey}`}
                relation={relation}
              />
            ))}
            {!relations.length ? <p className="text-xs text-faint">No connections yet.</p> : null}
          </div>
        </div>

        <div className="surface p-4">
          <div className="section-title">Recent changes</div>
          {history.length ? (
            <div className="mt-2 space-y-2">
              {history.slice(0, 6).map((entry) => (
                <div key={`${entry.changesetId}-${entry.kind}-${entry.seq}`}>
                  <div className="text-xs text-ink-soft">{entry.summary}</div>
                  <div className="flex items-center gap-1.5 text-xs text-faint">
                    <CalendarClock className="h-2.5 w-2.5" />
                    {formatDateTime(entry.at)}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="mt-2 text-xs text-faint">No changes yet.</p>
          )}
        </div>
      </aside>
    </div>
  )
}
