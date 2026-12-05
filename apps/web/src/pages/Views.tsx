import type {
  ObjectRef,
  QueryResult,
  SavedQueryRequest,
  TimelineItem,
  Value,
} from '@datum/contracts'
import { semanticQuerySchema } from '@datum/contracts'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { Boxes, GitBranch, Plus, Search, Trash2 } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { ObjectChip, ValueView } from '../components/knowledge'
import {
  Badge,
  Button,
  EmptyState,
  FieldHint,
  Input,
  Label,
  PageHeader,
  Segmented,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Spinner,
  Textarea,
} from '../components/ui'
import { api } from '../lib/api'
import {
  useCreateView,
  useDefinitions,
  useDeleteView,
  useUpdateView,
  useView,
  useViews,
} from '../lib/hooks'
import { formatDate } from '../lib/utils'

function isObjectRef(value: unknown): value is ObjectRef {
  return (
    !!value && typeof value === 'object' && 'id' in value && 'kind' in value && 'label' in value
  )
}

function isValue(value: unknown): value is Value {
  return !!value && typeof value === 'object' && 'kind' in value && !('id' in value)
}

function Cell({
  value,
  objects,
}: {
  value: unknown
  objects?: Record<string, ObjectRef> | undefined
}): React.ReactElement {
  if (value === null || value === undefined) return <span className="text-faint">—</span>
  if (isObjectRef(value)) return <ObjectChip object={value} />
  if (value && typeof value === 'object' && 'objectId' in value) {
    const id = (value as { objectId?: unknown }).objectId
    if (typeof id === 'string') {
      const ref = objects?.[id]
      return ref ? (
        <ObjectChip object={ref} />
      ) : (
        <span className="text-[12px] text-faint">object {id.slice(0, 8)}</span>
      )
    }
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="text-faint">—</span>
    return (
      <span className="flex flex-wrap gap-1">
        {value.map((item) =>
          isObjectRef(item) ? (
            <ObjectChip key={item.id} object={item} />
          ) : item && typeof item === 'object' && 'objectId' in item ? (
            <Cell key={`role-${JSON.stringify(item)}`} value={item} objects={objects} />
          ) : isValue(item) ? (
            <span key={`value-${JSON.stringify(item)}`} className="text-[12.5px]">
              <ValueView value={item} />
            </span>
          ) : (
            <span key={`text-${String(item)}`} className="text-[12px]">
              {String(item)}
            </span>
          ),
        )}
      </span>
    )
  }
  if (isValue(value)) return <ValueView value={value} />
  if (typeof value === 'boolean') return <span>{value ? 'yes' : 'no'}</span>
  return <span className="text-[12.5px]">{String(value)}</span>
}

