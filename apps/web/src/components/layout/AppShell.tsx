import { Link, Outlet, useLocation, useNavigate } from '@tanstack/react-router'
import {
  Compass,
  Inbox,
  Layers,
  LogOut,
  MessageCircle,
  Moon,
  Network,
  NotebookText,
  Search,
  Settings,
  Stethoscope,
  Sun,
  UserRound,
} from 'lucide-react'
import * as React from 'react'
import { pruneExpiredDrafts } from '../../lib/drafts'
import { useInboxCount, useLogout, useSession } from '../../lib/hooks'
import { type CaptureRequest, ShellProvider, type TalkRequest } from '../../lib/shell'
import { cn, initials } from '../../lib/utils'
import { QuickCapture } from '../capture/QuickCapture'
import { ObjectSheet } from '../sheet/ObjectSheet'
import {
  Button,
  DropdownItem,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownSeparator,
  Kbd,
  Spinner,
} from '../ui'
import { Finder } from './Finder'

function DatumMark({ className }: { className?: string }): React.ReactElement {
  return (
    <svg viewBox="0 0 32 32" className={cn('h-6 w-6', className)} aria-hidden="true">
      <rect x="3" y="3" width="26" height="26" rx="8" fill="currentColor" />
      <circle cx="16" cy="16" r="5" fill="var(--accent-ink)" />
    </svg>
  )
}

function useTheme(): [boolean, () => void] {
  // public/theme.js chose the theme before the first paint.
  const [dark, setDark] = React.useState(() => document.documentElement.classList.contains('dark'))
  React.useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    localStorage.setItem('datum-theme', dark ? 'dark' : 'light')
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', dark ? '#101113' : '#f6f6f7')
  }, [dark])
  return [dark, () => setDark((value) => !value)]
}

function NavLink({
  to,
  children,
  exact,
}: {
  to: string
  children: React.ReactNode
  exact?: boolean
}): React.ReactElement {
  const pathname = useLocation().pathname
  const active = exact ? pathname === to : pathname === to || pathname.startsWith(`${to}/`)
  return (
    <Link
      to={to}
      className={cn(
        'rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
        active ? 'bg-panel-sunken text-ink' : 'text-muted hover:text-ink',
      )}
    >
      {children}
    </Link>
  )
}

function TabLink({
  to,
  exact,
  icon,
  children,
}: {
  to: string
  exact?: boolean
  icon: React.ReactNode
  children: React.ReactNode
}): React.ReactElement {
  const pathname = useLocation().pathname
  const active = exact ? pathname === to : pathname === to || pathname.startsWith(`${to}/`)
  return (
    <Link
      to={to}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors',
        active ? 'text-ink' : 'text-muted',
      )}
    >
      {icon}
      {children}
    </Link>
  )
}

