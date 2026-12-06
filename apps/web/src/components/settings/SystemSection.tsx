import type * as React from 'react'
import { useStatus } from '../../lib/hooks'

import { ProcessingPanel } from './ProcessingPanel'
import { Row } from './Row'

export function SystemSection(): React.ReactElement {
  const status = useStatus()
  const data = status.data
  return (
    <div className="space-y-5">
      <section className="surface p-5 sm:p-6">
        <h2 className="text-lg font-semibold text-ink">Status</h2>
        <dl className="mt-2 divide-y divide-line">
          <Row label="Version" value={data?.version ?? '—'} mono />
          <Row
            label="Database"
            value={
              data
                ? data.database.healthy
                  ? `Healthy · ${data.database.latencyMs} ms`
                  : 'Unreachable'
                : '—'
            }
          />
          <Row
            label="Running for"
            value={data ? `${Math.floor(data.uptimeSeconds / 60)} min` : '—'}
          />
          <Row label="Notes" value={data?.counts.sources ?? '—'} />
          <Row label="Things" value={data?.counts.entities ?? '—'} />
          <Row label="Connections" value={data?.counts.relations ?? '—'} />
          <Row label="Facts" value={data?.counts.assertions ?? '—'} />
          <Row
            label="Search"
            value={
              data
                ? `${data.search.indexedDocuments} indexed${data.search.fresh ? '' : ' · out of date'}`
                : '—'
            }
          />
          <Row
            label="Attachment storage"
            value={data ? (data.artifactStorage.writable ? 'Writable' : 'Not writable') : '—'}
          />
        </dl>
      </section>
      <ProcessingPanel />
    </div>
  )
}
