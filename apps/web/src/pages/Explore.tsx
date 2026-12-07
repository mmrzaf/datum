import type { ObjectRef, SearchHit } from '@datum/contracts'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { CalendarDays, Layers, Search, X } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { GraphView } from '../components/explore/GraphView'
import { NewItem } from '../components/explore/NewItem'
import { TimelineView } from '../components/explore/TimelineView'
import { ObjectIcon } from '../components/knowledge'
import {
  Button,
  Dialog,
  DialogContent,
  EmptyState,
  Input,
  Label,
  Segmented,
  Skeleton,
} from '../components/ui'
import { api } from '../lib/api'
import {
  useBrowse,
  useCreateView,
  useGraphQuery,
  useOwnerLabel,
  useProgressiveSearch,
  useSettings,
  useTrail,
  useViews,
} from '../lib/hooks'
import { ObjectLink } from '../lib/shell'
import { cn, hitLabel, relativeTime } from '../lib/utils'

type View = 'list' | 'graph' | 'timeline'
type Scope = 'all' | 'entity' | 'source'

function Snippet({ text }: { text: string }): React.ReactElement {
  const parts = text.split(/(<mark>.*?<\/mark>)/gi)
  return (
    <span>
      {parts.map((part, index) =>
        /^<mark>/i.test(part) ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts come from one split and never reorder
          <mark key={index} className="rounded-sm bg-warning-soft px-0.5 text-ink">
            {part.replace(/<\/?mark>/gi, '')}
          </mark>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts come from one split and never reorder
          <React.Fragment key={index}>{part.replace(/<[^>]+>/g, '')}</React.Fragment>
        ),
      )}
    </span>
  )
}

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = React.useState(value)
  React.useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}

/** Index text starts with the item's own name; drop that so the line adds something. */
function withoutLabel(snippet: string, label: string): string {
  let rest = snippet
  let matched = 0
  const target = label.trim().toLowerCase()
  while (rest.length && matched < target.length) {
    if (rest.startsWith('<')) {
      const end = rest.indexOf('>')
      if (end === -1) break
      rest = rest.slice(end + 1)
    } else if (rest[0]?.toLowerCase() === target[matched]) {
      rest = rest.slice(1)
      matched += 1
    } else {
      return snippet
    }
  }
  return matched === target.length ? rest.replace(/^(<\/?mark>|[\s:\-—.,])+/i, '') : snippet
}

function HitRow({ hit }: { hit: SearchHit }): React.ReactElement {
  const nameOf = useOwnerLabel()
  const snippet = hit.snippet ? withoutLabel(hit.snippet, hit.label) : ''
  return (
    <ObjectLink
      id={hit.id}
      className="flex items-start gap-3 px-4 py-3 outline-none transition-colors hover:bg-panel-sunken focus-visible:bg-accent-soft"
      row
    >
      <ObjectIcon typeKeys={hit.typeKeys} kind={hit.kind} className="mt-1 h-4 w-4 text-faint" />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-base font-medium text-ink">{nameOf(hit)}</span>
          <span className="text-sm text-muted">{hitLabel(hit)}</span>
        </span>
        {snippet ? (
          <span className="mt-0.5 line-clamp-2 text-sm text-muted">
            <Snippet text={snippet} />
          </span>
        ) : null}
      </span>
    </ObjectLink>
  )
}

function ObjectRow({ object }: { object: ObjectRef }): React.ReactElement {
  const nameOf = useOwnerLabel()
  return (
    <ObjectLink
      id={object.id}
      className="flex items-center gap-3 px-4 py-3 outline-none transition-colors hover:bg-panel-sunken focus-visible:bg-accent-soft"
      row
    >
      <ObjectIcon
        typeKeys={object.typeKeys ?? []}
        kind={object.kind}
        className="h-4 w-4 text-faint"
      />
      <span className="min-w-0 flex-1 truncate text-base text-ink">{nameOf(object)}</span>
    </ObjectLink>
  )
}

function typeQuery(typeKey: string) {
  return {
    version: 1,
    patterns: [{ kind: 'entity', bind: 'item', types: [typeKey], includeSubtypes: true }],
    select: [
      { kind: 'object', term: { kind: 'var', name: 'item' }, as: 'item' },
      { kind: 'label', term: { kind: 'var', name: 'item' }, as: 'name' },
      { kind: 'types', term: { kind: 'var', name: 'item' }, as: 'types' },
    ],
    orderBy: [{ by: 'name', direction: 'asc' }],
    limit: 200,
  }
}

