import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  useLocation,
} from '@tanstack/react-router'
import * as React from 'react'
import { z } from 'zod'
import { AppShell } from './components/layout/AppShell'
import { Spinner } from './components/ui'
import { LoginPage, SetupPage } from './pages/auth'
import { NotFoundPage } from './pages/NotFound'
import { TalkPage } from './pages/Talk'

function RoutePending(): React.ReactElement {
  return (
    <div className="flex items-center justify-center py-20">
      <Spinner className="h-5 w-5" />
    </div>
  )
}

/**
 * Heavy and rarely-first screens load on navigation. The conversation, sign-in and the
 * shell stay in the initial bundle so the first screen never waits for an
 * editor or graph layout. Plain React.lazy avoids the conditional `use()`
 * warning in the router's own lazy component.
 */
function lazyPage<Module, Name extends keyof Module>(
  loader: () => Promise<Module>,
  name: Name & (Module[Name] extends React.ComponentType ? Name : never),
): () => React.ReactElement {
  const Component = React.lazy(async () => {
    const module = await loader()
    return { default: module[name] as React.ComponentType }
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

const ExplorePage = lazyPage(() => import('./pages/Explore'), 'ExplorePage')
const ImportPage = lazyPage(() => import('./pages/FoundationRun'), 'ImportPage')
const NotesPage = lazyPage(() => import('./pages/Notes'), 'NotesPage')
const ObjectPage = lazyPage(() => import('./pages/Object'), 'ObjectPage')
const OntologyPage = lazyPage(() => import('./pages/Ontology'), 'OntologyPage')
const OntologyDetailPage = lazyPage(() => import('./pages/Ontology'), 'OntologyDetailPage')
const InboxPage = lazyPage(() => import('./pages/Review'), 'InboxPage')
const SettingsPage = lazyPage(() => import('./pages/Settings'), 'SettingsPage')
const ViewDetailPage = lazyPage(() => import('./pages/Views'), 'ViewDetailPage')
const ViewsPage = lazyPage(() => import('./pages/Views'), 'ViewsPage')
const ViewEditorPage = lazyPage(() => import('./components/views/ViewEditor'), 'ViewEditorPage')
const ViewEditPage = lazyPage(() => import('./pages/Views'), 'ViewEditRoute')
const YouPage = lazyPage(() => import('./pages/You'), 'YouPage')

const BARE_PATHS = new Set(['/login', '/setup'])

function RootLayout(): React.ReactElement {
  const pathname = useLocation().pathname
  return BARE_PATHS.has(pathname) ? <Outlet /> : <AppShell />
}

// Search parameters arrive from links that may be old, shared or edited by hand. Each one that does
// not parse falls back to its default so the rest of the link still works.
const rootRoute = createRootRoute({
  validateSearch: (search) =>
    z.object({ o: z.string().max(64).optional().catch(undefined) }).parse(search),
  component: RootLayout,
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

const talkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: TalkPage,
})

const notesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'notes',
  component: NotesPage,
})

const youRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'you',
  component: YouPage,
})

const exploreRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'explore',
  validateSearch: (search) =>
    z
      .object({
        q: z.string().max(500).optional().catch(undefined),
        type: z.string().max(100).optional().catch(undefined),
        view: z.enum(['list', 'graph', 'timeline']).optional().catch(undefined),
        focus: z.string().max(64).optional().catch(undefined),
      })
      .parse(search),
  component: ExplorePage,
})

const inboxRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'inbox',
  validateSearch: (search) =>
    z
      .object({
        proposal: z.string().optional().catch(undefined),
        tab: z
          .enum(['proposals', 'conflicts', 'unresolved', 'suggestions', 'questions', 'connections'])
          .optional()
          .catch(undefined),
      })
      .parse(search),
  component: InboxPage,
})

const objectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'objects/$id',
  component: ObjectPage,
})

const importRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'imports/$id',
  component: ImportPage,
})

const viewsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'views',
  component: ViewsPage,
})
const viewNewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'views/new',
  component: ViewEditorPage,
})
const viewDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'views/$id',
  component: ViewDetailPage,
})
const viewEditRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'views/$id/edit',
  component: ViewEditPage,
})

const ontologyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'ontology',
  component: OntologyPage,
})
const ontologyDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'ontology/$id',
  component: OntologyDetailPage,
})

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'settings',
  validateSearch: (search) =>
    z
      .object({
        section: z
          .enum(['general', 'model', 'writing', 'access', 'data', 'system'])
          .optional()
          .catch(undefined),
      })
      .parse(search),
  component: SettingsPage,
})

const routeTree = rootRoute.addChildren([
  setupRoute,
  loginRoute,
  talkRoute,
  notesRoute,
  youRoute,
  exploreRoute,
  inboxRoute,
  objectRoute,
  importRoute,
  viewsRoute,
  viewNewRoute,
  viewDetailRoute,
  viewEditRoute,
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
