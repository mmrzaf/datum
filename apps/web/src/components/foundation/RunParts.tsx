import type { FoundationRunDetail, FoundationRunSummary } from '@datum/contracts'
import type * as React from 'react'
import { cn, relativeTime } from '../../lib/utils'

export function statusLabel(run: FoundationRunSummary): string {
  switch (run.status) {
    case 'queued':
      return 'Queued'
    case 'running':
      return run.stage === 'reconciling' ? 'Reconciling the whole narrative' : 'Reading'
    case 'waiting_model':
      return 'Waiting for a model'
    case 'completed':
      return 'Reading complete'
    case 'failed':
      return 'Paused after an error'
    case 'cancelled':
      return 'Cancelled'
    default:
      return run.status
  }
}

export function statusTone(
  run: FoundationRunSummary,
): 'success' | 'warning' | 'danger' | 'neutral' | 'info' {
  if (run.status === 'completed') return 'success'
  if (run.status === 'failed') return 'danger'
  if (run.status === 'cancelled' || run.status === 'waiting_model') return 'warning'
  if (run.status === 'running' || run.status === 'queued') return 'info'
  return 'neutral'
}

export function stageLabel(run: FoundationRunDetail): string {
  switch (run.stage) {
    case 'queued':
      return 'Waiting to begin'
    case 'briefing':
      return 'Orienting to the whole narrative'
    case 'reading':
      return `Reading section ${Math.min(run.progress.completed + 1, run.progress.total)} of ${run.progress.total}`
    case 'reconciling':
      return 'Reconciling names, time and disagreements'
    case 'completed':
      return 'Complete'
    case 'failed':
      return 'Paused'
    case 'cancelled':
      return 'Cancelled'
    default:
      return run.stage
  }
}

export function Stat({
  label,
  value,
  detail,
}: {
  label: string
  value: React.ReactNode
  detail?: string
}): React.ReactElement {
  return (
    <div className="border-t border-line py-3">
      <dt className="section-title text-faint">{label}</dt>
      <dd className="mt-1 font-mono text-lg text-ink">{value}</dd>
      {detail ? <p className="mt-0.5 text-xs leading-relaxed text-muted">{detail}</p> : null}
    </div>
  )
}

export function SegmentRow({
  segment,
}: {
  segment: FoundationRunDetail['segments'][number]
}): React.ReactElement {
  const failed = segment.status === 'failed' || segment.status === 'cancelled'
  return (
    <details className="group border-b border-line py-3 last:border-b-0">
      <summary className="flex cursor-pointer list-none items-start gap-3 outline-none [&::-webkit-details-marker]:hidden">
        <span
          className={cn(
            'mt-1 h-1.5 w-1.5 shrink-0 rounded-full',
            segment.status === 'completed'
              ? 'bg-success'
              : failed
                ? 'bg-danger'
                : segment.status === 'extracting'
                  ? 'bg-accent animate-pulse'
                  : 'bg-faint',
          )}
        />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="font-mono text-xs text-faint">
              {String(segment.ordinal).padStart(2, '0')}
            </span>
            <span className="truncate text-sm text-ink-soft">
              {segment.heading || segment.summary?.slice(0, 90) || 'Untitled section'}
            </span>
            <span className="text-xs text-faint">
              {segment.characters.toLocaleString()} characters
            </span>
          </span>
          {segment.summary ? (
            <span className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted">
              {segment.summary}
            </span>
          ) : null}
          {segment.error ? (
            <span className="mt-1 block text-xs text-danger">{segment.error.message}</span>
          ) : null}
        </span>
        <span className="shrink-0 text-xs text-faint">{segment.status}</span>
      </summary>
      <div className="ml-[18px] mt-2 border-l border-line pl-3 text-xs leading-relaxed text-muted">
        <p>
          Characters {segment.start.toLocaleString()}–{segment.end.toLocaleString()} of the
          original. {segment.completedAt ? `Finished ${relativeTime(segment.completedAt)}.` : null}
        </p>
        {segment.summary ? <p className="mt-1 text-ink-soft">{segment.summary}</p> : null}
      </div>
    </details>
  )
}
