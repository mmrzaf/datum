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
import { AskPage } from './pages/Ask'
import { LoginPage, SetupPage } from './pages/auth'
import { BrowsePage, BrowseTypePage } from './pages/Browse'
import { DeskPage } from './pages/Desk'
import { ExplorePage } from './pages/Explore'
import { FoundationPage } from './pages/Foundation'
import { FoundationRunPage } from './pages/FoundationRun'
import { GraphPage } from './pages/Graph'
import { NotFoundPage } from './pages/NotFound'
import { ObjectPage } from './pages/Object'
import { OntologyDetailPage, OntologyPage } from './pages/Ontology'
import { ReviewPage } from './pages/Review'
import { SettingsPage } from './pages/Settings'
import { TimelinePage } from './pages/Timeline'
import { ViewDetailPage, ViewEditorPage, ViewsPage } from './pages/Views'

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
      <ViewEditorPage />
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
        <ViewEditorPage viewId={id} />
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
