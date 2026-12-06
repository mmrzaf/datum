import { useQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { api } from '../../lib/api'
import { useStatus } from '../../lib/hooks'
import { formatDateTime } from '../../lib/utils'
import { Button, Spinner } from '../ui'

import { Row } from './Row'

export function ModelSection(): React.ReactElement {
  const status = useStatus()
  const ai = status.data?.ai
  const [reindexing, setReindexing] = React.useState(false)
  const indexStatus = useQuery({
    queryKey: ['index-status'],
    queryFn: () => api.indexStatus(),
    refetchInterval: 15_000,
  })
  const search = (
    indexStatus.data as { search: { dirty: boolean; lastIndexedAt: string | null } } | undefined
  )?.search
  return (
    <div className="space-y-5">
      <section className="surface p-5 sm:p-6">
        <h2 className="text-lg font-semibold text-ink">Model</h2>
        <dl className="mt-2 divide-y divide-line">
          <Row label="Provider" value={ai?.provider ?? '—'} />
          <Row label="Model" value={ai?.model ?? 'Not configured'} mono />
          <Row label="Embedding model" value={ai?.embeddingModel ?? 'None'} mono />
          <Row
            label="Runs on"
            value={
              ai?.configured
                ? ai.location === 'local'
                  ? 'This machine'
                  : ai.location === 'network'
                    ? 'Another machine on the network'
                    : 'Unknown'
                : '—'
            }
          />
        </dl>
        <p className="mt-3 text-sm text-muted">
          {ai?.configured
            ? ai.location === 'local'
              ? 'Notes are sent only to this machine. Datum can’t check whether the endpoint passes them on.'
              : 'Notes and questions are sent to that address when Datum reads or answers.'
            : 'Datum works without a model for saving, searching and browsing. Set one up with environment variables to read notes and answer questions.'}
        </p>
      </section>
      <section className="surface p-5 sm:p-6">
        <h2 className="text-lg font-semibold text-ink">Search</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-line p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-ink">Search index</span>
              <Button
                size="sm"
                variant="ghost"
                disabled={reindexing}
                onClick={async () => {
                  setReindexing(true)
                  try {
                    const report = await api.reindex()
                    toast.success(`Reindexed ${report.indexed} items`)
                    void indexStatus.refetch()
                  } catch (error) {
                    toast.error(error instanceof Error ? error.message : String(error))
                  } finally {
                    setReindexing(false)
                  }
                }}
              >
                {reindexing ? (
                  <Spinner className="h-3.5 w-3.5" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                Rebuild
              </Button>
            </div>
            <p className="mt-1 text-sm text-muted">
              {search
                ? `${search.dirty ? 'Out of date' : 'Up to date'}${
                    search.lastIndexedAt ? ` · ${formatDateTime(search.lastIndexedAt)}` : ''
                  }`
                : 'Checking…'}
            </p>
          </div>
          <div className="rounded-lg border border-line p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-ink">Semantic search</span>
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  try {
                    await api.rebuildEmbeddings()
                    toast.success('Update started')
                  } catch (error) {
                    toast.error(error instanceof Error ? error.message : String(error))
                  }
                }}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Rebuild
              </Button>
            </div>
            <p className="mt-1 text-sm text-muted">
              {ai?.semanticSearchAvailable ? 'On' : 'Off. Needs an embedding model.'}
            </p>
          </div>
        </div>
      </section>
    </div>
  )
}
