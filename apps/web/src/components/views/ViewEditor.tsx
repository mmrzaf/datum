import type { QueryResult, SavedQueryRequest } from '@datum/contracts'
import { semanticQuerySchema } from '@datum/contracts'
import { Link, useNavigate } from '@tanstack/react-router'
import { Search } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { api } from '../../lib/api'
import { useCreateView, useDefinitions, useUpdateView, useView } from '../../lib/hooks'
import {
  Button,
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
  Spinner,
  Textarea,
} from '../ui'

import { Cell } from './QueryTable'

export function defaultQuery(typeKey: string, isRelation: boolean): unknown {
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
  const [queryOnly, setQueryOnly] = React.useState(false)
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

  // A stored view the simple builder can reproduce exactly opens in Simple;
  // anything else is edited as a query so nothing is silently rewritten.
  const decided = React.useRef(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: decide once, after the stored view and definitions load
  React.useEffect(() => {
    if (!viewId || decided.current || !existing.data || !definitions.data || !typeKey) return
    decided.current = true
    const relation =
      definitions.data.find((definition) => definition.key === typeKey)?.kind === 'relation_type'
    let rebuilt: string | null = null
    try {
      rebuilt = JSON.stringify(buildSimpleQuery(relation))
    } catch {
      rebuilt = null
    }
    const simple = rebuilt === JSON.stringify(existing.data.query)
    setAdvanced(!simple)
    setQueryOnly(!simple)
  }, [existing.data, definitions.data, typeKey, viewId])

  const types = (definitions.data ?? []).filter(
    (definition) => definition.kind === 'entity_type' || definition.kind === 'relation_type',
  )
  const selectedType = types.find((type) => type.key === typeKey)
  const isRelation = selectedType?.kind === 'relation_type'
  const properties = (definitions.data ?? []).filter((definition) => definition.kind === 'property')

  const buildSimpleQuery = (relation: boolean): unknown => {
    const base = defaultQuery(typeKey, relation) as {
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
      return {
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
    }
    return { ...base, limit: Number(limit) || 100 }
  }

  const buildQuery = (): unknown =>
    advanced ? semanticQuerySchema.parse(JSON.parse(astText)) : buildSimpleQuery(isRelation)

  const hasQuery = advanced ? astText.trim().length > 0 : !!typeKey
  // biome-ignore lint/correctness/useExhaustiveDependencies: preview follows the form as it changes
  React.useEffect(() => {
    if (!hasQuery) return
    const timer = window.setTimeout(() => void doPreview(), 450)
    return () => window.clearTimeout(timer)
  }, [typeKey, filterProperty, filterOperator, filterValue, limit, advanced, astText, hasQuery])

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
        title={viewId ? 'Edit view' : 'New view'}
        description="Pick a type and optional filters. The preview shows what you’ll get."
        back={
          <Link to="/views" className="text-xs text-muted hover:text-ink">
            ← All views
          </Link>
        }
      />
      <form onSubmit={save} className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-5">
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
                placeholder="What this view is for"
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label>Show as</Label>
                <Select
                  value={presentation}
                  onValueChange={(value) => setPresentation(value as typeof presentation)}
                >
                  <SelectTrigger ariaLabel="Show as">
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
                <div className="section-title">Filters</div>
                <p className="mt-1 text-xs text-muted">
                  A simple filter, or edit the query directly.
                </p>
              </div>
              <Segmented
                value={advanced ? 'advanced' : 'visual'}
                onChange={(value) => {
                  if (value === 'advanced') {
                    if (!advanced) {
                      try {
                        setAstText(JSON.stringify(buildSimpleQuery(isRelation), null, 2))
                      } catch {
                        // keep whatever was typed
                      }
                    }
                    setAdvanced(true)
                  } else if (!queryOnly) {
                    setAdvanced(false)
                  }
                }}
                options={[
                  { value: 'visual', label: 'Simple' },
                  { value: 'advanced', label: 'Query' },
                ]}
              />
            </div>
            {queryOnly ? (
              <p className="text-xs text-muted">
                This view uses a query the simple filter can’t express, so it opens as a query.
              </p>
            ) : null}
            {advanced ? (
              <div>
                <Label htmlFor="view-ast">Query (JSON)</Label>
                <Textarea
                  id="view-ast"
                  rows={16}
                  value={astText}
                  onChange={(event) => setAstText(event.target.value)}
                  className="font-mono text-xs"
                  spellCheck={false}
                />
                <FieldHint>The query is checked before saving.</FieldHint>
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
                      {[
                        ['eq', 'is'],
                        ['contains', 'contains'],
                        ['startsWith', 'starts with'],
                        ['lt', 'is less than'],
                        ['gt', 'is more than'],
                      ].map(([operator, label]) => (
                        <SelectItem key={operator} value={operator ?? ''}>
                          {label}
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
            {error ? <p className="text-sm text-danger">{error}</p> : null}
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
        <aside className="min-w-0 space-y-3">
          <div className="surface p-4">
            <div className="section-title">Preview</div>
            {preview ? (
              <div className="mt-2">
                <div className="text-xs text-muted">
                  {preview.metadata.returned} rows · {preview.metadata.executionMs} ms
                </div>
                <div className="mt-2 max-h-[420px] overflow-auto">
                  <table className="w-full text-left text-xs">
                    <tbody className="divide-y divide-line">
                      {preview.data.slice(0, 12).map((row) => (
                        <tr key={JSON.stringify(row)}>
                          {Object.entries(row)
                            .slice(0, 1)
                            .map(([key, value]) => (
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
              <p className="mt-2 text-xs text-muted">
                Pick a type and the matching items appear here. Nothing is saved until you press
                Save.
              </p>
            )}
          </div>
        </aside>
      </form>
    </div>
  )
}
