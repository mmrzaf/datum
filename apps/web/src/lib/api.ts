import { createBrowserClient, DatumApiError } from '@datum/sdk'
import { QueryClient } from '@tanstack/react-query'

export const api = createBrowserClient()
export { DatumApiError }

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => {
        if (error instanceof DatumApiError && error.status < 500) return false
        return failureCount < 2
      },
    },
    mutations: {
      retry: false,
    },
  },
})

export function invalidateKnowledge(client: QueryClient = queryClient): void {
  for (const key of [
    'browse',
    'status',
    'brief',
    'dossier',
    'possible-connections',
    'provenance',
    'review',
    'finance',
    'commitments',
    'tasks',
    'search',
    'object',
    'objects',
    'proposals',
    'views',
    'graph',
    'timeline',
    'merges',
    'sources',
    'trail',
    'conversation',
    'portrait',
    'clarifications',
    'foundations',
    'foundation',
  ]) {
    void client.invalidateQueries({ queryKey: [key] })
  }
}

export function invalidateObject(id: string, client: QueryClient = queryClient): void {
  void client.invalidateQueries({ queryKey: ['object', id] })
  invalidateKnowledge(client)
}
