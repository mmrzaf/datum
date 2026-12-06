import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  useNavigate,
  useParams,
  useSearch,
} from '@tanstack/react-router'
import * as React from 'react'
import { z } from 'zod'
import { AppShell } from './components/layout/AppShell'
import { Spinner } from './components/ui'
import { LoginPage, SetupPage } from './pages/auth'
import { BriefPage } from './pages/Brief'
import { DeskPage } from './pages/Desk'
import { NotFoundPage } from './pages/NotFound'

function RoutePending(): React.ReactElement {
  return (
    <div className="flex items-center justify-center py-20">
      <Spinner className="h-5 w-5" />
    </div>
  )
}

/**
 * Heavy and rarely-first surfaces load on navigation. Desk, sign-in and the
 * shell stay in the initial bundle so the first screen never waits for an
 * editor, graph layout or ontology screen. Plain React.lazy avoids the
 * conditional `use()` warning in the router's own lazy component.
 */
function lazyPage(
  loader: () => Promise<Record<string, unknown>>,
  name: string,
): React.ComponentType {
  const Component = React.lazy(async () => {
    const module = await loader()
    const selected = module[name]
    if (typeof selected !== 'function') throw new Error(`Missing page export ${name}`)
    return { default: selected as React.ComponentType }
  })
  // The factory runs once per route at module load, so this component identity
  // is stable; the rule is about factories called during render.
  // biome-ignore lint/correctness/noComponentHookFactories: module-level factory
  return function LazyPage(): React.ReactElement {
    return (
      <React.Suspense fallback={<RoutePending />}>
        <Component />
      </React.Suspense>
    )
  }
}

function LazyBoundary({ children }: { children: React.ReactNode }): React.ReactElement {
  return <React.Suspense fallback={<RoutePending />}>{children}</React.Suspense>
}

const AskPage = lazyPage(() => import('./pages/Ask'), 'AskPage')
const BrowsePage = lazyPage(() => import('./pages/Browse'), 'BrowsePage')
const BrowseTypePage = lazyPage(() => import('./pages/Browse'), 'BrowseTypePage')
const ExplorePage = lazyPage(() => import('./pages/Explore'), 'ExplorePage')
const FoundationPage = lazyPage(() => import('./pages/Foundation'), 'FoundationPage')
const FoundationRunPage = lazyPage(() => import('./pages/FoundationRun'), 'FoundationRunPage')
const GraphPage = lazyPage(() => import('./pages/Graph'), 'GraphPage')
const ObjectPage = lazyPage(() => import('./pages/Object'), 'ObjectPage')
const OntologyPage = lazyPage(() => import('./pages/Ontology'), 'OntologyPage')
const OntologyDetailPage = lazyPage(() => import('./pages/Ontology'), 'OntologyDetailPage')
const ReviewPage = lazyPage(() => import('./pages/Review'), 'ReviewPage')
const SettingsPage = lazyPage(() => import('./pages/Settings'), 'SettingsPage')
const TimelinePage = lazyPage(() => import('./pages/Timeline'), 'TimelinePage')
const ViewDetailPage = lazyPage(() => import('./pages/Views'), 'ViewDetailPage')
const ViewEditorPage = React.lazy(async () => {
  const module = await import('./pages/Views')
  return { default: module.ViewEditorPage }
})
const ViewsPage = lazyPage(() => import('./pages/Views'), 'ViewsPage')

const rootRoute = createRootRoute({
  validateSearch: (search) =>
    z
      .object({
        ask: z.string().max(10_000).optional(),
        capture: z.string().max(10_000).optional(),
      })
      .parse(search),
  component: () => <Outlet />,
  notFoundComponent: NotFoundPage,
})

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/setup',
  component: SetupPage,
})

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  component: LoginPage,
})

const captureRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: () => (
    <AppShell>
      <DeskPage />
    </AppShell>
  ),
})

const briefRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'brief',
  component: () => (
    <AppShell>
      <BriefPage />
    </AppShell>
  ),
})

const askRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'ask',
  validateSearch: (search) => z.object({ q: z.string().max(10_000).optional() }).parse(search),
  component: () => (
    <AppShell>
      <AskPage />
    </AppShell>
  ),
})

const exploreRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'explore',
  validateSearch: (search) =>
    z
      .object({
        q: z.string().optional(),
        mode: z.enum(['hybrid', 'semantic', 'lexical']).optional(),
        filter: z.string().optional(),
        inspect: z.string().optional(),
      })
      .parse(search),
  component: () => (
    <AppShell>
      <ExplorePage />
    </AppShell>
  ),
})

const foundationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'foundation',
  validateSearch: (search) => z.object({ context: z.uuid().optional() }).parse(search),
  component: () => (
    <AppShell>
      <FoundationPage />
    </AppShell>
  ),
})

const foundationRunRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'foundation/$id',
  component: () => (
    <AppShell>
      <FoundationRunPage />
    </AppShell>
  ),
})

const searchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'search',
  validateSearch: (search) =>
    z
      .object({
        q: z.string().optional(),
        mode: z.enum(['hybrid', 'semantic', 'lexical']).optional(),
        filter: z.string().optional(),
      })
      .parse(search),
  component: function SearchRedirect() {
    const search = useSearch({ from: '/search' })
    const navigate = useNavigate()
    React.useEffect(() => {
      void navigate({ to: '/explore', search, replace: true })
    }, [navigate, search])
    return (
      <div className="flex items-center justify-center py-20">
        <Spinner />
      </div>
    )
  },
})

const browseRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'browse',
  component: () => (
    <AppShell>
      <BrowsePage />
    </AppShell>
  ),
})

const browseTypeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'browse/$type',
  component: () => (
    <AppShell>
      <BrowseTypePage />
    </AppShell>
  ),
})

const objectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'objects/$id',
  component: () => (
    <AppShell>
      <ObjectPage />
    </AppShell>
  ),
})

const graphRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'graph',
  validateSearch: (search) => z.object({ focus: z.string().optional() }).parse(search),
  component: () => (
    <AppShell>
      <GraphPage />
    </AppShell>
  ),
})

const timelineRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'timeline',
  validateSearch: (search) =>
    z
      .object({
        mode: z.enum(['occurrence', 'validity', 'recorded', 'target']).optional(),
        from: z.string().optional(),
        to: z.string().optional(),
        type: z.string().optional(),
      })
      .parse(search),
  component: () => (
    <AppShell>
      <TimelinePage />
    </AppShell>
  ),
})

const viewsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'views',
  component: () => (
    <AppShell>
      <ViewsPage />
    </AppShell>
  ),
})

const viewNewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'views/new',
  component: () => (
    <AppShell>
      <LazyBoundary>
        <ViewEditorPage />
      </LazyBoundary>
    </AppShell>
  ),
})

const viewDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'views/$id',
  component: () => (
    <AppShell>
      <ViewDetailPage />
    </AppShell>
  ),
})

const viewEditRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'views/$id/edit',
  component: function ViewEditRoute() {
    const { id } = useParams({ from: '/views/$id/edit' })
    return (
      <AppShell>
        <LazyBoundary>
          <ViewEditorPage viewId={id} />
        </LazyBoundary>
      </AppShell>
    )
  },
})

const reviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'review',
  validateSearch: (search) =>
    z
      .object({
        proposal: z.string().optional(),
        tab: z
          .enum(['proposals', 'conflicts', 'unresolved', 'suggestions', 'questions'])
          .optional(),
      })
      .parse(search),
  component: () => (
    <AppShell>
      <ReviewPage />
    </AppShell>
  ),
})

const ontologyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'ontology',
  component: () => (
    <AppShell>
      <OntologyPage />
    </AppShell>
  ),
})

const ontologyDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'ontology/$id',
  component: () => (
    <AppShell>
      <OntologyDetailPage />
    </AppShell>
  ),
})

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'settings',
  component: () => (
    <AppShell>
      <SettingsPage />
    </AppShell>
  ),
})

const routeTree = rootRoute.addChildren([
  setupRoute,
  loginRoute,
  captureRoute,
  briefRoute,
  askRoute,
  exploreRoute,
  searchRoute,
  foundationRoute,
  foundationRunRoute,
  browseRoute,
  browseTypeRoute,
  objectRoute,
  graphRoute,
  timelineRoute,
  viewsRoute,
  viewNewRoute,
  viewDetailRoute,
  viewEditRoute,
  reviewRoute,
  ontologyRoute,
  ontologyDetailRoute,
  settingsRoute,
])

export const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
  defaultPreloadStaleTime: 20_000,
  scrollRestoration: true,
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
