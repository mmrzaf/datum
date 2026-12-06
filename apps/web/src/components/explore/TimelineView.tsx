import type { TimelineItem, TimelineRequest } from '@datum/contracts'
import * as React from 'react'
import { useTimelineQuery } from '../../lib/hooks'
import { cn, formatDate, formatDateTime } from '../../lib/utils'
import { ObjectChip } from '../knowledge'
import { Badge, EmptyState, Segmented, Spinner } from '../ui'

type Mode = 'occurrence' | 'validity' | 'recorded' | 'target'

function dateLabel(item: TimelineItem): string {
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

export function TimelineView({
  objectIds,
  typeKey,
}: {
  objectIds: string[] | null
  typeKey: string | undefined
}): React.ReactElement {
  const [chosen, setChosen] = React.useState<Mode | null>(null)
  const request = (mode: Mode): TimelineRequest => ({
    mode,
    ...(objectIds?.length ? { objectIds: objectIds.slice(0, 500) } : {}),
    ...(typeKey ? { typeKeys: [typeKey] } : {}),
    ...(mode === 'target'
      ? { scope: { modality: ['actual', 'intended'] as Array<'actual' | 'intended'> } }
      : {}),
    limit: 300,
  })
  const preferred = useTimelineQuery(request(chosen ?? 'occurrence'))
  // Things rarely carry a date of their own, so until the person picks a
  // lens, an empty "happened" view falls back to when they were saved.
  const fallsBack = chosen === null && preferred.isSuccess && !preferred.data.items.length
  const fallback = useTimelineQuery(request('recorded'), fallsBack)
  const mode: Mode = fallsBack ? 'recorded' : (chosen ?? 'occurrence')
  const timeline = fallsBack ? fallback : preferred

  const groups = React.useMemo(() => {
    const map = new Map<string, TimelineItem[]>()
    for (const item of timeline.data?.items ?? []) {
      const key = item.date.slice(0, 7)
      map.set(key, [...(map.get(key) ?? []), item])
    }
    return [...map.entries()].sort(([a], [b]) => b.localeCompare(a))
  }, [timeline.data])

  return (
    <div>
      <div className="mb-4">
        <Segmented
          value={mode}
          onChange={setChosen}
          options={[
            { value: 'occurrence', label: 'Events' },
            { value: 'validity', label: 'True during' },
            { value: 'target', label: 'Due' },
            { value: 'recorded', label: 'Saved' },
          ]}
        />
      </div>
      {fallsBack && timeline.data?.items.length ? (
        <p className="mb-4 text-sm text-muted">
          Nothing here has a date of its own, so this shows when each item was saved.
        </p>
      ) : null}
      {timeline.isLoading ? (
        <div className="flex items-center gap-2 py-12 text-sm text-muted">
          <Spinner /> Loading…
        </div>
      ) : timeline.isError ? (
        <p className="py-8 text-sm text-danger">{timeline.error.message}</p>
      ) : !timeline.data?.items.length ? (
        <EmptyState
          title="Nothing with a date here"
          description="Try another way of looking at time, or widen your search."
        />
      ) : (
        <div className="space-y-8">
          {groups.map(([month, items]) => (
            <section key={month}>
              <div className="sticky top-14 z-10 -mx-2 mb-3 flex items-center gap-3 bg-canvas/90 px-2 py-2 backdrop-blur">
                <h3 className="text-base font-semibold text-ink">
                  {new Intl.DateTimeFormat('en', {
                    month: 'long',
                    year: 'numeric',
                    timeZone: 'UTC',
                  }).format(new Date(`${month}-01T00:00:00Z`))}
                </h3>
                <div className="h-px flex-1 bg-line" />
              </div>
              <div className="relative ml-2 border-l border-line pl-5">
                {items.map((item) => (
                  <div key={item.id} className="relative pb-3 last:pb-0">
                    <span
                      className={cn(
                        'absolute -left-[26px] top-3.5 h-2.5 w-2.5 rounded-full border-2 border-canvas',
                        item.approximate ? 'bg-warning' : 'bg-accent',
                      )}
                    />
                    <div className="surface flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <ObjectChip object={item.object} />
                          {item.approximate ? <Badge tone="warning">approximate</Badge> : null}
                        </div>
                        {item.title !== item.object.label ? (
                          <p className="mt-1.5 text-sm text-ink-soft">{item.title}</p>
                        ) : null}
                        {item.detail && item.detail !== dateLabel(item) ? (
                          <p className="mt-0.5 text-sm text-muted">{item.detail}</p>
                        ) : null}
                      </div>
                      <div className="shrink-0 text-right text-sm text-muted">
                        {dateLabel(item)}
                        {item.endDate ? <div>→ {formatDate(item.endDate)}</div> : null}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
          {timeline.data.truncated ? (
            <p className="text-sm text-muted">
              Showing the first {timeline.data.items.length}. Narrow the search to see the rest.
            </p>
          ) : null}
        </div>
      )}
    </div>
  )
}
