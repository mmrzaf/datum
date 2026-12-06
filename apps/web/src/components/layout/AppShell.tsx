import { Link, Outlet, useLocation, useNavigate } from '@tanstack/react-router'
import {
  CalendarClock,
  Compass,
  Inbox,
  Landmark,
  Layers,
  Menu,
  Moon,
  PenLine,
  Search,
  Settings,
  Sun,
  X,
} from 'lucide-react'
import * as React from 'react'
import { pruneExpiredDrafts } from '../../lib/drafts'
import { useClarifications, useReview, useSession, useStatus } from '../../lib/hooks'
import { cn, initials } from '../../lib/utils'
import { QuickCapture } from '../capture/QuickCapture'
import { Button, Spinner } from '../ui'
import { CommandPalette } from './CommandPalette'

const NAV = [
  { to: '/', label: 'Desk', icon: PenLine, exact: true, mobileLabel: 'Desk' },
  { to: '/brief', label: 'Brief', icon: CalendarClock, mobileLabel: 'Brief' },
  { to: '/explore', label: 'Explore', icon: Compass, mobileLabel: 'Explore' },
  { to: '/foundation', label: 'Foundation', icon: Landmark, mobileLabel: 'History' },
  { to: '/views', label: 'Perspectives', icon: Layers, mobileLabel: 'Views' },
  { to: '/review', label: 'Decisions', icon: Inbox, mobileLabel: 'Decisions' },
  { to: '/settings', label: 'Settings', icon: Settings, mobileLabel: 'Settings' },
] as const

function DatumMark({ className }: { className?: string }): React.ReactElement {
  return (
    <svg viewBox="0 0 32 32" className={cn('h-6 w-6', className)} aria-hidden="true">
      <circle
        cx="16"
        cy="16"
        r="10.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        opacity="0.5"
      />
      <circle cx="16" cy="16" r="2.2" fill="currentColor" />
      <path
        d="M16 3.4v3.9M16 24.7v3.9M3.4 16h3.9M24.7 16h3.9"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
    </svg>
  )
}

function useTheme(): [boolean, () => void] {
  const [dark, setDark] = React.useState(() => {
    const stored = localStorage.getItem('datum-theme')
    if (stored === 'dark') return true
    if (stored === 'light') return false
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  })
  React.useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    localStorage.setItem('datum-theme', dark ? 'dark' : 'light')
    const meta = document.querySelector('meta[name="theme-color"]')
    meta?.setAttribute('content', dark ? '#111310' : '#f4f0e6')
  }, [dark])
  return [dark, () => setDark((value) => !value)]
}

function RailLink({
  to,
  label,
  icon: Icon,
  exact,
  badge,
}: {
  to: string
  label: string
  icon: React.ComponentType<{ className?: string }>
  exact?: boolean
  badge?: number
}): React.ReactElement {
  const location = useLocation()
  const active = exact
    ? location.pathname === to
    : location.pathname === to || location.pathname.startsWith(`${to}/`)
  return (
    <Link
      to={to}
      title={label}
      aria-label={label}
      className={cn(
        'group relative flex w-full flex-col items-center gap-1.5 rounded-md px-1 py-2.5 transition-colors',
        active ? 'text-ink' : 'text-faint hover:text-ink',
      )}
    >
      {active ? (
        <span className="absolute left-0 top-1/2 h-8 w-[2px] -translate-y-1/2 rounded-full bg-brass" />
      ) : null}
      <span className="relative">
        <Icon className={cn('h-[18px] w-[18px]', active && 'text-accent')} />
        {badge && badge > 0 ? (
          <span className="absolute -right-1.5 -top-1 h-1.5 w-1.5 rounded-full bg-brass ring-2 ring-canvas" />
        ) : null}
      </span>
      <span
        className={cn(
          'max-w-full truncate text-[8px] font-medium uppercase tracking-[0.07em]',
          active ? 'text-ink-soft' : 'text-faint group-hover:text-muted',
        )}
      >
        {label}
      </span>
    </Link>
  )
}