function QueryTable({ result }: { result: QueryResult }): React.ReactElement {
  const columns = result.data.length ? Object.keys(result.data[0] ?? {}) : []
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-faint">
        <span>{result.metadata.returned} rows</span>
        <span>·</span>
        <span>{result.metadata.executionMs} ms</span>
        <Badge tone={result.metadata.completeness === 'complete' ? 'success' : 'warning'}>
          {result.metadata.completeness}
        </Badge>
        <span className="font-mono">snapshot #{result.metadata.snapshot.seq}</span>
        <span>
          valid {result.metadata.resolvedScope.validFrom} → {result.metadata.resolvedScope.validTo}
        </span>
      </div>
      {result.warnings.map((warning) => (
        <div
          key={warning.code}
          className="rounded-md border border-warning/25 bg-warning-soft px-3 py-2 text-[11.5px] text-warning"
        >
          {warning.message}
        </div>
      ))}
      <div className="surface overflow-x-auto">
        <table className="w-full min-w-[520px] border-collapse text-left">
          <thead>
            <tr className="border-b border-line bg-panel-sunken/60">
              {columns.map((column) => (
                <th
                  key={column}
                  className="px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-faint"
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {result.data.map((row) => (
              <tr key={JSON.stringify(row)} className="align-top hover:bg-panel-sunken/30">
                {columns.map((column) => (
                  <td key={column} className="max-w-[360px] px-3 py-2.5">
                    <Cell value={row[column]} objects={result.objects} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {result.metadata.hasMore && result.metadata.nextCursor ? (
        <p className="text-[11px] text-muted">
          More rows exist than this projection displays. Use the API cursor from the query result to
          continue; saved-view pagination is not exposed in this screen yet.
        </p>
      ) : null}
    </div>
  )
}

export function ViewsPage(): React.ReactElement {
  const views = useViews()
  const remove = useDeleteView()
  return (
    <div>
      <PageHeader
        eyebrow="Perspectives"
        title="Saved ways of looking"
        description="A perspective binds a semantic query to a presentation. It is not a second database, and the record underneath stays one record."
        actions={
          <Link
            to="/views/new"
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-ink px-3 text-[12.5px] font-medium text-canvas transition-colors hover:bg-ink-soft"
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
          <div className="eyebrow">Views</div>
          <h2 className="display mt-1 text-[19px] text-ink">Saved views could not be loaded</h2>
          <p className="mt-2 text-[12.5px] text-muted">{views.error.message}</p>
          <Button className="mt-4" onClick={() => void views.refetch()}>
            Retry
          </Button>
        </div>
      ) : !views.data?.length ? (
        <div className="surface">
          <EmptyState
            icon={<Boxes className="h-6 w-6" />}
            title="No saved views yet"
            description="Create a reusable table, list, graph or timeline from a semantic query. Counts and dates remain exact."
            action={
              <Link to="/views/new" className="text-[12.5px] text-brass hover:underline">
                Create the first view →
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
                    className="text-[14px] font-medium text-ink hover:text-brass"
                  >
                    {view.name}
                  </Link>
                  <Badge tone="outline">{view.presentation.type}</Badge>
                </div>
                <p className="mt-0.5 line-clamp-1 text-[11.5px] leading-relaxed text-muted">
                  {view.description || 'A saved semantic projection'}
                </p>
              </div>
              <span className="hidden text-[10px] text-faint sm:block">
                {view.lastRunAt ? `run ${formatDate(view.lastRunAt)}` : 'not run yet'}
              </span>
              <div className="flex items-center gap-1">
                <Link
                  to="/views/$id"
                  params={{ id: view.id }}
                  className="rounded-md px-2.5 py-1 text-[12px] text-muted transition-colors hover:bg-panel-sunken hover:text-ink"
                >
                  Open
                </Link>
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
        eyebrow="Perspective"
        title={view.data?.name ?? 'Saved perspective'}
        description={view.data?.description ?? undefined}
        back={
          <Link to="/views" className="text-[11.5px] text-muted hover:text-ink">
            ← All perspectives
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
              Run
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
        <div className="rounded-lg border border-danger/25 bg-danger-soft px-4 py-3 text-[13px] text-danger">
          {view.error.message}
        </div>
      ) : run.isError ? (
        <div className="rounded-lg border border-danger/25 bg-danger-soft px-4 py-3 text-[13px] text-danger">
          {run.error.message}
        </div>
      ) : !payload ? null : payload.kind === 'query' ? (
        <QueryTable result={payload.result} />
      ) : payload.kind === 'graph' ? (
        <div className="space-y-4">
          {payload.warnings.map((warning) => (
            <div
              key={warning.code}
              className="rounded-md border border-warning/25 bg-warning-soft px-3 py-2 text-[11.5px] text-warning"
            >
              {warning.message}
            </div>
          ))}
          <div className="surface p-4">
            <div className="flex items-center gap-2 text-[12.5px] text-ink-soft">
              <GitBranch className="h-4 w-4 text-brass" />
              Graph presentation
            </div>
            <p className="mt-1 text-[11.5px] text-muted">
              The graph view starts from the entity and relation objects returned by this query.
              Open it in the graph explorer for traversal and inspection.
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
                if (first) void navigate({ to: '/graph', search: { focus: first.id } })
              }}
            >
              Open graph
            </Button>
          </div>
          <QueryTable result={payload.query} />
        </div>
      ) : (
        <div className="space-y-4">
          <div className="surface px-4 py-3 text-[11.5px] text-muted">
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
                <span className="text-[12.5px] text-ink-soft">{item.object.label}</span>
                <span className="text-[11px] text-faint">{formatDate(item.date)}</span>
              </Link>
            ))}
          </div>
          <QueryTable result={payload.query} />
        </div>
      )}
    </div>
  )
}

function defaultQuery(typeKey: string, isRelation: boolean): unknown {
  return {
    version: 1,
    patterns: [
      isRelation
        ? { kind: 'relation', bind: 'item', type: typeKey, includeSubtypes: true, roles: {} }
        : { kind: 'entity', bind: 'item', types: [typeKey], includeSubtypes: true },
    ],
    select: [
      { kind: 'object', term: { kind: 'var', name: 'item' }, as: 'item' },
      { kind: 'label', term: { kind: 'var', name: 'item' }, as: 'name' },
    ],
    orderBy: [{ by: 'name', direction: 'asc' }],
    limit: 100,
  }
}

export function ViewEditorPage({ viewId }: { viewId?: string }): React.ReactElement {
  const navigate = useNavigate()
  const definitions = useDefinitions()
  const existing = useView(viewId ?? '')
  const [name, setName] = React.useState('')
  const [description, setDescription] = React.useState('')
  const [typeKey, setTypeKey] = React.useState('')
  const [presentation, setPresentation] = React.useState<'table' | 'list' | 'graph' | 'timeline'>(
    'table',
  )
  const [timelineMode, setTimelineMode] = React.useState<
    'occurrence' | 'validity' | 'recorded' | 'target'
  >('occurrence')
  const [filterProperty, setFilterProperty] = React.useState('')
  const [filterValue, setFilterValue] = React.useState('')
  const [filterOperator, setFilterOperator] = React.useState('eq')
  const [limit, setLimit] = React.useState('100')
  const [advanced, setAdvanced] = React.useState(false)
  const [astText, setAstText] = React.useState('')
  const [error, setError] = React.useState<string | null>(null)
  const [preview, setPreview] = React.useState<QueryResult | null>(null)
  const [busy, setBusy] = React.useState(false)
  const create = useCreateView()
  const update = useUpdateView(viewId ?? '')

  React.useEffect(() => {
    if (!viewId || !existing.data) return
    setName(existing.data.name)
    setDescription(existing.data.description ?? '')
    setPresentation(existing.data.presentation.type as typeof presentation)
    setTimelineMode(
      (existing.data.presentation.timelineMode as typeof timelineMode) ?? 'occurrence',
    )
    setAdvanced(true)
    setAstText(JSON.stringify(existing.data.query, null, 2))
    const stored = existing.data.query as {
      patterns?: Array<{
        kind?: string
        types?: string[]
        type?: string
        property?: string
        value?: { kind?: string; value?: string }
      }>
      where?: {
        kind?: string
        op?: string
        left?: { kind?: string; property?: string }
        right?: { kind?: string; value?: { kind?: string; value?: string } }
      }
      limit?: number
    }
    const firstPattern = stored.patterns?.find(
      (pattern) => pattern.kind === 'entity' || pattern.kind === 'relation',
    )
    setTypeKey(firstPattern?.types?.[0] ?? firstPattern?.type ?? '')
    if (typeof stored.limit === 'number') setLimit(String(stored.limit))
    const where = stored.where
    if (
      where?.kind === 'compare' &&
      where.left?.kind === 'property' &&
      where.left.property &&
      where.right?.kind === 'value' &&
      where.right.value?.kind === 'text'
    ) {
      setFilterProperty(where.left.property)
      setFilterOperator(where.op ?? 'eq')
      setFilterValue(where.right.value.value ?? '')
    }
  }, [existing.data, viewId])

  const types = (definitions.data ?? []).filter(
    (definition) => definition.kind === 'entity_type' || definition.kind === 'relation_type',
  )
  const selectedType = types.find((type) => type.key === typeKey)
  const isRelation = selectedType?.kind === 'relation_type'
  const properties = (definitions.data ?? []).filter((definition) => definition.kind === 'property')

  const buildQuery = (): unknown => {
    if (advanced || viewId) {
      return semanticQuerySchema.parse(JSON.parse(astText))
    }
    const base = defaultQuery(typeKey, isRelation) as {
      patterns: unknown[]
      select: unknown[]
      orderBy: unknown[]
      limit: number
    }
    if (filterProperty && filterValue) {
      base.patterns.push({
        kind: 'property',
        subject: { kind: 'var', name: 'item' },
        property: filterProperty,
      })
      base.select.push({
        kind: 'property',
        subject: { kind: 'var', name: 'item' },
        property: filterProperty,
        as: 'value',
      })
      const schema = {
        version: 1,
        patterns: base.patterns,
        where: {
          kind: 'compare',
          op: filterOperator,
          left: {
            kind: 'property',
            subject: { kind: 'var', name: 'item' },
            property: filterProperty,
          },
          right: { kind: 'value', value: { kind: 'text', value: filterValue } },
        },
        select: base.select,
        orderBy: base.orderBy,
        limit: Number(limit) || 100,
      }
      return schema
    }
    return { ...base, limit: Number(limit) || 100 }
  }

  const doPreview = async () => {
    setError(null)
    setBusy(true)
    try {
      const query = buildQuery()
      const result = await api.query(query)
      setPreview(result)
    } catch (previewError) {
      setError(previewError instanceof Error ? previewError.message : String(previewError))
    } finally {
      setBusy(false)
    }
  }

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    if (!name.trim() || (!viewId && !typeKey)) {
      setError('A name and a base type are required.')
      return
    }
    setBusy(true)
    try {
      const request: SavedQueryRequest = {
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        query: buildQuery() as SavedQueryRequest['query'],
        presentation: {
          type: presentation,
          ...(presentation === 'timeline' ? { timelineMode } : {}),
        },
      }
      const created = viewId ? await update.mutateAsync(request) : await create.mutateAsync(request)
      toast.success(viewId ? 'View updated' : 'View saved')
      void navigate({ to: '/views/$id', params: { id: created.id } })
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow={viewId ? 'Edit view' : 'New view'}
        title={viewId ? 'Revise this projection' : 'Compose a projection'}
        description="Start with a type and optional filters, or edit the semantic AST directly. The preview uses the same query engine as the application."
        back={
          <Link to="/views" className="text-[11.5px] text-muted hover:text-ink">
            ← All views
          </Link>
        }
      />
      <form onSubmit={save} className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-5">
          <div className="surface space-y-4 p-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="view-name">Name</Label>
                <Input
                  id="view-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Open commitments"
                />
              </div>
              <div>
                <Label htmlFor="view-type">Base type</Label>
                <Select
                  value={typeKey}
                  onValueChange={(value) => {
                    setTypeKey(value)
                    setAstText(
                      JSON.stringify(
                        defaultQuery(
                          value,
                          types.find((type) => type.key === value)?.kind === 'relation_type',
                        ),
                        null,
                        2,
                      ),
                    )
                    setPreview(null)
                  }}
                >
                  <SelectTrigger ariaLabel="Base type">
                    <SelectValue placeholder="Choose a type" />
                  </SelectTrigger>
                  <SelectContent>
                    {types.map((type) => (
                      <SelectItem key={type.key} value={type.key}>
                        {type.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label htmlFor="view-description">Description (optional)</Label>
              <Input
                id="view-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="What this projection is for"
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label>Presentation</Label>
                <Select
                  value={presentation}
                  onValueChange={(value) => setPresentation(value as typeof presentation)}
                >
                  <SelectTrigger ariaLabel="Presentation">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="table">Table</SelectItem>
                    <SelectItem value="graph">Graph</SelectItem>
                    <SelectItem value="timeline">Timeline</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {presentation === 'timeline' ? (
                <div>
                  <Label>Timeline mode</Label>
                  <Select
                    value={timelineMode}
                    onValueChange={(value) => setTimelineMode(value as typeof timelineMode)}
                  >
                    <SelectTrigger ariaLabel="Timeline mode">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {['occurrence', 'validity', 'recorded', 'target'].map((mode) => (
                        <SelectItem key={mode} value={mode}>
                          {mode}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : (
                <div>
                  <Label>Limit</Label>
                  <Input
                    value={limit}
                    onChange={(event) => setLimit(event.target.value)}
                    inputMode="numeric"
                  />
                </div>
              )}
            </div>
          </div>

          <div className="surface space-y-4 p-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="eyebrow">Filters</div>
                <p className="mt-1 text-[11.5px] text-muted">
                  A simple property filter, or the AST editor for exact semantics.
                </p>
              </div>
              <Segmented
                value={advanced ? 'advanced' : 'visual'}
                onChange={(value) => {
                  if (viewId) return
                  setAdvanced(value === 'advanced')
                }}
                options={[
                  { value: 'visual', label: 'Visual' },
                  { value: 'advanced', label: 'AST' },
                ]}
              />
            </div>
            {viewId ? (
              <p className="text-[11.5px] text-muted">
                Editing preserves the stored query exactly. Use the AST editor for structural
                changes; the visual builder is available for new views.
              </p>
            ) : null}
            {advanced ? (
              <div>
                <Label htmlFor="view-ast">Semantic query AST</Label>
                <Textarea
                  id="view-ast"
                  rows={16}
                  value={astText}
                  onChange={(event) => setAstText(event.target.value)}
                  className="font-mono text-[11.5px]"
                  spellCheck={false}
                />
                <FieldHint>
                  JSON is validated against the versioned query contract before saving.
                </FieldHint>
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-[1fr_130px_1fr]">
                <div>
                  <Label>Property</Label>
                  <Select value={filterProperty} onValueChange={setFilterProperty}>
                    <SelectTrigger ariaLabel="Property filter">
                      <SelectValue placeholder="No property filter" />
                    </SelectTrigger>
                    <SelectContent>
                      {properties.map((property) => (
                        <SelectItem key={property.key} value={property.key}>
                          {property.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Operator</Label>
                  <Select value={filterOperator} onValueChange={setFilterOperator}>
                    <SelectTrigger ariaLabel="Operator">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {['eq', 'contains', 'startsWith', 'lt', 'gt'].map((operator) => (
                        <SelectItem key={operator} value={operator}>
                          {operator}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Text value</Label>
                  <Input
                    value={filterValue}
                    onChange={(event) => setFilterValue(event.target.value)}
                    placeholder="e.g. active"
                  />
                </div>
              </div>
            )}
            {error ? <p className="text-[12px] text-danger">{error}</p> : null}
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void doPreview()} disabled={busy || !typeKey}>
                {busy ? <Spinner /> : <Search className="h-3.5 w-3.5" />}
                Preview
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={busy || !name.trim() || (!viewId && !typeKey)}
              >
                {viewId ? 'Save changes' : 'Save view'}
              </Button>
            </div>
          </div>
        </div>
        <aside className="space-y-3">
          <div className="surface p-4">
            <div className="eyebrow">Preview</div>
            {preview ? (
              <div className="mt-2">
                <div className="text-[11.5px] text-muted">
                  {preview.metadata.returned} rows · {preview.metadata.executionMs} ms
                </div>
                <div className="mt-2 max-h-[420px] overflow-auto">
                  <table className="w-full text-left text-[11px]">
                    <tbody className="divide-y divide-line">
                      {preview.data.slice(0, 12).map((row) => (
                        <tr key={JSON.stringify(row)}>
                          {Object.entries(row).map(([key, value]) => (
                            <td key={key} className="px-1.5 py-1.5">
                              <Cell value={value} objects={preview.objects} />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <p className="mt-2 text-[11.5px] text-muted">
                Choose a type and preview the query. No record is written by previewing.
              </p>
            )}
          </div>
        </aside>
      </form>
    </div>
  )
}
