import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Compass,
  FileText,
  GitBranch,
  Search as SearchIcon,
  Sparkles,
  X,
} from 'lucide-react'
import * as React from 'react'
import {
  EvidenceList,
  ObjectIcon,
  PropertyList,
  RelationCard,
  TypeBadge,
} from '../components/knowledge'
import { Badge, EmptyState, Skeleton, Spinner } from '../components/ui'
import { api } from '../lib/api'
import { useBrowse, useObject, useTrail } from '../lib/hooks'
import { cn, kindLabel, relativeTime } from '../lib/utils'

const FILTERS = [
  { key: 'all', label: 'Everything', types: undefined, kinds: undefined },
  { key: 'people', label: 'People', types: ['core.person'], kinds: ['entity'] as const },
  {
    key: 'organizations',
    label: 'Organizations',
    types: ['core.organization'],
    kinds: ['entity'] as const,
  },
  { key: 'projects', label: 'Projects', types: ['core.project'], kinds: ['entity'] as const },
  { key: 'ideas', label: 'Ideas', types: ['core.idea'], kinds: ['entity'] as const },
  {
    key: 'concepts',
    label: 'Concepts',
    types: ['core.concept', 'core.skill'],
    kinds: ['entity'] as const,
  },
  { key: 'sources', label: 'Captures', types: undefined, kinds: ['source'] as const },
  { key: 'definitions', label: 'Vocabulary', types: undefined, kinds: ['definition'] as const },
] as const

const MODES = [
  { key: 'hybrid', label: 'Words + meaning' },
  { key: 'lexical', label: 'Words' },
  { key: 'semantic', label: 'Meaning' },
] as const

function HighlightedSnippet({ text }: { text: string }): React.ReactElement {
  const parts = text.split(/(<mark>.*?<\/mark>)/gi)
  return (
    <span>
      {parts.map((part, index) => {
        if (/^<mark>/i.test(part)) {
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: parts come from one split pass and never reorder
            <mark key={index} className="bg-brass-soft px-0.5 text-ink">
              {part.replace(/<\/?mark>/gi, '')}
            </mark>
          )
        }
        // biome-ignore lint/suspicious/noArrayIndexKey: parts come from one split pass and never reorder
        return <React.Fragment key={index}>{part.replace(/<[^>]+>/g, '')}</React.Fragment>
      })}
    </span>
  )
}

function Inspector({ id, onClose }: { id: string; onClose: () => void }): React.ReactElement {
  const detail = useObject(id)
  const navigate = useNavigate()
  if (detail.isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-24" />
        <Skeleton className="h-40" />
      </div>
    )
  }
  if (detail.isError || !detail.data) {
    return (
      <div>
        <p className="text-[12.5px] text-danger">This object could not be read.</p>
        <button
          type="button"
          onClick={onClose}
          className="mt-2 text-[11.5px] text-brass hover:underline"
        >
          Close
        </button>
      </div>
    )
  }
  const data = detail.data
  const object = data.object
  const uniqueProperties = data.properties.filter(
    (claim, index, all) =>
      all.findIndex(
        (candidate) =>
          candidate.propertyKey === claim.propertyKey &&
          candidate.display === claim.display &&
          candidate.status === claim.status &&
          candidate.modality === claim.modality,
      ) === index,
  )
  return (
    <div>
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {object.typeKeys.slice(0, 2).map((key, index) => (
            <TypeBadge
              key={key}
              typeKey={key}
              {...(object.typeLabels[index] ? { label: object.typeLabels[index] } : {})}
            />
          ))}
          {!object.typeKeys.length ? <Badge tone="outline">{kindLabel(object.kind)}</Badge> : null}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-faint hover:bg-panel-sunken hover:text-ink"
          aria-label="Close inspector"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <h2 className="display mt-2 break-words text-[25px] leading-tight text-ink">
        {object.label}
      </h2>
      {data.entity?.description ? (
        <p className="mt-1.5 line-clamp-3 text-[12.5px] leading-relaxed text-muted">
          {data.entity.description}
        </p>
      ) : null}
      <p className="mt-1 text-[10.5px] text-faint">
        {data.assertions.length} claims · {data.relations.length} connections ·{' '}
        {relativeTime(object.createdAt)}
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Link
          to="/objects/$id"
          params={{ id: object.id }}
          className="inline-flex h-8 items-center gap-1.5 rounded-md bg-ink px-3 text-[12px] font-medium text-canvas transition-colors hover:bg-ink-soft"
        >
          Open full record <ArrowUpRight className="h-3 w-3" />
        </Link>
        {object.kind === 'entity' || object.kind === 'relation' ? (
          <Link
            to="/graph"
            search={{ focus: object.id }}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line px-3 text-[12px] text-ink-soft hover:border-line-strong"
          >
            <GitBranch className="h-3 w-3" /> Neighborhood
          </Link>
        ) : null}
        <button
          type="button"
          onClick={() =>
            void navigate({
              to: '/',
              search: { ask: `What do I know about ${object.label}?` },
            })
          }
          className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[12px] text-muted hover:bg-panel-sunken hover:text-ink"
        >
          <Sparkles className="h-3 w-3" /> Ask
        </button>
      </div>

      {uniqueProperties.length ? (
        <section className="mt-5 border-t border-line pt-3">
          <h3 className="eyebrow mb-2">Claims</h3>
          <PropertyList claims={uniqueProperties.slice(0, 5)} />
          {uniqueProperties.length > 5 ? (
            <Link
              to="/objects/$id"
              params={{ id: object.id }}
              className="mt-2 inline-block text-[11px] text-brass hover:underline"
            >
              {uniqueProperties.length - 5} more
            </Link>
          ) : null}
        </section>
      ) : null}

      {data.relations.length ? (
        <section className="mt-5 border-t border-line pt-3">
          <h3 className="eyebrow mb-2">Connections</h3>
          <div className="space-y-1.5">
            {data.relations.slice(0, 5).map((relation) => (
              <RelationCard
                key={`${relation.relationId}-${relation.typeKey}`}
                relation={relation}
                hideSubject
              />
            ))}
          </div>
        </section>
      ) : null}

      {data.evidence.length ? (
        <section className="mt-5 border-t border-line pt-3">
          <h3 className="eyebrow mb-2">Evidence</h3>
          <EvidenceList evidence={data.evidence.slice(0, 2)} compact />
        </section>
      ) : null}
    </div>
  )
}

