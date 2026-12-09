import type * as React from 'react'
import { toast } from 'sonner'
import { useCancelJob, useJobs, useRetryJob } from '../../lib/hooks'

export const JOB_LABELS: Record<string, string> = {
  'interpret.source': 'Reading a note',
  'foundation.run': 'Reading a long text',
  'embeddings.refresh': 'Updating semantic search',
  understand: 'Looking for connections across notes',
}

export function ProcessingPanel(): React.ReactElement {
  const jobs = useJobs()
  const retry = useRetryJob()
  const cancel = useCancelJob()
  const active = (jobs.data?.jobs ?? []).filter((job) => job.status !== 'succeeded').slice(0, 6)
  return (
    <div className="surface p-4">
      <div className="flex items-center justify-between">
        <div className="section-title">Background work</div>
        <span className="text-xs text-muted">
          {active.length ? `${active.length} open` : 'Nothing running'}
        </span>
      </div>
      {active.length ? (
        <ul className="mt-2 space-y-2">
          {active.map((job) => (
            <li key={job.id} className="border-t border-line pt-2 first:border-0 first:pt-0">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-xs text-ink-soft">
                    {JOB_LABELS[job.kind] ?? job.kind}
                  </div>
                  <div className="mt-0.5 text-xs text-faint">
                    {job.status} · attempt {job.attempts}/{job.maxAttempts}
                  </div>
                </div>
                {job.status === 'failed' || job.status === 'cancelled' ? (
                  <button
                    type="button"
                    className="text-xs text-accent hover:underline"
                    disabled={retry.isPending}
                    onClick={() =>
                      retry.mutate(job.id, { onError: (error) => toast.error(error.message) })
                    }
                  >
                    Retry
                  </button>
                ) : null}
                {job.status === 'queued' || job.status === 'running' ? (
                  <button
                    type="button"
                    className="text-xs text-faint hover:text-danger"
                    disabled={cancel.isPending}
                    onClick={() =>
                      cancel.mutate(job.id, { onError: (error) => toast.error(error.message) })
                    }
                  >
                    Cancel
                  </button>
                ) : null}
              </div>
              {job.errorMessage ? (
                <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-danger">
                  {job.errorMessage}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-muted">No queued, running or failed work.</p>
      )}
    </div>
  )
}