export function AppShell({ children }: { children?: React.ReactNode }): React.ReactElement {
  const session = useSession()
  const authenticated = !!session.data?.authenticated
  const inbox = useInboxCount({ enabled: authenticated })
  const logout = useLogout()
  const navigate = useNavigate()
  const [dark, toggleTheme] = useTheme()
  const [finder, setFinder] = React.useState<{ open: boolean; text: string }>({
    open: false,
    text: '',
  })
  const [capture, setCapture] = React.useState<{ open: boolean; request: CaptureRequest }>({
    open: false,
    request: {},
  })
  const pathname = useLocation().pathname
  const [talkRequest, setTalkRequest] = React.useState<TalkRequest | null>(null)

  const actions = React.useMemo(
    () => ({
      openCapture: (request: CaptureRequest = {}) => setCapture({ open: true, request }),
      openFinder: (text = '') => setFinder({ open: true, text }),
      talk: (request: TalkRequest) => {
        setTalkRequest(request)
        void navigate({ to: '/', search: {} })
      },
      talkRequest,
      clearTalk: () => setTalkRequest(null),
    }),
    [navigate, talkRequest],
  )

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
        setFinder((current) => ({ open: !current.open, text: '' }))
        return
      }
      if (typing || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === '/') {
        event.preventDefault()
        setFinder({ open: true, text: '' })
      } else if (event.key.toLowerCase() === 'c') {
        event.preventDefault()
        setCapture({ open: true, request: {} })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: close overlays on navigation
  React.useEffect(() => {
    setFinder((current) => ({ ...current, open: false }))
  }, [pathname])

  React.useEffect(() => {
    if (session.isLoading || (session.isError && !session.data)) return
    if (!session.data?.authenticated) {
      void navigate({ to: session.data?.needsSetup ? '/setup' : '/login', replace: true })
    }
  }, [session.data, session.isLoading, session.isError, navigate])

  if (session.isLoading) {
    return (
      <div className="flex h-full min-h-screen items-center justify-center bg-canvas">
        <Spinner className="h-5 w-5" />
      </div>
    )
  }

  if (session.isError && !session.data) {
    return (
      <div className="flex h-full min-h-screen flex-col items-center justify-center gap-3 bg-canvas px-6 text-center">
        <h1 className="text-xl">Can’t reach Datum</h1>
        <p className="max-w-sm text-sm text-muted">
          You’re still signed in. The server may be restarting.
        </p>
        <Button onClick={() => void session.refetch()} disabled={session.isFetching}>
          {session.isFetching ? <Spinner className="h-3.5 w-3.5" /> : null}
          Try again
        </Button>
      </div>
    )
  }

  const user = session.data?.user
  if (!session.data?.authenticated || !user) {
    return (
      <div className="flex h-full min-h-screen items-center justify-center bg-canvas text-sm text-muted">
        Redirecting…
      </div>
    )
  }

  const inboxCount = inbox.total

  return (
    <ShellProvider value={actions}>
      <div className="min-h-screen bg-canvas pb-[calc(4.5rem+env(safe-area-inset-bottom))] sm:pb-0">
        <header className="sticky top-0 z-30 border-b border-line bg-canvas/90 backdrop-blur-md">
          <div className="mx-auto flex h-14 max-w-[1120px] items-center gap-2 px-4 sm:gap-3 sm:px-6">
            <Link to="/" aria-label="Datum" className="mr-1 text-accent">
              <DatumMark className="h-7 w-7" />
            </Link>
            <nav aria-label="Main" className="hidden items-center gap-0.5 sm:flex">
              <NavLink to="/" exact>
                Talk
              </NavLink>
              <NavLink to="/notes">Notes</NavLink>
              <NavLink to="/you">You</NavLink>
              <NavLink to="/explore">Explore</NavLink>
            </nav>
            <button
              type="button"
              onClick={() => actions.openFinder()}
              className={cn(
                'mx-auto flex h-9 min-w-0 max-w-md flex-1 items-center gap-2 rounded-lg border border-line bg-panel px-3 text-sm text-muted transition-colors hover:border-line-strong',
                // Explore is a search page itself; two boxes would only make one wonder which to use.
                pathname === '/explore' && 'invisible',
              )}
              aria-label="Search"
            >
              <Search className="h-4 w-4 shrink-0" />
              <span className="truncate">Search</span>
              <span className="ml-auto hidden items-center gap-1 sm:flex">
                <Kbd>⌘</Kbd>
                <Kbd>K</Kbd>
              </span>
            </button>
            <Link
              to="/inbox"
              className={cn(
                'relative flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium transition-colors',
                inboxCount > 0
                  ? 'bg-accent-soft text-accent hover:opacity-90'
                  : 'text-muted hover:bg-panel-sunken hover:text-ink',
              )}
              aria-label={inboxCount > 0 ? `Inbox, ${inboxCount} waiting` : 'Inbox'}
            >
              <Inbox className="h-4 w-4" />
              {inboxCount > 0 ? (
                <span>{inboxCount}</span>
              ) : (
                <span className="hidden sm:inline">Inbox</span>
              )}
            </Link>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-panel-sunken text-xs font-semibold text-ink-soft transition-colors hover:bg-line"
                  aria-label="Account and settings"
                >
                  {initials(user.displayName)}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-56">
                <div className="px-2.5 pb-2 pt-1.5">
                  <p className="truncate text-sm font-medium text-ink">{user.displayName}</p>
                </div>
                <DropdownSeparator />
                <DropdownItem onSelect={() => void navigate({ to: '/views' })}>
                  <Layers className="h-4 w-4 text-faint" />
                  Saved views
                </DropdownItem>
                <DropdownItem onSelect={() => void navigate({ to: '/ontology' })}>
                  <Network className="h-4 w-4 text-faint" />
                  Ontology
                </DropdownItem>
                <DropdownItem
                  onSelect={() => void navigate({ to: '/settings', search: { section: 'system' } })}
                >
                  <Stethoscope className="h-4 w-4 text-faint" />
                  System status
                </DropdownItem>
                <DropdownItem onSelect={() => void navigate({ to: '/settings', search: {} })}>
                  <Settings className="h-4 w-4 text-faint" />
                  Settings
                </DropdownItem>
                <DropdownSeparator />
                <DropdownItem onSelect={toggleTheme}>
                  {dark ? (
                    <Sun className="h-4 w-4 text-faint" />
                  ) : (
                    <Moon className="h-4 w-4 text-faint" />
                  )}
                  {dark ? 'Light mode' : 'Dark mode'}
                </DropdownItem>
                <DropdownItem
                  onSelect={() =>
                    logout.mutate(undefined, {
                      onSuccess: () => void navigate({ to: '/login', replace: true }),
                    })
                  }
                >
                  <LogOut className="h-4 w-4 text-faint" />
                  Sign out
                </DropdownItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1120px] px-4 py-6 sm:px-6 sm:py-9">
          {children ?? <Outlet />}
        </main>

        <nav
          aria-label="Main"
          className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-4 border-t border-line bg-canvas/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md sm:hidden"
        >
          <TabLink to="/" exact icon={<MessageCircle className="h-5 w-5" />}>
            Talk
          </TabLink>
          <TabLink to="/notes" icon={<NotebookText className="h-5 w-5" />}>
            Notes
          </TabLink>
          <TabLink to="/you" icon={<UserRound className="h-5 w-5" />}>
            You
          </TabLink>
          <TabLink to="/explore" icon={<Compass className="h-5 w-5" />}>
            Explore
          </TabLink>
        </nav>
      </div>
      <Finder
        open={finder.open}
        initialText={finder.text}
        onOpenChange={(open) => setFinder((current) => ({ ...current, open }))}
        onCapture={(text) => setCapture({ open: true, request: { text } })}
      />
      <QuickCapture
        open={capture.open}
        onOpenChange={(open) => setCapture((current) => ({ ...current, open }))}
        request={capture.request}
      />
      <ObjectSheet />
    </ShellProvider>
  )
}

export { DatumMark }