function EmptyExplore(): React.ReactElement {
  const browse = useBrowse()
  const trail = useTrail(5)
  const types = (browse.data?.types ?? [])
    .filter((type) => type.kind === 'entity_type' && type.count > 0)
    .slice(0, 10)
  return (
    <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div>
        <div className="flex items-center gap-2 text-[11px] uppercase tracking-[0.14em] text-faint">
          <Compass className="h-3.5 w-3.5" />
          The whole record, one surface
        </div>
        <p className="display mt-3 max-w-xl text-[28px] leading-[1.18] text-ink sm:text-[32px]">
          Search a name, a phrase, a half-remembered idea.
        </p>
        <p className="mt-2 max-w-xl text-[13px] leading-relaxed text-muted">
          Results are discovery, not proof. Open a record to inspect its claims, evidence, history
          and connections without losing this search.
        </p>
        <div className="mt-8 border-t border-line pt-4">
          <div className="eyebrow mb-3">Start with a kind of thing</div>
          <div className="flex flex-wrap gap-1.5">
            {types.map((type) => (
              <Link
                key={type.id}
                to="/browse/$type"
                params={{ type: type.key }}
                className="inline-flex items-center gap-2 rounded-full border border-line bg-panel px-3 py-1.5 text-[11.5px] text-ink-soft transition-colors hover:border-line-strong hover:text-ink"
              >
                <ObjectIcon typeKeys={[type.key]} className="h-3 w-3 text-faint" />
                {type.label}
                <span className="font-mono text-[10px] text-faint">{type.count}</span>
              </Link>
            ))}
            <Link
              to="/browse"
              className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[11.5px] text-muted hover:text-ink"
            >
              All types <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
        </div>
      </div>
      <aside className="border-t border-line pt-5 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
        <h2 className="eyebrow">Recently recorded</h2>
        {trail.isLoading ? (
          <div className="mt-3 space-y-3">
            {[0, 1, 2].map((index) => (
              <Skeleton key={index} className="h-12" />
            ))}
          </div>
        ) : trail.data?.entries.length ? (
          <ol className="mt-3 divide-y divide-line">
            {trail.data.entries.slice(0, 6).map((entry) => (
              <li key={entry.source.id} className="py-2.5 first:pt-0">
                <Link to="/objects/$id" params={{ id: entry.source.id }} className="group block">
                  <span className="line-clamp-2 text-[12px] leading-snug text-ink-soft group-hover:text-ink">
                    {entry.source.excerpt || entry.source.title}
                  </span>
                  <span className="mt-0.5 block text-[10px] text-faint">
                    {relativeTime(entry.source.createdAt)}
                  </span>
                </Link>
              </li>
            ))}
          </ol>
        ) : (
          <p className="mt-3 text-[12px] text-muted">No captures yet.</p>
        )}
      </aside>
    </div>
  )
}

