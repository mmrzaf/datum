import type { TimelineItem } from '@datum/contracts'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { Compass } from 'lucide-react'
import * as React from 'react'
import { ObjectChip, StatusBadge } from '../components/knowledge'
import { Badge, EmptyState, Input, PageHeader, Segmented, Spinner } from '../components/ui'
import { useBrowse, useTimelineQuery } from '../lib/hooks'
import { cn, formatDate, formatDateTime } from '../lib/utils'

type Mode = 'occurrence' | 'validity' | 'recorded' | 'target'

const MODE_DESCRIPTIONS: Record<Mode, string> = {
  occurrence: 'When events and event-like relations happened.',
  validity: 'When claims and states apply in the represented world.',
  recorded: 'When information entered Datum, in commit order.',
  target: 'When intended actions, commitments and obligations are due.',
}

export function TimelinePage(): React.ReactElement {
  const search = useSearch({ from: '/timeline' })
  const navigate = useNavigate({ from: '/timeline' })
  const [mode, setMode] = React.useState<Mode>(search.mode ?? 'occurrence')
  const [from, setFrom] = React.useState(search.from ?? '')
  const [to, setTo] = React.useState(search.to ?? '')
  const [typeKey, setTypeKey] = React.useState(search.type ?? 'all')
  const browse = useBrowse()
  const types = (browse.data?.types ?? []).filter((type) => type.kind === 'entity_type')
  const timeline = useTimelineQuery({
    mode,
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(typeKey !== 'all' ? { typeKeys: [typeKey] } : {}),
    // A target date is an intention, not an actual claim. Without this the
    // target view hides exactly the promises and plans it exists to show.
    ...(mode === 'target' ? { scope: { modality: ['actual', 'intended'] } } : {}),
    limit: 300,
  })

  React.useEffect(() => {
    setMode(search.mode ?? 'occurrence')
    setFrom(search.from ?? '')
    setTo(search.to ?? '')
    setTypeKey(search.type ?? 'all')
  }, [search.mode, search.from, search.to, search.type])

  const navigateFilters = (next: { mode?: Mode; from?: string; to?: string; type?: string }) => {
    const value = {
      mode: next.mode ?? mode,
      ...((next.from ?? from) ? { from: next.from ?? from } : {}),
      ...((next.to ?? to) ? { to: next.to ?? to } : {}),
      ...((next.type ?? typeKey) !== 'all' ? { type: next.type ?? typeKey } : {}),
    }
    void navigate({ search: value, replace: true })
  }

  const changeMode = (next: Mode) => {
    setMode(next)
    navigateFilters({ mode: next })
  }

  const dateLabel = (item: TimelineItem): string => {
    if (item.precision === 'instant') return formatDateTime(item.date)
    if (item.precision === 'year') return item.date.slice(0, 4)
    if (item.precision === 'month') {
      return new Intl.DateTimeFormat('en', {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      }).format(new Date(`${item.date.slice(0, 7)}-01T00:00:00Z`))
    }
    return formatDate(item.date)
  }

  const groups = React.useMemo(() => {
    const map = new Map<string, TimelineItem[]>()
    for (const item of timeline.data?.items ?? []) {
      const date = item.date.length === 10 ? item.date : item.date.slice(0, 10)
      const key = date.slice(0, 7)
      const list = map.get(key) ?? []
      list.push(item)
      map.set(key, list)
    }
    return [...map.entries()].sort(([a], [b]) => b.localeCompare(a))
  }, [timeline.data])

  return (
    <div>
      <PageHeader
        eyebrow="Time"
        title="Time is not one thing"
        description="Occurrence, validity, recording and target time are distinct. Choose the lens; joins and pagination stay inside the same scope."
        back={
          <Link to="/explore" className="text-[11.5px] text-muted hover:text-ink">
            ← Explore
          </Link>
        }
      />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Segmented
          value={mode}
          onChange={changeMode}
          options={[
            { value: 'occurrence', label: 'Occurrence' },
            { value: 'validity', label: 'Validity' },
            { value: 'recorded', label: 'Recorded' },
            { value: 'target', label: 'Target' },
          ]}
        />
        <div className="flex items-center gap-1.5">
          <Input
            type="date"
            value={from}
            onChange={(event) => {
              setFrom(event.target.value)
              navigateFilters({ from: event.target.value })
            }}
            className="h-8 w-36 text-[12px]"
            aria-label="From date"
          />
          <span className="text-[11px] text-faint">to</span>
          <Input
            type="date"
            value={to}
            onChange={(event) => {
              setTo(event.target.value)
              navigateFilters({ to: event.target.value })
            }}
            className="h-8 w-36 text-[12px]"
            aria-label="To date"
          />
        </div>
        <select
          value={typeKey}
          onChange={(event) => {
            setTypeKey(event.target.value)
            navigateFilters({ type: event.target.value })
          }}
          className="h-8 rounded-md border border-line bg-panel-raised px-2 text-[12px] text-ink"
          aria-label="Filter by type"
        >
          <option value="all">All types</option>
          {types.map((type) => (
            <option key={type.key} value={type.key}>
              {type.label}
            </option>
          ))}
        </select>
        <span className="text-[11px] text-faint">{MODE_DESCRIPTIONS[mode]}</span>
      </div>

      {timeline.isLoading ? (
        <div className="flex items-center gap-2 py-12 text-[13px] text-muted">
          <Spinner /> Building timeline…
        </div>
      ) : timeline.isError ? (
        <div className="rounded-lg border border-danger/25 bg-danger-soft px-4 py-3 text-[13px] text-danger">
          {timeline.error.message}
        </div>
      ) : !timeline.data?.items.length ? (
        <div className="surface">
          <EmptyState
            icon={<Compass className="h-6 w-6" />}
            title="Nothing in this time range"
            description="The timeline is a projection over visible assertions and recorded history. Try another mode or a wider range."
          />
        </div>
      ) : (
        <div className="space-y-8">
          {groups.map(([month, items]) => (
            <section key={month}>
              <div className="sticky top-14 z-10 -mx-2 mb-3 flex items-center gap-3 bg-canvas/90 px-2 py-1.5 backdrop-blur">
                <div className="display text-[20px] text-ink">
                  {new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric' }).format(
                    new Date(`${month}-01T00:00:00Z`),
                  )}
                </div>
                <div className="h-px flex-1 bg-line" />
                <span className="text-[10.5px] text-faint">{items.length} items</span>
              </div>
              <div className="relative ml-3 border-l border-line pl-5">
                {items.map((item) => (
                  <div key={item.id} className="relative pb-4 last:pb-0">
                    <span
                      className={cn(
                        'absolute -left-[25px] top-2 h-2.5 w-2.5 rounded-full border-2 border-canvas',
                        item.mode === 'recorded'
                          ? 'bg-faint'
                          : item.approximate
                            ? 'bg-warning'
                            : 'bg-brass',
                      )}
                    />
                    <div className="surface flex flex-wrap items-start justify-between gap-3 px-3.5 py-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <ObjectChip object={item.object} />
                          {item.status ? <StatusBadge status={item.status} /> : null}
                          {item.approximate ? <Badge tone="warning">approximate</Badge> : null}
                        </div>
                        <p className="mt-1.5 text-[12.5px] text-ink-soft">{item.title}</p>
                        {item.detail ? (
                          <p className="mt-0.5 text-[11.5px] text-muted">{item.detail}</p>
                        ) : null}
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="text-[11px] text-muted">{dateLabel(item)}</div>
                        {item.endDate ? (
                          <div className="text-[10px] text-faint">→ {formatDate(item.endDate)}</div>
                        ) : null}
                        <div className="mt-1 text-[9.5px] uppercase tracking-wide text-faint">
                          {item.mode}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
          {timeline.data.truncated ? (
            <p className="text-[11px] text-muted">
              The timeline reached its limit; narrow the range or type filter to see all items.
            </p>
          ) : null}
        </div>
      )}
    </div>
  )
}