function MobileNav({ reviewCount }: { reviewCount: number }): React.ReactElement {
  const location = useLocation()
  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-canvas/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden"
    >
      {NAV.map((item) => {
        const active =
          'exact' in item && item.exact
            ? location.pathname === item.to
            : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`)
        return (
          <Link
            key={item.to}
            to={item.to}
            className={cn(
              'relative flex flex-1 flex-col items-center gap-1 py-2.5 text-[8.5px] font-medium uppercase tracking-[0.08em]',
              active ? 'text-accent' : 'text-faint',
            )}
          >
            <item.icon className="h-[18px] w-[18px]" />
            {item.mobileLabel}
            {item.to === '/review' && reviewCount > 0 ? (
              <span className="absolute right-[calc(50%-15px)] top-2 h-1.5 w-1.5 rounded-full bg-brass" />
            ) : null}
          </Link>
        )
      })}
    </nav>
  )
}

function OwnerBlock({
  name,
  aiConfigured,
  aiReachable,
}: {
  name: string
  aiConfigured: boolean
  aiReachable: boolean | null
}): React.ReactElement {
  return (
    <Link
      to="/settings"
      className="flex flex-col items-center gap-1.5 rounded-md py-2 text-faint transition-colors hover:text-ink"
      title={`${name} · Datum settings`}
      aria-label="Owner settings"
    >
      <span className="flex h-7 w-7 items-center justify-center rounded-full border border-line bg-panel text-[9.5px] font-semibold tracking-wide text-ink-soft">
        {initials(name)}
      </span>
      <span
        className={cn(
          'h-1 w-1 rounded-full',
          !aiConfigured ? 'bg-faint' : aiReachable ? 'bg-success' : 'bg-warning',
        )}
      />
    </Link>
  )
}

export function AppShell({ children }: { children?: React.ReactNode }): React.ReactElement {
  const session = useSession()
  const status = useStatus({ enabled: !!session.data?.authenticated })
  const review = useReview({ enabled: !!session.data?.authenticated })
  const clarifications = useClarifications({ enabled: !!session.data?.authenticated })
  const navigate = useNavigate()
  const [dark, toggleTheme] = useTheme()
  const [mobileOpen, setMobileOpen] = React.useState(false)
  const mobileDialogRef = React.useRef<HTMLDivElement | null>(null)
  const mobileTriggerRef = React.useRef<HTMLButtonElement | null>(null)
  const [paletteOpen, setPaletteOpen] = React.useState(false)
  const [quickOpen, setQuickOpen] = React.useState(false)
  const [quickText, setQuickText] = React.useState('')
  const pathname = useLocation().pathname

  React.useEffect(() => {
    pruneExpiredDrafts()
  }, [])

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const typing =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPaletteOpen((open) => !open)
        return
      }
      if (typing || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === '/') {
        event.preventDefault()
        setPaletteOpen(true)
      } else if (event.key.toLowerCase() === 'c') {
        event.preventDefault()
        setQuickText('')
        setQuickOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: close overlays on navigation
  React.useEffect(() => {
    setMobileOpen(false)
    setPaletteOpen(false)
  }, [pathname])

  React.useEffect(() => {
    if (!mobileOpen) return
    const previous = document.activeElement as HTMLElement | null
    const dialog = mobileDialogRef.current
    const focusable = () =>
      [
        ...(dialog?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]):not([tabindex="-1"]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? []),
      ].filter((element) => element.offsetParent !== null)
    focusable()[0]?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileOpen(false)
        return
      }
      if (event.key !== 'Tab') return
      const items = focusable()
      if (!items.length) return
      const first = items[0]
      const last = items[items.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first?.focus()
      }
    }
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = overflow
      window.removeEventListener('keydown', onKey)
      previous?.focus()
    }
  }, [mobileOpen])

  React.useEffect(() => {
    if (session.isLoading || (session.isError && !session.data)) return
    if (!session.data?.authenticated) {
      void navigate({ to: session.data?.needsSetup ? '/setup' : '/login', replace: true })
    }
  }, [session.data, session.isLoading, session.isError, navigate])

  if (session.isLoading) {
    return (
      <div className="flex h-full items-center justify-center bg-canvas">
        <Spinner className="h-5 w-5" />
      </div>
    )
  }

  if (session.isError && !session.data) {
    return (
      <div className="flex h-full min-h-screen flex-col items-center justify-center gap-3 bg-canvas px-6 text-center">
        <h1 className="display text-[22px] text-ink">Datum can't be reached</h1>
        <p className="max-w-sm text-[13px] text-muted">
          Your session is untouched. The server may be restarting or busy; this is not a sign-out.
        </p>
        <Button
          variant="secondary"
          onClick={() => void session.refetch()}
          disabled={session.isFetching}
        >
          {session.isFetching ? <Spinner className="h-3.5 w-3.5" /> : null}
          {session.isFetching ? 'Trying…' : 'Try again'}
        </Button>
      </div>
    )
  }

  const user = session.data?.user
  if (!session.data?.authenticated || !user) {
    return (
      <div className="flex h-full min-h-screen items-center justify-center bg-canvas text-[12px] text-muted">
        Redirecting…
      </div>
    )
  }

  const reviewCount =
    (review.data
      ? review.data.counts.proposals + review.data.counts.conflicts + review.data.counts.unresolved
      : 0) + (clarifications.data?.length ?? 0)
  const aiConfigured = status.data?.ai.configured ?? false
  const aiReachable = status.data?.ai.reachable ?? null

  return (
    <div className="flex min-h-screen bg-canvas">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[96px] flex-col items-center border-r border-line bg-canvas py-5 lg:flex">
        <Link to="/" aria-label="Datum desk" className="text-accent">
          <DatumMark className="h-7 w-7" />
        </Link>
        <nav
          className="mt-9 flex w-full flex-1 flex-col items-stretch gap-2 px-2"
          aria-label="Primary"
        >
          {NAV.map((item) => (
            <RailLink
              key={item.to}
              to={item.to}
              label={item.label}
              icon={item.icon}
              {...('exact' in item ? { exact: item.exact } : {})}
              {...(item.to === '/review' ? { badge: reviewCount } : {})}
            />
          ))}
        </nav>
        <div className="mt-4 flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setQuickText('')
              setQuickOpen(true)
            }}
            className="flex h-9 w-9 items-center justify-center rounded-full border border-line bg-panel text-muted transition-colors hover:border-line-strong hover:text-ink"
            title="Capture (c)"
            aria-label="Capture"
          >
            <PenLine className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={toggleTheme}
            className="flex h-8 w-8 items-center justify-center rounded-full text-faint transition-colors hover:bg-panel-sunken hover:text-ink"
            aria-label="Toggle theme"
            title={dark ? 'Light appearance' : 'Dark appearance'}
          >
            {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
          <OwnerBlock
            name={user.displayName}
            aiConfigured={aiConfigured}
            aiReachable={aiReachable}
          />
        </div>
      </aside>

      {mobileOpen ? (
        <div
          ref={mobileDialogRef}
          className="fixed inset-0 z-40 lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation"
        >
          <button
            type="button"
            className="absolute inset-0 bg-black/35 backdrop-blur-[2px]"
            aria-label="Close menu"
            tabIndex={-1}
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative h-full w-[286px] border-r border-line bg-panel px-4 py-5 shadow-lg">
            <div className="flex items-center justify-between">
              <Link
                to="/"
                className="flex items-center gap-2.5"
                aria-label="Datum desk"
                onClick={() => setMobileOpen(false)}
              >
                <DatumMark className="h-6 w-6 text-accent" />
                <span className="display text-[22px] tracking-[-0.02em] text-ink">Datum</span>
              </Link>
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                className="rounded-md p-1.5 text-muted hover:bg-panel-sunken"
                aria-label="Close menu"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <nav className="mt-8 space-y-1" aria-label="Primary">
              {NAV.map((item) => {
                const active =
                  'exact' in item && item.exact
                    ? pathname === item.to
                    : pathname === item.to || pathname.startsWith(`${item.to}/`)
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    onClick={() => setMobileOpen(false)}
                    className={cn(
                      'flex items-center gap-3 rounded-md px-3 py-2.5 text-[13px]',
                      active ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-panel-sunken',
                    )}
                  >
                    <item.icon className="h-4 w-4" />
                    {item.label}
                    {item.to === '/review' && reviewCount > 0 ? (
                      <span className="ml-auto font-mono text-[10px] text-brass">
                        {reviewCount}
                      </span>
                    ) : null}
                  </Link>
                )
              })}
            </nav>
            <p className="mt-8 border-t border-line pt-4 text-[11px] leading-relaxed text-faint">
              {aiConfigured
                ? aiReachable
                  ? 'The model endpoint is ready. Capture still works without it.'
                  : 'The model endpoint is offline. Everything except interpretation and conversation still works.'
                : 'No model configured. Capture, search and exact queries are fully available.'}
            </p>
          </aside>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col pb-16 lg:pb-0 lg:pl-[96px]">
        <header className="sticky top-0 z-20 flex h-12 items-center justify-between border-b border-line bg-canvas/90 px-4 backdrop-blur-md lg:hidden">
          <Link to="/" className="flex items-center gap-2">
            <DatumMark className="h-5 w-5 text-accent" />
            <span className="display text-[19px] tracking-[-0.02em] text-ink">Datum</span>
          </Link>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="rounded-md p-2 text-muted hover:bg-panel-sunken hover:text-ink"
              aria-label="Search"
            >
              <Search className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setQuickText('')
                setQuickOpen(true)
              }}
              className="rounded-md p-2 text-muted hover:bg-panel-sunken hover:text-ink"
              aria-label="Capture"
            >
              <PenLine className="h-4 w-4" />
            </button>
            <button
              ref={mobileTriggerRef}
              type="button"
              onClick={() => setMobileOpen(true)}
              className="rounded-md p-2 text-muted hover:bg-panel-sunken hover:text-ink"
              aria-label="Open menu"
            >
              <Menu className="h-4 w-4" />
            </button>
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1380px] flex-1 px-4 py-7 sm:px-6 lg:px-10 lg:py-9">
          {children ?? <Outlet />}
        </main>
      </div>

      <MobileNav reviewCount={reviewCount} />
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        onCapture={(text) => {
          setQuickText(text)
          setQuickOpen(true)
        }}
      />
      <QuickCapture open={quickOpen} onOpenChange={setQuickOpen} initialText={quickText} />
    </div>
  )
}

export { DatumMark }