function SaveView({
  typeKey,
  typeLabel,
  view,
}: {
  typeKey: string
  typeLabel: string
  view: View
}): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const [name, setName] = React.useState('')
  const create = useCreateView()
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <Layers className="h-3.5 w-3.5" />
        Save view
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title="Save this view"
          description={`All ${typeLabel.toLowerCase()}, shown as a ${view}.`}
        >
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault()
              if (!name.trim()) return
              create.mutate(
                {
                  name: name.trim(),
                  query: typeQuery(typeKey) as never,
                  presentation: { type: view === 'list' ? 'table' : view },
                },
                {
                  onSuccess: () => {
                    toast.success('View saved')
                    setOpen(false)
                    setName('')
                  },
                  onError: (error) => toast.error(error.message),
                },
              )
            }}
          >
            <div>
              <Label htmlFor="view-name">Name</Label>
              <Input
                id="view-name"
                autoFocus
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={`My ${typeLabel.toLowerCase()}`}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={!name.trim() || create.isPending}>
                Save
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}

function Landing({
  onType,
  ownerId,
}: {
  onType: (key: string) => void
  ownerId: string | undefined
}): React.ReactElement {
  const browse = useBrowse()
  const views = useViews()
  const trail = useTrail(6)
  const network = useGraphQuery(
    ownerId ? { from: [ownerId], depth: 2, limits: { nodes: 220, relations: 440 } } : null,
  )
  const types = (browse.data?.types ?? [])
    .filter((type) => type.kind === 'entity_type' && type.count > 0)
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
  const connected = (network.data?.nodes ?? [])
    .filter((node) => node.kind === 'entity' && node.id !== ownerId && node.degree > 0)
    .sort((a, b) => b.degree - a.degree)
    .slice(0, 8)
  const notes = trail.data?.entries ?? []

  return (
    <div className="space-y-10">
      {ownerId && network.data?.nodes.length ? (
        <section>
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="text-base font-semibold text-ink">Your network</h2>
            <Link
              to="/explore"
              search={{ view: 'graph' }}
              className="text-sm text-accent hover:underline"
            >
              Open the full graph
            </Link>
          </div>
          <GraphView roots={[ownerId]} ownerId={ownerId} onFocus={() => undefined} compact />
        </section>
      ) : null}

      <div className="grid gap-10 lg:grid-cols-2">
        {connected.length ? (
          <section>
            <h2 className="mb-3 text-base font-semibold text-ink">Most connected</h2>
            <ul className="surface divide-y divide-line overflow-hidden">
              {connected.map((node) => (
                <li key={node.id}>
                  <ObjectLink
                    id={node.id}
                    className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-panel-sunken"
                  >
                    <ObjectIcon typeKeys={node.typeKeys} />
                    <span className="min-w-0 flex-1 truncate text-base text-ink">{node.label}</span>
                    <span className="hidden text-sm text-muted sm:inline">
                      {node.typeLabels[0]}
                    </span>
                    <span className="w-28 shrink-0 whitespace-nowrap text-right text-sm text-faint">
                      {node.degree} {node.degree === 1 ? 'connection' : 'connections'}
                    </span>
                  </ObjectLink>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {notes.length ? (
          <section>
            <div className="mb-3">
              <h2 className="text-base font-semibold text-ink">Recent notes</h2>
            </div>
            <ul className="surface divide-y divide-line overflow-hidden">
              {notes.map((entry) => (
                <li key={entry.source.id}>
                  <ObjectLink
                    id={entry.source.id}
                    className="block px-4 py-2.5 transition-colors hover:bg-panel-sunken"
                  >
                    <span className="line-clamp-2 text-base text-ink">
                      {entry.source.title?.startsWith('Answer: ')
                        ? entry.source.excerpt
                        : (entry.source.title ?? entry.source.excerpt)}
                    </span>
                    <span className="text-xs text-muted">
                      {relativeTime(entry.source.createdAt)}
                    </span>
                  </ObjectLink>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>

      <section>
        <h2 className="mb-3 text-base font-semibold text-ink">Browse by type</h2>
        {browse.isLoading ? (
          <div className="flex flex-wrap gap-2">
            {[0, 1, 2, 3, 4].map((index) => (
              <Skeleton key={index} className="h-10 w-28 rounded-full" />
            ))}
          </div>
        ) : types.length ? (
          <div className="flex flex-wrap gap-2">
            {types.map((type) => (
              <button
                key={type.key}
                type="button"
                onClick={() => onType(type.key)}
                className="inline-flex items-center gap-2 rounded-full border border-line bg-panel py-2 pl-3 pr-4 text-sm text-ink transition-colors hover:border-line-strong"
              >
                <span className="text-accent">
                  <ObjectIcon typeKeys={[type.key]} />
                </span>
                {type.label}
                <span className="text-faint">{type.count}</span>
              </button>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted">
            Nothing here yet. Write a note on the home page and the things in it will show up here.
          </p>
        )}
      </section>

      <section className="flex flex-wrap gap-2">
        <Link
          to="/explore"
          search={{ view: 'timeline' }}
          className="inline-flex items-center gap-2 rounded-full border border-line bg-panel px-4 py-2 text-sm text-ink-soft transition-colors hover:border-line-strong hover:text-ink"
        >
          <CalendarDays className="h-4 w-4 text-faint" />
          See it on a timeline
        </Link>
        {views.data?.slice(0, 6).map((view) => (
          <Link
            key={view.id}
            to="/views/$id"
            params={{ id: view.id }}
            className="inline-flex items-center gap-2 rounded-full border border-line bg-panel px-4 py-2 text-sm text-ink-soft transition-colors hover:border-line-strong hover:text-ink"
          >
            <Layers className="h-4 w-4 text-faint" />
            {view.name}
          </Link>
        ))}
        <Link to="/views" className="px-2 py-2 text-sm text-accent hover:underline">
          Manage views
        </Link>
      </section>
    </div>
  )
}

export function ExplorePage(): React.ReactElement {
  const search = useSearch({ from: '/explore' })
  const navigate = useNavigate({ from: '/explore' })
  const [text, setText] = React.useState(search.q ?? '')
  const debounced = useDebounced(text, 250)
  const view: View = search.view ?? 'list'
  const [scope, setScope] = React.useState<Scope>('all')
  const settings = useSettings()
  const browse = useBrowse()

  const setParams = React.useCallback(
    (patch: {
      q?: string | undefined
      type?: string | undefined
      view?: View | undefined
      focus?: string | undefined
    }) =>
      void navigate({
        search: (previous) => ({ ...previous, ...patch }),
        replace: true,
      }),
    [navigate],
  )

  React.useEffect(() => {
    if (debounced.trim() !== (search.q ?? '')) setParams({ q: debounced.trim() || undefined })
  }, [debounced, search.q, setParams])

  React.useEffect(() => {
    setText(search.q ?? '')
  }, [search.q])

  const q = search.q?.trim() ?? ''
  const typeKey = search.type
  const typeLabel = browse.data?.types.find((type) => type.key === typeKey)?.label ?? typeKey ?? ''
  const types = (browse.data?.types ?? []).filter(
    (type) => type.kind === 'entity_type' && type.count > 0,
  )

  const hits = useProgressiveSearch({
    query: q,
    limit: 50,
    ...(typeKey ? { types: [typeKey] } : {}),
    ...(scope !== 'all' ? { kinds: [scope] } : {}),
  })
  const byType = useQuery({
    queryKey: ['explore-type', typeKey],
    queryFn: () => api.query(typeQuery(typeKey ?? '')),
    enabled: !q && !!typeKey,
  })

  const typeRows = (byType.data?.data ?? []).map((row) => row.item as ObjectRef)
  const entityIds = q
    ? (hits.data?.hits ?? []).filter((hit) => hit.kind === 'entity').map((hit) => hit.id)
    : typeRows.map((row) => row.id)
  const hasScope = !!q || !!typeKey || !!search.focus || view !== 'list'
  const searchRef = React.useRef<HTMLInputElement>(null)

  React.useEffect(() => {
    if (hasScope) return
    // Focus on arrival, but never steal focus from an open dialog or a control
    // the owner has already reached.
    const active = document.activeElement
    if (!active || active === document.body) searchRef.current?.focus()
  }, [hasScope])
  const graphRoots = search.focus
    ? [search.focus]
    : entityIds.length
      ? entityIds.slice(0, 12)
      : settings.data?.ownerEntityId && !q && !typeKey
        ? [settings.data.ownerEntityId]
        : []
  const loading = q ? hits.isLoading : typeKey ? byType.isLoading : false

  const moveRow = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-row]')]
    if (!rows.length) return
    const current = rows.indexOf(document.activeElement as HTMLElement)
    const inSearch = (event.target as HTMLElement).tagName === 'INPUT'
    if (current === -1 && !(inSearch && event.key === 'ArrowDown')) return
    event.preventDefault()
    const next = current === -1 ? 0 : current + (event.key === 'ArrowDown' ? 1 : -1)
    if (next < 0) (event.currentTarget.querySelector('input') as HTMLElement | null)?.focus()
    else rows[Math.min(next, rows.length - 1)]?.focus()
  }

  const viewSwitch = (
    <Segmented
      value={view}
      onChange={(next) => setParams({ view: next === 'list' ? undefined : next })}
      options={[
        { value: 'list', label: 'List' },
        { value: 'graph', label: 'Graph' },
        { value: 'timeline', label: 'Timeline' },
      ]}
    />
  )

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: arrow keys move between result rows
    <div onKeyDown={moveRow}>
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-faint" />
          <input
            ref={searchRef}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Search everything…"
            aria-label="Search"
            className="h-12 w-full rounded-xl border border-line bg-panel pl-12 pr-10 text-base sm:text-lg text-ink outline-none transition-colors placeholder:text-faint focus:border-accent"
          />
          {text ? (
            <button
              type="button"
              onClick={() => setText('')}
              aria-label="Clear search"
              className="absolute right-3 top-1/2 -translate-y-1/2 rounded p-1 text-faint hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>
        <NewItem
          types={(browse.data?.types ?? []).filter((type) => type.kind === 'entity_type')}
          defaultType={typeKey}
        />
      </div>

      {hasScope && types.length ? (
        <div className="-mx-4 mt-3 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
          <button
            type="button"
            onClick={() => setParams({ type: undefined })}
            className={cn(
              'shrink-0 rounded-full border px-3 py-1 text-sm transition-colors',
              !typeKey
                ? 'border-ink bg-ink text-canvas'
                : 'border-line bg-panel text-ink-soft hover:border-line-strong',
            )}
          >
            Everything
          </button>
          {types.map((type) => (
            <button
              key={type.key}
              type="button"
              onClick={() => setParams({ type: type.key === typeKey ? undefined : type.key })}
              className={cn(
                'shrink-0 rounded-full border px-3 py-1 text-sm transition-colors',
                typeKey === type.key
                  ? 'border-ink bg-ink text-canvas'
                  : 'border-line bg-panel text-ink-soft hover:border-line-strong',
              )}
            >
              {type.label}
              <span className={cn('ml-1.5', typeKey === type.key ? 'opacity-70' : 'text-muted')}>
                {type.count}
              </span>
            </button>
          ))}
        </div>
      ) : null}

      {hasScope ? (
        <>
          {view !== 'graph' || (typeKey && !q) ? (
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
              {view === 'graph' ? null : viewSwitch}
              <div className="flex items-center gap-2">
                {q && view === 'list' ? (
                  <Segmented
                    value={scope}
                    onChange={setScope}
                    options={[
                      { value: 'all', label: 'All' },
                      { value: 'entity', label: 'Things' },
                      { value: 'source', label: 'Notes' },
                    ]}
                  />
                ) : null}
                {typeKey && !q ? (
                  <SaveView typeKey={typeKey} typeLabel={typeLabel} view={view} />
                ) : null}
              </div>
            </div>
          ) : null}
          <div className="mt-4">
            {view === 'graph' ? (
              <GraphView
                leading={viewSwitch}
                roots={graphRoots}
                {...(settings.data?.ownerEntityId ? { ownerId: settings.data.ownerEntityId } : {})}
                onFocus={(id) => setParams({ focus: id })}
              />
            ) : view === 'timeline' ? (
              <TimelineView objectIds={q ? entityIds : null} typeKey={!q ? typeKey : undefined} />
            ) : loading ? (
              <div className="space-y-2">
                {[0, 1, 2, 3].map((index) => (
                  <Skeleton key={index} className="h-14" />
                ))}
              </div>
            ) : q ? (
              hits.isError ? (
                <p className="py-8 text-sm text-danger">{hits.error?.message}</p>
              ) : hits.data?.hits.length ? (
                <>
                  <p className="mb-2 text-sm text-muted">
                    {hits.data.hits.length} {hits.data.hits.length === 1 ? 'result' : 'results'}
                    {hits.upgrading ? ' · adding related matches…' : ''}
                  </p>
                  <div className="surface divide-y divide-line overflow-hidden">
                    {hits.data.hits.map((hit) => (
                      <HitRow key={`${hit.kind}-${hit.id}`} hit={hit} />
                    ))}
                  </div>
                  {hits.data.metadata.truncated ? (
                    <p className="mt-3 text-sm text-muted">Showing the best matches.</p>
                  ) : null}
                </>
              ) : (
                <EmptyState
                  title={`No matches for “${q}”`}
                  description="Try fewer or different words, or ask a question on the home page."
                  action={
                    <Link
                      to="/"
                      search={{ ask: q }}
                      className="text-sm font-medium text-accent hover:underline"
                    >
                      Ask “{q}”
                    </Link>
                  }
                />
              )
            ) : typeRows.length ? (
              <>
                <p className="mb-2 text-sm text-muted">
                  {typeRows.length} {typeRows.length === 1 ? 'item' : 'items'}
                </p>
                <div className="surface divide-y divide-line overflow-hidden">
                  {typeRows.map((object) => (
                    <ObjectRow key={object.id} object={object} />
                  ))}
                </div>
              </>
            ) : (
              <EmptyState title={`No ${typeLabel.toLowerCase()} yet`} />
            )}
          </div>
        </>
      ) : (
        <div className="mt-8">
          <Landing
            onType={(key) => setParams({ type: key })}
            ownerId={settings.data?.ownerEntityId}
          />
        </div>
      )}
    </div>
  )
}
