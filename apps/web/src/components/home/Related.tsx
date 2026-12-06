import { useQuery } from '@tanstack/react-query'
import * as React from 'react'
import { api } from '../../lib/api'
import { ObjectLink } from '../../lib/shell'
import { hitLabel } from '../../lib/utils'
import { ObjectIcon } from '../knowledge'

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = React.useState(value)
  React.useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}

/**
 * Matches for what is being typed, so writing and finding are the same motion.
 * Only short single-paragraph text is searched; a long note is not a query.
 */
export function Related({ text }: { text: string }): React.ReactElement | null {
  const query = useDebounced(text.trim(), 250)
  const eligible = query.length >= 3 && query.length <= 160 && !query.includes('\n')
  const search = useQuery({
    queryKey: ['related', query],
    queryFn: () => api.search({ query, mode: 'hybrid', limit: 6 }),
    enabled: eligible,
    staleTime: 20_000,
  })
  const hits = eligible ? (search.data?.hits ?? []) : []
  if (!hits.length) return null
  return (
    <section
      aria-label="Matches"
      className="rise-in mt-3 rounded-xl border border-line bg-panel p-1.5"
    >
      <p className="px-3 pb-1 pt-2 text-xs font-semibold text-muted">Already in Datum</p>
      <ul>
        {hits.map((hit) => (
          <li key={`${hit.kind}-${hit.id}`}>
            <ObjectLink
              id={hit.id}
              className="flex items-start gap-3 rounded-lg px-3 py-2 hover:bg-panel-sunken"
            >
              <ObjectIcon typeKeys={hit.typeKeys} kind={hit.kind} className="mt-0.5 text-faint" />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span className="truncate text-sm font-medium text-ink">{hit.label}</span>
                  <span className="shrink-0 text-xs text-faint">{hitLabel(hit)}</span>
                </span>
                <span className="line-clamp-1 text-xs text-muted">
                  {hit.snippet?.replace(/<[^>]+>/g, '') || hit.subtitle}
                </span>
              </span>
            </ObjectLink>
          </li>
        ))}
      </ul>
    </section>
  )
}
