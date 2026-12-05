import type { FoundationRunDetail, FoundationRunSummary } from '@datum/contracts'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpenText,
  Check,
  Clock3,
  Layers,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Users,
} from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { Composer } from '../components/capture/Composer'
import { ClarificationPrompt } from '../components/trail/Trail'
import { Badge, Button, PageHeader, Spinner } from '../components/ui'
import { queryClient } from '../lib/api'
import {
  queryKeys,
  useCancelFoundation,
  useFoundation,
  useReprocessFoundation,
  useResumeFoundation,
} from '../lib/hooks'
import { cn, formatDate, formatDateTime, relativeTime } from '../lib/utils'

function statusLabel(run: FoundationRunSummary): string {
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

function statusTone(
  run: FoundationRunSummary,
): 'success' | 'warning' | 'danger' | 'neutral' | 'info' {
  if (run.status === 'completed') return 'success'
  if (run.status === 'failed') return 'danger'
  if (run.status === 'cancelled' || run.status === 'waiting_model') return 'warning'
  if (run.status === 'running' || run.status === 'queued') return 'info'
  return 'neutral'
}

function stageLabel(run: FoundationRunDetail): string {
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

function Stat({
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
      <dt className="eyebrow text-faint">{label}</dt>
      <dd className="mt-1 font-mono text-[17px] text-ink">{value}</dd>
      {detail ? <p className="mt-0.5 text-[10.5px] leading-relaxed text-muted">{detail}</p> : null}
    </div>
  )
}

function SegmentRow({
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
                  ? 'bg-brass animate-pulse'
                  : 'bg-faint',
          )}
        />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="font-mono text-[10px] text-faint">
              {String(segment.ordinal).padStart(2, '0')}
            </span>
            <span className="truncate text-[12.5px] text-ink-soft">
              {segment.heading || segment.summary?.slice(0, 90) || 'Untitled section'}
            </span>
            <span className="text-[10px] text-faint">
              {segment.characters.toLocaleString()} characters
            </span>
          </span>
          {segment.summary ? (
            <span className="mt-1 line-clamp-2 block text-[11.5px] leading-relaxed text-muted">
              {segment.summary}
            </span>
          ) : null}
          {segment.error ? (
            <span className="mt-1 block text-[11px] text-danger">{segment.error.message}</span>
          ) : null}
        </span>
        <span className="shrink-0 text-[10px] text-faint">{segment.status}</span>
      </summary>
      <div className="ml-[18px] mt-2 border-l border-line pl-3 text-[11px] leading-relaxed text-muted">
        <p>
          Characters {segment.start.toLocaleString()}–{segment.end.toLocaleString()} of the
          original. {segment.completedAt ? `Finished ${relativeTime(segment.completedAt)}.` : null}
        </p>
        {segment.summary ? <p className="mt-1 text-ink-soft">{segment.summary}</p> : null}
      </div>
    </details>
  )
}

