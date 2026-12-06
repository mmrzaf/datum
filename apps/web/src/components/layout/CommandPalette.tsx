import * as DialogPrimitive from '@radix-ui/react-dialog'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Command } from 'cmdk'
import {
  BookOpen,
  CalendarClock,
  Compass,
  GitBranch,
  Inbox,
  Landmark,
  Layers,
  Library,
  PenLine,
  Search,
  Settings,
  Sparkles,
  SquarePen,
} from 'lucide-react'
import * as React from 'react'
import { api } from '../../lib/api'
import { kindLabel } from '../../lib/utils'

const NAV_ITEMS = [
  { to: '/', label: 'Desk', icon: PenLine },
  { to: '/brief', label: 'Brief', icon: CalendarClock },
  { to: '/explore', label: 'Explore', icon: Compass },
  { to: '/foundation', label: 'Foundation', icon: Landmark },
  { to: '/graph', label: 'Connections', icon: GitBranch },
  { to: '/timeline', label: 'Time', icon: Compass },
  { to: '/browse', label: 'All types', icon: Library },
  { to: '/views', label: 'Perspectives', icon: Layers },
  { to: '/review', label: 'Decisions', icon: Inbox },
  { to: '/ontology', label: 'Vocabulary', icon: BookOpen },
  { to: '/settings', label: 'Settings', icon: Settings },
] as const

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = React.useState(value)
  React.useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}

export function CommandPalette({
  open,
  onOpenChange,
  onCapture,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCapture?: (text: string) => void
}): React.ReactElement {
  const navigate = useNavigate()
  const [query, setQuery] = React.useState('')
  const debounced = useDebounced(query, 220)
  const search = useQuery({
    queryKey: ['palette-search', debounced],
    queryFn: () => api.search({ query: debounced, mode: 'hybrid', limit: 8 }),
    enabled: open && debounced.trim().length > 1,
    staleTime: 20_000,
  })

  React.useEffect(() => {
    if (!open) setQuery('')
  }, [open])

  const close = () => onOpenChange(false)
  const ask = (text: string) => {
    close()
    void navigate({ to: '/', search: { ask: text } })
  }
  const capture = (text: string) => {
    close()
    onCapture?.(text)
  }

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/30 backdrop-blur-[2px] data-[state=open]:animate-[fade-in_120ms_ease-out]" />
        <DialogPrimitive.Content className="fixed left-1/2 top-[10vh] z-50 w-[calc(100vw-2rem)] max-w-2xl -translate-x-1/2 overflow-hidden rounded-xl border border-line bg-panel-raised shadow-lg data-[state=open]:animate-[rise-in_160ms_cubic-bezier(0.2,0.7,0.2,1)]">
          <DialogPrimitive.Title className="sr-only">Command and search</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            Search the record, capture something, ask a question or navigate Datum.
          </DialogPrimitive.Description>
          <Command label="Command and search" shouldFilter={false}>
            <div className="flex items-center gap-2 border-b border-line px-4">
              <Search className="h-4 w-4 text-faint" />
              <Command.Input
                autoFocus
                value={query}
                onValueChange={setQuery}
                placeholder="Find something, capture a thought, or ask…"
                className="h-12 w-full bg-transparent text-[14px] text-ink outline-none placeholder:text-faint"
              />
              <kbd className="rounded border border-line bg-panel-sunken px-1.5 py-0.5 font-mono text-[10px] text-muted">
                esc
              </kbd>
            </div>
            <Command.List className="max-h-[min(62vh,470px)] overflow-y-auto p-2">
              <Command.Empty className="px-3 py-8 text-center text-[13px] text-muted">
                No matches. Try another word.
              </Command.Empty>
              {query.trim() ? (
                <Command.Group
                  heading="Do"
                  className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.14em] [&_[cmdk-group-heading]]:text-faint"
                >
                  <Command.Item
                    value={`capture ${query}`}
                    onSelect={() => capture(query)}
                    className="flex cursor-pointer items-start gap-2.5 rounded-md px-2.5 py-2 text-[12.5px] text-ink-soft data-[selected=true]:bg-panel-sunken"
                  >
                    <SquarePen className="mt-0.5 h-3.5 w-3.5 text-faint" />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-ink">Capture this</span>
                      <span className="line-clamp-1 text-[11px] text-muted">{query}</span>
                    </span>
                  </Command.Item>
                  <Command.Item
                    value={`ask ${query}`}
                    onSelect={() => ask(query)}
                    className="flex cursor-pointer items-start gap-2.5 rounded-md px-2.5 py-2 text-[12.5px] text-ink-soft data-[selected=true]:bg-panel-sunken"
                  >
                    <Sparkles className="mt-0.5 h-3.5 w-3.5 text-brass" />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-ink">Ask the record</span>
                      <span className="line-clamp-1 text-[11px] text-muted">{query}</span>
                    </span>
                  </Command.Item>
                </Command.Group>
              ) : null}
              {search.data?.hits.length ? (
                <Command.Group
                  heading="Records"
                  className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.14em] [&_[cmdk-group-heading]]:text-faint"
                >
                  {search.data.hits.map((hit) => (
                    <Command.Item
                      key={`${hit.kind}-${hit.id}`}
                      value={`${hit.label} ${hit.kind}`}
                      onSelect={() => {
                        close()
                        void navigate({ to: '/objects/$id', params: { id: hit.id } })
                      }}
                      className="flex cursor-pointer flex-col gap-0.5 rounded-md px-2.5 py-2 data-[selected=true]:bg-panel-sunken"
                    >
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-medium text-ink">
                          {hit.label}
                        </span>
                        <span className="shrink-0 text-[9.5px] uppercase tracking-wide text-faint">
                          {kindLabel(hit.kind)}
                        </span>
                      </div>
                      <div className="line-clamp-1 text-[11.5px] text-muted">
                        {hit.snippet?.replace(/<[^>]+>/g, '') || hit.subtitle}
                      </div>
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : null}
              {search.isFetching ? (
                <div className="px-3 py-2 text-[11.5px] text-faint">Searching…</div>
              ) : null}
              <Command.Group
                heading="Go"
                className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.14em] [&_[cmdk-group-heading]]:text-faint"
              >
                {NAV_ITEMS.filter((item) =>
                  query ? item.label.toLowerCase().includes(query.toLowerCase()) : true,
                ).map((item) => (
                  <Command.Item
                    key={item.to}
                    value={`go ${item.label}`}
                    onSelect={() => {
                      close()
                      void navigate({ to: item.to })
                    }}
                    className="flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] text-ink-soft data-[selected=true]:bg-panel-sunken"
                  >
                    <item.icon className="h-4 w-4 text-faint" />
                    {item.label}
                  </Command.Item>
                ))}
              </Command.Group>
            </Command.List>
            <div className="flex items-center justify-between border-t border-line px-4 py-2 text-[9.5px] uppercase tracking-[0.1em] text-faint">
              <span>Capture · Search · Explore</span>
              <span className="font-mono normal-case tracking-normal">⌘K</span>
            </div>
          </Command>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