function ExploreResults({
  search,
  onInspect,
  inspect,
}: {
  search: {
    q?: string | undefined
    mode?: 'hybrid' | 'semantic' | 'lexical' | undefined
    filter?: string | undefined
  }
  onInspect: (id: string | null) => void
  inspect: string | null
}): React.ReactElement {
  const navigate = useNavigate()
  const [query, setQuery] = React.useState(search.q ?? '')
  const mode = search.mode ?? 'hybrid'
  const filter = (search.filter as (typeof FILTERS)[number]['key']) ?? 'all'
  const activeFilter = FILTERS.find((item) => item.key === filter) ?? FILTERS[0]
  const result = useQuery({
    queryKey: ['search', search.q, search.mode, filter],
    queryFn: () =>
      api.search({
        query: search.q ?? '',
        mode: search.mode ?? 'hybrid',
        limit: 40,
        ...(activeFilter.types ? { types: [...activeFilter.types] } : {}),
        ...(activeFilter.kinds ? { kinds: [...activeFilter.kinds] } : {}),
      }),
    enabled: (search.q ?? '').trim().length > 1,
  })

  React.useEffect(() => setQuery(search.q ?? ''), [search.q])

  const go = (next: Partial<{ q: string; mode: typeof mode; filter: string; inspect: string }>) => {
    void navigate({
      to: '/explore',
      search: {
        ...(next.q !== undefined ? { q: next.q } : search.q ? { q: search.q } : {}),
        mode: next.mode ?? mode,
        filter: next.filter ?? filter,
        ...(next.inspect ? { inspect: next.inspect } : {}),
      },
      replace: true,
    })
  }

  const submit = (event?: React.FormEvent) => {
    event?.preventDefault()
    const trimmed = query.trim()
    if (trimmed.length < 2) return
    go({ q: trimmed })
  }

  return (
    <div>
      <form onSubmit={submit} className="border-b border-line pb-3">
        <div className="flex items-center gap-3">
          <SearchIcon className="h-5 w-5 shrink-0 text-faint" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            // biome-ignore lint/a11y/noAutofocus: the search page has one primary input
            autoFocus
            placeholder="Search names, phrases, concepts, captures…"
            className="display h-11 w-full bg-transparent text-[24px] leading-none text-ink outline-none placeholder:text-faint sm:text-[27px]"
            aria-label="Search query"
          />
          <button
            type="submit"
            disabled={query.trim().length < 2}
            className="hidden h-8 items-center rounded-md bg-ink px-3 text-[12px] font-medium text-canvas disabled:opacity-30 sm:inline-flex"
          >
            Search
          </button>
        </div>
      </form>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex flex-wrap gap-1">
          {FILTERS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => {
                onInspect(null)
                go({ filter: item.key })
              }}
              className={cn(
                'rounded-full px-2.5 py-1 text-[11px] transition-colors',
                filter === item.key
                  ? 'bg-accent-soft text-accent'
                  : 'text-muted hover:bg-panel-sunken hover:text-ink',
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-1 text-[10.5px] text-faint">
          {MODES.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => go({ mode: item.key })}
              className={cn(
                'rounded px-1.5 py-0.5',
                mode === item.key ? 'text-ink' : 'hover:text-muted',
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {!search.q || search.q.trim().length < 2 ? (
        <EmptyExplore />
      ) : result.isLoading ? (
        <div className="flex items-center gap-2 py-12 text-[13px] text-muted">
          <Spinner /> Searching…
        </div>
      ) : result.isError ? (
        <div className="py-8 text-[13px] text-danger">{result.error.message}</div>
      ) : result.data?.hits.length === 0 ? (
        <div className="py-12">
          <EmptyState
            icon={<SearchIcon className="h-6 w-6" />}
            title="No matches"
            description="Try a different word, a broader filter, or word-only search. Absence of a result is not proof of absence."
          />
        </div>
      ) : (
        <div className="mt-5 grid gap-10 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-faint">
              <span>
                {result.data?.hits.length} results · {result.data?.metadata.executionMs} ms
                {result.data?.metadata.semanticUsed ? ' · meaning included' : ' · words only'}
              </span>
              <div className="flex items-center gap-3">
                {result.data?.hits[0]?.kind === 'entity' ? (
                  <Link
                    to="/graph"
                    search={{ focus: inspect ?? result.data.hits[0]?.id }}
                    className="inline-flex items-center gap-1 hover:text-ink"
                  >
                    <GitBranch className="h-3 w-3" /> Neighborhood
                  </Link>
                ) : null}
                <Link to="/timeline" className="hover:text-ink">
                  Time
                </Link>
              </div>
            </div>
            {result.data?.warnings.map((warning) => (
              <div
                key={warning.code}
                className="mb-2 border-l border-warning/50 pl-2.5 text-[11px] text-warning"
              >
                {warning.message}
              </div>
            ))}
            <ol className="divide-y divide-line border-t border-line">
              {result.data?.hits.map((hit) => {
                const selected = inspect === hit.id
                return (
                  <li key={`${hit.kind}-${hit.id}`}>
                    <button
                      type="button"
                      onClick={() => onInspect(selected ? null : hit.id)}
                      className={cn(
                        'group flex w-full gap-3 py-3 text-left transition-colors',
                        selected ? 'bg-accent-soft/40' : 'hover:bg-panel-sunken/40',
                      )}
                    >
                      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded border border-line bg-panel text-muted">
                        {hit.kind === 'source' ? (
                          <FileText className="h-3.5 w-3.5" />
                        ) : hit.kind === 'definition' ? (
                          <BookOpen className="h-3.5 w-3.5" />
                        ) : (
                          <ObjectIcon typeKeys={hit.typeKeys} className="h-3.5 w-3.5" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[13.5px] font-medium text-ink">{hit.label}</span>
                          {hit.typeKeys.slice(0, 2).map((key) => (
                            <span
                              key={key}
                              className="text-[10px] uppercase tracking-wide text-faint"
                            >
                              {key.split('.').pop()}
                            </span>
                          ))}
                          {hit.kind !== 'entity' ? (
                            <span className="text-[10px] uppercase tracking-wide text-faint">
                              {kindLabel(hit.kind)}
                            </span>
                          ) : null}
                          {hit.semantic ? <Sparkles className="h-3 w-3 text-brass" /> : null}
                        </span>
                        <span className="mt-1 block line-clamp-2 text-[11.5px] leading-relaxed text-muted">
                          <HighlightedSnippet text={hit.snippet || hit.subtitle} />
                        </span>
                      </span>
                      <ArrowRight
                        className={cn(
                          'mt-1 h-3.5 w-3.5 shrink-0 transition-opacity',
                          selected
                            ? 'text-brass opacity-100'
                            : 'text-faint opacity-0 group-hover:opacity-100',
                        )}
                      />
                    </button>
                  </li>
                )
              })}
            </ol>
            {result.data?.metadata.truncated ? (
              <p className="mt-3 text-[11px] text-muted">
                The candidate set was capped. Narrow the query or use a type filter.
              </p>
            ) : null}
          </div>
          <aside className="hidden border-l border-line pl-6 lg:block">
            {inspect ? (
              <Inspector id={inspect} onClose={() => onInspect(null)} />
            ) : (
              <div>
                <h2 className="eyebrow">A place to look</h2>
                <p className="mt-3 text-[12.5px] leading-relaxed text-muted">
                  Select a result to read its claims, evidence and connections here. The search and
                  its place in the record stay put.
                </p>
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  )
}

export function ExplorePage(): React.ReactElement {
  const search = useSearch({ from: '/explore' })
  const navigate = useNavigate()
  const inspect = search.inspect ?? null
  const setInspect = (id: string | null) => {
    if (id && window.matchMedia('(max-width: 1023px)').matches) {
      void navigate({ to: '/objects/$id', params: { id } })
      return
    }
    void navigate({
      to: '/explore',
      search: {
        ...(search.q ? { q: search.q } : {}),
        ...(search.mode ? { mode: search.mode } : {}),
        ...(search.filter ? { filter: search.filter } : {}),
        ...(id ? { inspect: id } : {}),
      },
      replace: true,
    })
  }
  return (
    <div className="mx-auto max-w-[1240px]">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="eyebrow">Explore</div>
          <h1 className="display mt-1 text-[26px] leading-tight text-ink sm:text-[30px]">
            Move through the record
          </h1>
        </div>
        <p className="max-w-sm text-[11.5px] leading-relaxed text-muted">
          One search over identities, captures, claims and vocabulary. Choose a result to inspect it
          without leaving the page.
        </p>
      </header>
      <ExploreResults search={search} onInspect={setInspect} inspect={inspect} />
    </div>
  )
}
