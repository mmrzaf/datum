import type { SearchHit } from '@datum/contracts'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { useNavigate } from '@tanstack/react-router'
import { Command } from 'cmdk'
import {
  Compass,
  Inbox,
  Layers,
  MessageCircle,
  Network,
  NotebookText,
  Search,
  Settings,
  SquarePen,
  UserRound,
} from 'lucide-react'
import * as React from 'react'
import { useFocusReturn } from '../../lib/focus'
import { useProgressiveSearch } from '../../lib/hooks'
import { useShell } from '../../lib/shell'
import { cn, hitLabel, withoutLabel } from '../../lib/utils'
import { ObjectIcon } from '../knowledge'

const GO_TO = [
  { to: '/', label: 'Talk', icon: MessageCircle },
  { to: '/notes', label: 'Notes', icon: NotebookText },
  { to: '/you', label: 'You', icon: UserRound },
  { to: '/explore', label: 'Explore', icon: Compass },
  { to: '/inbox', label: 'Inbox', icon: Inbox },
  { to: '/views', label: 'Saved views', icon: Layers },
  { to: '/ontology', label: 'Ontology', icon: Network },
  { to: '/settings', label: 'Settings', icon: Settings },
] as const

const itemClass =
  'flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-ink-soft data-[selected=true]:bg-panel-sunken'
const groupClass =
  '[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted'

const SAY = 'do say'
const EXPLORE = 'do explore'
const hitValue = (hit: SearchHit): string => `hit ${hit.id}`

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = React.useState(value)
  React.useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}

export function Finder({
  open,
  onOpenChange,
  onCapture,
  initialText = '',
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCapture: (text: string) => void
  initialText?: string
}): React.ReactElement {
  const navigate = useNavigate()
  const shell = useShell()
  const [query, setQuery] = React.useState('')
  const debounced = useDebounced(query, 180)
  const search = useProgressiveSearch({ query: debounced, limit: 8 }, open)

  React.useEffect(() => {
    setQuery(open ? initialText : '')
  }, [open, initialText])

  const focusReturn = useFocusReturn(open)
  const close = () => onOpenChange(false)
  const trimmed = query.trim()

  // A few words are looked for; a sentence is said. Enter must never say a name by accident.
  const spoken = trimmed.split(/\s+/).length > 4 || /[?!.…]$/.test(trimmed)
  const best = search.data?.hits[0]
  const [chosen, setChosen] = React.useState('')
  React.useEffect(() => {
    if (!trimmed) setChosen('')
    else if (spoken) setChosen(SAY)
    else setChosen(best ? hitValue(best) : EXPLORE)
  }, [trimmed, spoken, best])

  const actions = trimmed ? (
    <Command.Group heading="Do something" className={groupClass}>
      <Command.Item
        value={SAY}
        onSelect={() => {
          close()
          shell.talk({ say: trimmed })
        }}
        className={itemClass}
      >
        <MessageCircle className="h-4 w-4 text-accent" />
        <span className="min-w-0 flex-1 truncate">
          Say <span className="font-medium text-ink">“{trimmed}”</span>
        </span>
      </Command.Item>
      <Command.Item
        value="do save"
        onSelect={() => {
          close()
          onCapture(trimmed)
        }}
        className={itemClass}
      >
        <SquarePen className="h-4 w-4 text-faint" />
        <span className="min-w-0 flex-1 truncate">Save as a note</span>
      </Command.Item>
      <Command.Item
        value={EXPLORE}
        onSelect={() => {
          close()
          void navigate({ to: '/explore', search: { q: trimmed } })
        }}
        className={itemClass}
      >
        <Compass className="h-4 w-4 text-faint" />
        <span className="min-w-0 flex-1 truncate">See all results in Explore</span>
      </Command.Item>
    </Command.Group>
  ) : null

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/30 backdrop-blur-[2px] data-[state=open]:animate-[fade-in_120ms_ease-out]" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onCloseAutoFocus={focusReturn.onCloseAutoFocus}
          className="fixed left-1/2 top-[8vh] z-50 w-[calc(100vw-1.5rem)] max-w-2xl -translate-x-1/2 overflow-hidden rounded-2xl border border-line bg-panel-raised shadow-lg data-[state=open]:animate-[rise-in_160ms_cubic-bezier(0.2,0.7,0.2,1)]"
        >
          <DialogPrimitive.Title className="sr-only">Search</DialogPrimitive.Title>
          <Command label="Search" shouldFilter={false} value={chosen} onValueChange={setChosen}>
            <div className="flex items-center gap-3 border-b border-line px-4">
              <Search className="h-4 w-4 shrink-0 text-faint" />
              <Command.Input
                autoFocus
                value={query}
                onValueChange={setQuery}
                placeholder="Search, or say something…"
                className="h-14 w-full bg-transparent text-base text-ink outline-none placeholder:text-faint"
              />
            </div>
            <Command.List className="max-h-[min(64vh,480px)] overflow-y-auto p-2">
              {spoken ? actions : null}
              {search.data?.hits.length ? (
                <Command.Group heading="Results" className={groupClass}>
                  {search.data.hits.map((hit) => (
                    <Command.Item
                      key={`${hit.kind}-${hit.id}`}
                      value={hitValue(hit)}
                      onSelect={() => {
                        close()
                        void navigate({
                          to: '.',
                          resetScroll: false,
                          search: (previous: Record<string, unknown>) => ({
                            ...previous,
                            o: hit.id,
                          }),
                        })
                      }}
                      className={cn(itemClass, 'items-start')}
                    >
                      <ObjectIcon
                        typeKeys={hit.typeKeys}
                        kind={hit.kind}
                        className="mt-0.5 text-faint"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-2">
                          <span className="truncate font-medium text-ink">{hit.label}</span>
                          <span className="shrink-0 text-xs text-faint">{hitLabel(hit)}</span>
                        </span>
                        <span className="line-clamp-1 text-xs text-muted">
                          {withoutLabel(hit.snippet ?? '', hit.label).replace(/<[^>]+>/g, '')}
                        </span>
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : search.isLoading ? (
                <p className="px-3 py-2 text-xs text-muted">Searching…</p>
              ) : trimmed.length > 1 && debounced === query && !search.data?.hits.length ? (
                <p className="px-3 py-2 text-sm text-muted">No matches yet.</p>
              ) : null}
              {spoken ? null : actions}
              <Command.Group heading="Go to" className={groupClass}>
                {GO_TO.filter((item) =>
                  trimmed ? item.label.toLowerCase().includes(trimmed.toLowerCase()) : true,
                ).map((item) => (
                  <Command.Item
                    key={item.to}
                    value={`go ${item.label}`}
                    onSelect={() => {
                      close()
                      void navigate({ to: item.to })
                    }}
                    className={itemClass}
                  >
                    <item.icon className="h-4 w-4 text-faint" />
                    {item.label}
                  </Command.Item>
                ))}
              </Command.Group>
            </Command.List>
          </Command>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
