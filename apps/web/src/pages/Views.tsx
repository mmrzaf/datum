import type { ObjectRef, QueryResult, TimelineItem } from '@datum/contracts'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { Boxes, GitBranch, Plus, Trash2 } from 'lucide-react'
import type * as React from 'react'
import { toast } from 'sonner'
import { Badge, Button, EmptyState, PageHeader, Skeleton, Spinner } from '../components/ui'
import { isObjectRef, QueryTable } from '../components/views/QueryTable'
import { ViewEditorPage } from '../components/views/ViewEditor'
import { api } from '../lib/api'
import { useDeleteView, useView, useViews } from '../lib/hooks'
import { formatDate } from '../lib/utils'

export function ViewsPage(): React.ReactElement {
  const views = useViews()
  const remove = useDeleteView()
  return (
    <div>
      <PageHeader
        title="Saved views"
        description="A saved view is a question you ask often, shown as a table, graph or timeline."
        actions={
          <Link
            to="/views/new"
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-accent px-3.5 text-sm font-medium text-accent-ink transition-colors hover:opacity-90"
          >
            <Plus className="h-3.5 w-3.5" />
            New view
          </Link>
        }
      />
      {views.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} className="h-32" />
          ))}
        </div>
      ) : views.isError ? (
        <div className="surface p-5">
          <div className="section-title">Views</div>
          <h2 className="mt-1 text-xl text-ink">Couldn’t load saved views</h2>
          <p className="mt-2 text-sm text-muted">{views.error.message}</p>
          <Button className="mt-4" onClick={() => void views.refetch()}>
            Retry
          </Button>
        </div>
      ) : !views.data?.length ? (
        <div className="surface">
          <EmptyState
            icon={<Boxes className="h-6 w-6" />}
            title="No saved views yet"
            description="Save a list you look at often, like open promises or people at one company."
            action={
              <Link to="/views/new" className="text-sm text-accent hover:underline">
                Create a view →
              </Link>
            }
          />
        </div>
      ) : (
        <div className="divide-y divide-line border-t border-line">
          {views.data.map((view) => (
            <div
              key={view.id}
              className="flex flex-wrap items-center gap-x-5 gap-y-2 py-4 transition-colors hover:bg-panel-sunken/30"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to="/views/$id"
                    params={{ id: view.id }}
                    className="text-base font-medium text-ink hover:text-accent"
                  >
                    {view.name}
                  </Link>
                  {view.presentation.type !== 'table' ? (
                    <Badge tone="outline">{view.presentation.type}</Badge>
                  ) : null}
                </div>
                <p className="mt-0.5 line-clamp-1 text-xs leading-relaxed text-muted">
                  {view.description || 'No description'}
                </p>
              </div>
              {view.lastRunAt ? (
                <span className="hidden text-xs text-faint sm:block">
                  Opened {formatDate(view.lastRunAt)}
                </span>
              ) : null}
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Delete ${view.name}`}
                  onClick={() => {
                    if (window.confirm(`Delete the view “${view.name}”?`)) {
                      remove.mutate(view.id, {
                        onSuccess: () => toast.success('View deleted'),
                        onError: (error) => toast.error(error.message),
                      })
                    }
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5 text-faint" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function ViewDetailPage(): React.ReactElement {
  const { id } = useParams({ from: '/views/$id' })
  const view = useView(id)
  const run = useQuery({
    queryKey: ['view-run', id],
    queryFn: () => api.runView(id),
    enabled: !!view.data,
  })
  const navigate = useNavigate()

  const payload = run.data as
    | { kind: 'query'; result: QueryResult }
    | {
        kind: 'graph'
        graph: unknown
        query: QueryResult
        warnings: Array<{ code: string; message: string }>
      }
    | {
        kind: 'timeline'
        timeline: { items: TimelineItem[]; truncated: boolean }
        query: QueryResult
        warnings: Array<{ code: string; message: string }>
      }
    | undefined

  return (
    <div>
      <PageHeader
        title={view.data?.name ?? 'Saved perspective'}
        description={view.data?.description ?? undefined}
        back={
          <Link to="/views" className="text-xs text-muted hover:text-ink">
            ← All views
          </Link>
        }
        actions={
          <div className="flex gap-2">
            <Button
              variant="secondary"
              onClick={() => void run.refetch()}
              disabled={run.isFetching}
            >
              {run.isFetching ? <Spinner /> : null}
              Refresh
            </Button>
            <Button
              variant="secondary"
              onClick={() => void navigate({ to: '/views/$id/edit', params: { id } })}
            >
              Edit
            </Button>
          </div>
        }
      />
      {run.isLoading || view.isLoading ? (
        <Skeleton className="h-64" />
      ) : view.isError ? (
        <div className="rounded-lg border border-danger/25 bg-danger-soft px-4 py-3 text-sm text-danger">
          {view.error.message}
        </div>
      ) : run.isError ? (
        <div className="rounded-lg border border-danger/25 bg-danger-soft px-4 py-3 text-sm text-danger">
          {run.error.message}
        </div>
      ) : !payload ? null : payload.kind === 'query' ? (
        <QueryTable result={payload.result} />
      ) : payload.kind === 'graph' ? (
        <div className="space-y-4">
          {payload.warnings.map((warning) => (
            <div
              key={warning.code}
              className="rounded-md border border-warning/25 bg-warning-soft px-3 py-2 text-xs text-warning"
            >
              {warning.message}
            </div>
          ))}
          <div className="surface p-4">
            <div className="flex items-center gap-2 text-sm text-ink-soft">
              <GitBranch className="h-4 w-4 text-accent" />
              Graph
            </div>
            <p className="mt-1 text-xs text-muted">
              This view starts from the things this query finds. Open it in Explore to follow
              connections.
            </p>
            <Button
              variant="secondary"
              size="sm"
              className="mt-3"
              disabled={
                !payload.query.data
                  .flatMap((row) => Object.values(row))
                  .some((value) => isObjectRef(value))
              }
              onClick={() => {
                const first = payload.query.data
                  .flatMap((row) => Object.values(row))
                  .find((value): value is ObjectRef => isObjectRef(value))
                if (first)
                  void navigate({ to: '/explore', search: { view: 'graph', focus: first.id } })
              }}
            >
              Open graph
            </Button>
          </div>
          <QueryTable result={payload.query} />
        </div>
      ) : (
        <div className="space-y-4">
          <div className="surface px-4 py-3 text-xs text-muted">
            {payload.timeline.items.length} timeline items
            {payload.timeline.truncated ? ' · truncated' : ''}
          </div>
          <div className="surface divide-y divide-line overflow-hidden">
            {payload.timeline.items.map((item) => (
              <Link
                key={item.id}
                to="/objects/$id"
                params={{ id: item.object.id }}
                className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-panel-sunken/50"
              >
                <span className="text-sm text-ink-soft">{item.object.label}</span>
                <span className="text-xs text-faint">{formatDate(item.date)}</span>
              </Link>
            ))}
          </div>
          <QueryTable result={payload.query} />
        </div>
      )}
    </div>
  )
}

export function ViewEditRoute(): React.ReactElement {
  const { id } = useParams({ from: '/views/$id/edit' })
  return <ViewEditorPage viewId={id} />
}