export function FoundationRunPage(): React.ReactElement {
  const { id } = useParams({ from: '/foundation/$id' })
  const run = useFoundation(id)
  const cancel = useCancelFoundation()
  const resume = useResumeFoundation()
  const reprocess = useReprocessFoundation()
  const navigate = useNavigate()
  const [confirmReprocessId, setConfirmReprocessId] = React.useState<string | null>(null)

  if (run.isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner className="h-5 w-5" />
      </div>
    )
  }
  if (run.isError || !run.data) {
    return (
      <div className="mx-auto max-w-xl py-16 text-center">
        <p className="display text-[24px] text-ink">This narrative could not be opened.</p>
        <p className="mt-2 text-[13px] text-muted">
          {run.error?.message ?? 'It may have been removed.'}
        </p>
        <Link to="/foundation" className="mt-5 inline-flex text-[12px] text-brass hover:underline">
          Back to Foundation
        </Link>
      </div>
    )
  }
  const detail = run.data
  const openQuestions = detail.clarifications.filter((item) => item.status === 'open')
  const reviewTotal =
    detail.stats.review.entities + detail.stats.review.relations + detail.stats.review.claims
  const active = detail.status === 'running' || detail.status === 'queued'
  const confirmReprocess = confirmReprocessId === detail.id
  const canResume =
    detail.status === 'failed' || detail.status === 'cancelled' || detail.status === 'waiting_model'

  return (
    <div className="mx-auto w-full max-w-[1180px]">
      <PageHeader
        eyebrow="Foundation"
        back={
          <Link
            to="/foundation"
            className="inline-flex items-center gap-1.5 text-[11px] text-muted transition-colors hover:text-ink"
          >
            <ArrowLeft className="h-3 w-3" />
            All narratives
          </Link>
        }
        title={detail.title}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Badge tone={statusTone(detail)}>{statusLabel(detail)}</Badge>
            <span>
              {detail.progress.completed} of {detail.progress.total} sections
            </span>
            <span>·</span>
            <span>{formatDate(detail.createdAt)}</span>
            {detail.previousRunId ? (
              <>
                <span>·</span>
                <Link
                  to="/foundation/$id"
                  params={{ id: detail.previousRunId }}
                  className="text-brass hover:underline"
                >
                  Previous reading
                </Link>
              </>
            ) : null}
          </span>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {active ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={cancel.isPending}
                onClick={() =>
                  cancel.mutate(detail.id, {
                    onSuccess: () =>
                      toast.message('Reading cancelled', {
                        description: 'Completed sections are preserved. Resume whenever you want.',
                      }),
                    onError: (error) => toast.error(error.message),
                  })
                }
              >
                {cancel.isPending ? <Spinner /> : <Pause className="h-3.5 w-3.5" />}
                Cancel
              </Button>
            ) : canResume ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={resume.isPending}
                onClick={() =>
                  resume.mutate(detail.id, {
                    onSuccess: (updated) =>
                      toast.message(
                        updated.status === 'waiting_model'
                          ? 'The narrative is stored and still waiting for a model'
                          : 'Reading resumed',
                      ),
                    onError: (error) => toast.error(error.message),
                  })
                }
              >
                {resume.isPending ? <Spinner /> : <Play className="h-3.5 w-3.5" />}
                {detail.status === 'waiting_model' ? 'Try again' : 'Resume'}
              </Button>
            ) : null}
            {detail.status !== 'completed' && detail.progress.completed > 0 ? (
              <span className="text-[10.5px] text-faint">Your completed work is safe.</span>
            ) : null}
          </div>
        }
      />

      {detail.error ? (
        <div className="mb-8 border-l-2 border-warning bg-warning-soft/40 px-4 py-3">
          <p className="flex items-center gap-2 text-[12.5px] text-ink-soft">
            <AlertTriangle className="h-3.5 w-3.5 text-warning" />
            {detail.error.message}
          </p>
          {detail.status === 'waiting_model' ? (
            <p className="mt-1 pl-5 text-[11.5px] text-muted">
              The original is safe. Configure a model endpoint in{' '}
              <Link to="/settings" className="text-brass hover:underline">
                Settings
              </Link>{' '}
              and resume; nothing already read is lost.
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="grid gap-12 xl:grid-cols-[minmax(0,1fr)_318px] xl:gap-16">
        <div className="min-w-0">
          <section aria-labelledby="progress-heading" className="border-t border-line pt-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 id="progress-heading" className="eyebrow">
                  {active ? 'Reading' : 'Progress'}
                </h2>
                <p className="mt-1 text-[12.5px] text-ink-soft">{stageLabel(detail)}</p>
              </div>
              <span className="font-mono text-[11px] text-faint">{detail.progress.percent}%</span>
            </div>
            <div className="mt-3 h-px w-full bg-line" aria-hidden="true">
              <div
                className={cn(
                  'h-px bg-brass transition-[width] duration-700',
                  active && 'animate-pulse',
                )}
                style={{ width: `${detail.progress.percent}%` }}
              />
            </div>
            <div className="mt-4 grid grid-cols-2 gap-x-8 sm:grid-cols-4">
              <Stat
                label="Sections"
                value={`${detail.progress.completed}/${detail.progress.total}`}
              />
              <Stat label="Identities" value={detail.stats.entities} />
              <Stat label="Relations" value={detail.stats.relations} />
              <Stat label="Claims" value={detail.stats.claims} />
            </div>
            {detail.stats.timeRange ? (
              <p className="mt-2 text-[11px] text-muted">
                Explicit or inferred chronology spans {detail.stats.timeRange.from ?? 'unknown'} to{' '}
                {detail.stats.timeRange.to ?? 'unknown'}
                {detail.stats.timeRange.approximate ? ', partly approximate.' : '.'}
              </p>
            ) : null}
          </section>

          {detail.brief ? (
            <section className="mt-10" aria-labelledby="brief-heading">
              <div className="flex items-center gap-2 border-b border-line pb-2.5">
                <BookOpenText className="h-3.5 w-3.5 text-brass" />
                <h2 id="brief-heading" className="eyebrow">
                  Reading brief
                </h2>
              </div>
              <p className="mt-3 max-w-2xl text-[13.5px] leading-relaxed text-ink-soft">
                {detail.brief.overview}
              </p>
              {detail.brief.eras.length ? (
                <div className="mt-4 space-y-2">
                  {detail.brief.eras.map((era) => (
                    <div key={`${era.label}-${era.from ?? ''}`} className="flex gap-3 text-[12px]">
                      <span className="w-28 shrink-0 font-mono text-[10px] text-faint">
                        {[era.from, era.to].filter(Boolean).join('–') || 'undated'}
                      </span>
                      <span className="text-muted">
                        <span className="font-medium text-ink-soft">{era.label}</span> —{' '}
                        {era.summary}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
              {detail.brief.recurringPeople.length ? (
                <p className="mt-3 text-[11.5px] leading-relaxed text-muted">
                  <span className="text-faint">Recurring names:</span>{' '}
                  {detail.brief.recurringPeople.slice(0, 18).join(', ')}
                </p>
              ) : null}
              {detail.brief.themes.length ? (
                <p className="mt-1 text-[11.5px] leading-relaxed text-muted">
                  <span className="text-faint">Themes:</span> {detail.brief.themes.join(', ')}
                </p>
              ) : null}
              {detail.brief.cautions.length ? (
                <ul className="mt-3 space-y-1 border-l border-line pl-3 text-[11px] leading-relaxed text-muted">
                  {detail.brief.cautions.map((caution) => (
                    <li key={caution}>{caution}</li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}

          {openQuestions.length ? (
            <section className="mt-10" aria-labelledby="questions-heading">
              <div className="flex items-center justify-between border-b border-line pb-2.5">
                <h2 id="questions-heading" className="eyebrow">
                  Questions that matter
                </h2>
                <span className="text-[10.5px] text-faint">{openQuestions.length}</span>
              </div>
              <div className="mt-3 space-y-2">
                {openQuestions.map((question) => (
                  <ClarificationPrompt
                    key={question.id}
                    clarification={question}
                    onAnswered={() =>
                      void queryClient.invalidateQueries({ queryKey: queryKeys.foundation(id) })
                    }
                  />
                ))}
              </div>
            </section>
          ) : null}

          {detail.proposals.length || reviewTotal ? (
            <section className="mt-10" aria-labelledby="findings-heading">
              <div className="flex items-center justify-between border-b border-line pb-2.5">
                <h2 id="findings-heading" className="eyebrow">
                  Findings that need judgment
                </h2>
                <Link to="/review" className="text-[11px] text-brass hover:underline">
                  Open Decisions
                </Link>
              </div>
              <p className="mt-3 text-[12px] leading-relaxed text-muted">
                Safe, owner-stated material was recorded as it was read. Reported, inferred,
                historical-as-uncertain or conflicting material waits here. Nothing below is current
                merely because it appears in an old narrative.
              </p>
              <div className="mt-3 space-y-2">
                {detail.proposals.map((proposal) => (
                  <div key={proposal.id} className="border-b border-line py-3 last:border-b-0">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="text-[12.5px] text-ink-soft">
                        {proposal.summary || 'A consolidated review of this narrative'}
                      </p>
                      <Badge tone={proposal.requiresReview ? 'brass' : 'success'}>
                        {proposal.status}
                      </Badge>
                    </div>
                    <p className="mt-1 text-[10.5px] text-faint">
                      {proposal.entityCount} identities · {proposal.relationCount} relations ·{' '}
                      {proposal.claimCount} claims · {relativeTime(proposal.createdAt)}
                    </p>
                    <Link
                      to="/review"
                      search={{ proposal: proposal.id }}
                      className="mt-2 inline-flex items-center gap-1 text-[11px] text-brass hover:underline"
                    >
                      Review this part
                      <ArrowRight className="h-3 w-3" />
                    </Link>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          <section className="mt-10" aria-labelledby="sections-heading">
            <div className="flex items-center justify-between border-b border-line pb-2.5">
              <h2 id="sections-heading" className="eyebrow">
                Section ledger
              </h2>
              <span className="text-[10.5px] text-faint">{detail.segments.length} sections</span>
            </div>
            <div className="mt-1">
              {detail.segments.map((segment) => (
                <SegmentRow key={segment.id} segment={segment} />
              ))}
            </div>
          </section>

          <section className="mt-10 border-t border-line pt-5" aria-labelledby="continue-heading">
            <h2 id="continue-heading" className="eyebrow">
              Continue this history
            </h2>
            <p className="mt-2 max-w-2xl text-[12px] leading-relaxed text-muted">
              A later note is stored as a new observation in the same thread. It never rewrites the
              narrative or the earlier reading.
            </p>
            <div className="mt-3">
              <Composer
                compact
                contextObject={{ id: detail.sourceId, label: detail.title }}
                threadId={detail.threadId}
                onSaved={() => {
                  void queryClient.invalidateQueries({ queryKey: queryKeys.foundation(id) })
                  void queryClient.invalidateQueries({ queryKey: queryKeys.foundations })
                }}
              />
            </div>
          </section>
        </div>

        <aside className="space-y-8 border-t border-line pt-6 xl:border-t-0 xl:pt-1">
          <section aria-labelledby="source-heading">
            <h2 id="source-heading" className="eyebrow">
              Original
            </h2>
            <p className="mt-3 max-h-40 overflow-hidden text-[11.5px] leading-relaxed text-muted">
              {detail.sourceExcerpt || 'The original is preserved.'}
            </p>
            <Link
              to="/objects/$id"
              params={{ id: detail.sourceId }}
              className="mt-3 inline-flex items-center gap-1.5 text-[11px] text-brass hover:underline"
            >
              Open the full original
              <ArrowRight className="h-3 w-3" />
            </Link>
          </section>

          <section aria-labelledby="recording-heading" className="border-t border-line pt-5">
            <h2 id="recording-heading" className="eyebrow">
              Recording
            </h2>
            <dl className="mt-3 space-y-2 text-[11px]">
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted">Stored</dt>
                <dd className="text-ink-soft">{formatDateTime(detail.createdAt)}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted">Segments</dt>
                <dd className="font-mono text-ink-soft">{detail.stats.segments}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted">Auto-recorded</dt>
                <dd className="text-ink-soft">
                  {detail.stats.autoApplied.entities +
                    detail.stats.autoApplied.relations +
                    detail.stats.autoApplied.claims}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted">Awaiting you</dt>
                <dd className="text-ink-soft">{reviewTotal}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted">Questions</dt>
                <dd className="text-ink-soft">{openQuestions.length}</dd>
              </div>
            </dl>
          </section>

          {detail.reconciliation ? (
            <section aria-labelledby="reconciliation-heading" className="border-t border-line pt-5">
              <h2 id="reconciliation-heading" className="eyebrow">
                Whole-narrative check
              </h2>
              <p className="mt-3 text-[11.5px] leading-relaxed text-muted">
                {detail.reconciliation.notes.join(' ')}
              </p>
              {detail.reconciliation.identityCandidates.length ? (
                <div className="mt-4 space-y-3">
                  {detail.reconciliation.identityCandidates.map((candidate) => (
                    <div key={candidate.entities.map((entity) => entity.id).join(':')}>
                      <p className="flex items-center gap-1.5 text-[11.5px] text-ink-soft">
                        <Users className="h-3 w-3 text-brass" />
                        {candidate.label}
                      </p>
                      <ul className="mt-1 space-y-0.5 pl-4">
                        {candidate.entities.map((entity) => (
                          <li key={entity.id} className="text-[10.5px] text-muted">
                            <Link
                              to="/objects/$id"
                              params={{ id: entity.id }}
                              className="hover:text-brass hover:underline"
                            >
                              {entity.label}
                            </Link>{' '}
                            {entity.typeLabels.length ? `(${entity.typeLabels.join(', ')})` : ''}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              ) : null}
            </section>
          ) : null}

          {detail.importedEntities.length ? (
            <section aria-labelledby="imported-heading" className="border-t border-line pt-5">
              <h2 id="imported-heading" className="eyebrow">
                Linked identities
              </h2>
              <p className="mt-2 text-[10.5px] leading-relaxed text-faint">
                Open any identity to inspect evidence, correct a claim or remove it deliberately
                with its dependencies shown first.
              </p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {detail.importedEntities.map((entity) => (
                  <Link
                    key={entity.id}
                    to="/objects/$id"
                    params={{ id: entity.id }}
                    className="inline-flex items-center gap-1 rounded border border-line bg-panel-sunken px-2 py-1 text-[10.5px] text-ink-soft hover:border-brass"
                  >
                    <Layers className="h-2.5 w-2.5 text-faint" />
                    {entity.label}
                  </Link>
                ))}
              </div>
            </section>
          ) : null}

          {detail.status !== 'completed' ? (
            <section className="border-t border-line pt-5" aria-labelledby="safety-heading">
              <h2 id="safety-heading" className="eyebrow">
                Durable by design
              </h2>
              <ul className="mt-3 space-y-2 text-[11px] leading-relaxed text-muted">
                <li className="flex gap-2">
                  <Check className="mt-0.5 h-3 w-3 shrink-0 text-success" />
                  The original was committed before the first model call.
                </li>
                <li className="flex gap-2">
                  <Check className="mt-0.5 h-3 w-3 shrink-0 text-success" />
                  Completed sections remain after a failure, cancellation or restart.
                </li>
                <li className="flex gap-2">
                  <Clock3 className="mt-0.5 h-3 w-3 shrink-0 text-brass" />
                  Processing is bounded and resumable; it is not an autonomous background agent.
                </li>
              </ul>
            </section>
          ) : (
            <section className="border-t border-line pt-5" aria-labelledby="reread-heading">
              <h2 id="reread-heading" className="eyebrow">
                Re-read
              </h2>
              <p className="mt-2 text-[11px] leading-relaxed text-muted">
                A re-read uses the same original with the current ontology and model. It is
                review-only: existing corrections are not overwritten and new findings wait for you.
              </p>
              {confirmReprocess ? (
                <div className="mt-3 flex items-center gap-2">
                  <Button
                    variant="brass"
                    size="sm"
                    disabled={reprocess.isPending}
                    onClick={() =>
                      reprocess.mutate(detail.id, {
                        onSuccess: (created) => {
                          toast.message('Re-reading started', {
                            description: 'It will produce review-only findings.',
                          })
                          setConfirmReprocessId(null)
                          void navigate({ to: '/foundation/$id', params: { id: created.id } })
                        },
                        onError: (error) => toast.error(error.message),
                      })
                    }
                  >
                    {reprocess.isPending ? <Spinner /> : <RotateCcw className="h-3.5 w-3.5" />}
                    Start re-read
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setConfirmReprocessId(null)}>
                    Cancel
                  </Button>
                </div>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  className="mt-2 px-0 text-brass"
                  onClick={() => setConfirmReprocessId(detail.id)}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Re-read for review
                </Button>
              )}
            </section>
          )}

          <p className="flex items-center gap-1.5 border-t border-line pt-4 text-[10px] uppercase tracking-[0.14em] text-faint">
            <Sparkles className="h-3 w-3" />
            {detail.model ?? 'model'}
          </p>
        </aside>
      </div>
    </div>
  )
}
