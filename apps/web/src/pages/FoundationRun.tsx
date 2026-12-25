import { Link, useNavigate, useParams } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpenText,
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
import {
  SegmentRow,
  Stat,
  stageLabel,
  statusLabel,
  statusTone,
} from '../components/foundation/RunParts'
import { ClarificationPrompt } from '../components/notes/Clarification'
import { Badge, Button, PageHeader, Spinner } from '../components/ui'
import { queryClient } from '../lib/api'
import {
  queryKeys,
  useCancelFoundation,
  useFoundation,
  useReprocessFoundation,
  useResumeFoundation,
  useStatus,
} from '../lib/hooks'
import { cn, formatDate, formatDateTime, relativeTime } from '../lib/utils'

export function ImportPage(): React.ReactElement {
  const { id } = useParams({ from: '/imports/$id' })
  const run = useFoundation(id)
  const status = useStatus()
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
        <p className="text-2xl text-ink">This import could not be opened.</p>
        <p className="mt-2 text-sm text-muted">
          {run.error?.message ?? 'It may have been removed.'}
        </p>
        <Link to="/" className="mt-5 inline-flex text-sm text-accent hover:underline">
          Back to Talk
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
        back={
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs text-muted transition-colors hover:text-ink"
          >
            <ArrowLeft className="h-3 w-3" />
            Home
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
                  to="/imports/$id"
                  params={{ id: detail.previousRunId }}
                  className="text-accent hover:underline"
                >
                  Earlier reading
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
                      toast.message('Reading stopped', {
                        description: 'Finished sections are kept. Continue whenever you like.',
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
                          ? 'Saved. Waiting for a model to read it'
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
              <span className="text-xs text-faint">Finished sections are kept.</span>
            ) : null}
          </div>
        }
      />

      {detail.error || detail.status === 'waiting_model' ? (
        <div className="mb-8 border-l-2 border-warning bg-warning-soft/40 px-4 py-3">
          <p className="flex items-center gap-2 text-sm text-ink-soft">
            <AlertTriangle className="h-3.5 w-3.5 text-warning" />
            {detail.status === 'waiting_model'
              ? 'The model is out. The text is saved and nothing already read is lost.'
              : detail.error?.message}
          </p>
          {detail.status === 'waiting_model' ? (
            <p className="mt-1 pl-5 text-xs text-muted">
              {status.data?.ai.extractionAvailable ? (
                'Reading goes on by itself as soon as it is back.'
              ) : (
                <>
                  Set one up in{' '}
                  <Link to="/settings" className="text-accent hover:underline">
                    Settings
                  </Link>{' '}
                  to go on.
                </>
              )}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="grid gap-12 xl:grid-cols-[minmax(0,1fr)_318px] xl:gap-16">
        <div className="min-w-0">
          <section aria-labelledby="progress-heading" className="border-t border-line pt-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 id="progress-heading" className="section-title">
                  {active ? 'Reading' : 'Progress'}
                </h2>
                <p className="mt-1 text-sm text-ink-soft">{stageLabel(detail)}</p>
              </div>
              <span className="font-mono text-xs text-faint">{detail.progress.percent}%</span>
            </div>
            <div className="mt-3 h-px w-full bg-line" aria-hidden="true">
              <div
                className={cn(
                  'h-px bg-accent transition-[width] duration-700',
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
              <Stat label="Things" value={detail.stats.entities} />
              <Stat label="Connections" value={detail.stats.relations} />
              <Stat label="Facts" value={detail.stats.claims} />
            </div>
            {detail.stats.timeRange ? (
              <p className="mt-2 text-xs text-muted">
                Dates found run from {detail.stats.timeRange.from ?? 'unknown'} to{' '}
                {detail.stats.timeRange.to ?? 'unknown'}
                {detail.stats.timeRange.approximate ? ', partly approximate.' : '.'}
              </p>
            ) : null}
          </section>

          {detail.brief ? (
            <section className="mt-10" aria-labelledby="brief-heading">
              <div className="flex items-center gap-2 border-b border-line pb-2.5">
                <BookOpenText className="h-3.5 w-3.5 text-accent" />
                <h2 id="brief-heading" className="section-title">
                  Overview
                </h2>
              </div>
              <p className="mt-3 max-w-2xl text-sm leading-relaxed text-ink-soft">
                {detail.brief.overview}
              </p>
              {detail.brief.eras.length ? (
                <div className="mt-4 space-y-2">
                  {detail.brief.eras.map((era) => (
                    <div key={`${era.label}-${era.from ?? ''}`} className="flex gap-3 text-sm">
                      <span className="w-28 shrink-0 font-mono text-xs text-faint">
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
                <p className="mt-3 text-xs leading-relaxed text-muted">
                  <span className="text-faint">People and names:</span>{' '}
                  {detail.brief.recurringPeople.slice(0, 18).join(', ')}
                </p>
              ) : null}
              {detail.brief.themes.length ? (
                <p className="mt-1 text-xs leading-relaxed text-muted">
                  <span className="text-faint">Themes:</span> {detail.brief.themes.join(', ')}
                </p>
              ) : null}
              {detail.brief.cautions.length ? (
                <ul className="mt-3 space-y-1 border-l border-line pl-3 text-xs leading-relaxed text-muted">
                  {detail.brief.cautions.map((caution) => (
                    <li key={caution}>{caution}</li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}

          {detail.reconciliation?.synthesis ? (
            <section className="mt-10" aria-labelledby="synthesis-heading">
              <div className="flex items-center gap-2 border-b border-line pb-2.5">
                <Sparkles className="h-3.5 w-3.5 text-accent" />
                <h2 id="synthesis-heading" className="section-title">
                  Whole-document synthesis
                </h2>
              </div>
              <p className="mt-3 max-w-2xl text-sm leading-relaxed text-ink-soft">
                {detail.reconciliation.synthesis.summary}
              </p>
              <p className="mt-2 text-xs text-muted">
                {detail.reconciliation.synthesis.sections} sections ·{' '}
                {detail.reconciliation.synthesis.characters.toLocaleString()} characters
                {detail.reconciliation.synthesis.truncated
                  ? ' · outside the whole-document budget'
                  : ''}
              </p>
            </section>
          ) : null}

          {openQuestions.length ? (
            <section className="mt-10" aria-labelledby="questions-heading">
              <div className="flex items-center justify-between border-b border-line pb-2.5">
                <h2 id="questions-heading" className="section-title">
                  Questions
                </h2>
                <span className="text-xs text-faint">{openQuestions.length}</span>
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
                <h2 id="findings-heading" className="section-title">
                  Needs your review
                </h2>
                <Link to="/inbox" className="text-xs text-accent hover:underline">
                  Open inbox
                </Link>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-muted">
                Clear statements were added as they were read. Anything uncertain, reported by
                someone else or conflicting waits here for you.
              </p>
              <div className="mt-3 space-y-2">
                {detail.proposals.map((proposal) => (
                  <div key={proposal.id} className="border-b border-line py-3 last:border-b-0">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="text-sm text-ink-soft">
                        {proposal.summary || 'Findings from this text'}
                      </p>
                      <Badge tone={proposal.requiresReview ? 'accent' : 'success'}>
                        {proposal.status}
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs text-faint">
                      {proposal.entityCount} things · {proposal.relationCount} connections ·{' '}
                      {proposal.claimCount} facts · {relativeTime(proposal.createdAt)}
                    </p>
                    <Link
                      to="/inbox"
                      search={{ proposal: proposal.id }}
                      className="mt-2 inline-flex items-center gap-1 text-xs text-accent hover:underline"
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
              <h2 id="sections-heading" className="section-title">
                Sections
              </h2>
              <span className="text-xs text-faint">{detail.segments.length} sections</span>
            </div>
            <div className="mt-1">
              {detail.segments.map((segment) => (
                <SegmentRow key={segment.id} segment={segment} />
              ))}
            </div>
          </section>

          <section className="mt-10 border-t border-line pt-5" aria-labelledby="continue-heading">
            <h2 id="continue-heading" className="section-title">
              Add a note
            </h2>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
              A new note is saved alongside this text. The original stays as it was.
            </p>
            <div className="mt-3">
              <Composer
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
            <h2 id="source-heading" className="section-title">
              Original
            </h2>
            <p className="mt-3 max-h-40 overflow-hidden text-xs leading-relaxed text-muted">
              {detail.sourceExcerpt || 'The original is preserved.'}
            </p>
            <Link
              to="/objects/$id"
              params={{ id: detail.sourceId }}
              className="mt-3 inline-flex items-center gap-1.5 text-xs text-accent hover:underline"
            >
              Open the full text
              <ArrowRight className="h-3 w-3" />
            </Link>
          </section>

          <section aria-labelledby="recording-heading" className="border-t border-line pt-5">
            <h2 id="recording-heading" className="section-title">
              Recording
            </h2>
            <dl className="mt-3 space-y-2 text-xs">
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted">Stored</dt>
                <dd className="text-ink-soft">{formatDateTime(detail.createdAt)}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted">Sections</dt>
                <dd className="font-mono text-ink-soft">{detail.stats.segments}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted">Added automatically</dt>
                <dd className="text-ink-soft">
                  {detail.stats.autoApplied.entities +
                    detail.stats.autoApplied.relations +
                    detail.stats.autoApplied.claims}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted">Waiting for you</dt>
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
              <h2 id="reconciliation-heading" className="section-title">
                Cross-check
              </h2>
              <p className="mt-3 text-xs leading-relaxed text-muted">
                {detail.reconciliation.notes.join(' ')}
              </p>
              {detail.reconciliation.identityCandidates.length ? (
                <div className="mt-4 space-y-3">
                  {detail.reconciliation.identityCandidates.map((candidate) => (
                    <div key={candidate.entities.map((entity) => entity.id).join(':')}>
                      <p className="flex items-center gap-1.5 text-xs text-ink-soft">
                        <Users className="h-3 w-3 text-accent" />
                        {candidate.label}
                      </p>
                      <ul className="mt-1 space-y-0.5 pl-4">
                        {candidate.entities.map((entity) => (
                          <li key={entity.id} className="text-xs text-muted">
                            <Link
                              to="/objects/$id"
                              params={{ id: entity.id }}
                              className="hover:text-accent hover:underline"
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
              <h2 id="imported-heading" className="section-title">
                Things found
              </h2>
              <p className="mt-2 text-xs leading-relaxed text-faint">
                Open any identity to inspect evidence, correct a fact or remove it deliberately with
                its dependencies shown first.
              </p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {detail.importedEntities.map((entity) => (
                  <Link
                    key={entity.id}
                    to="/objects/$id"
                    params={{ id: entity.id }}
                    className="inline-flex items-center gap-1 rounded border border-line bg-panel-sunken px-2 py-1 text-xs text-ink-soft hover:border-accent"
                  >
                    <Layers className="h-2.5 w-2.5 text-faint" />
                    {entity.label}
                  </Link>
                ))}
              </div>
            </section>
          ) : null}

          {detail.status === 'completed' ? (
            <section className="border-t border-line pt-5" aria-labelledby="reread-heading">
              <h2 id="reread-heading" className="section-title">
                Read again
              </h2>
              <p className="mt-2 text-xs leading-relaxed text-muted">
                Reads the same text again with the current model. Nothing you corrected is
                overwritten; anything new waits for your review.
              </p>
              {confirmReprocess ? (
                <div className="mt-3 flex items-center gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={reprocess.isPending}
                    onClick={() =>
                      reprocess.mutate(detail.id, {
                        onSuccess: (created) => {
                          toast.message('Reading again', {
                            description: 'New findings will wait for your review.',
                          })
                          setConfirmReprocessId(null)
                          void navigate({ to: '/imports/$id', params: { id: created.id } })
                        },
                        onError: (error) => toast.error(error.message),
                      })
                    }
                  >
                    {reprocess.isPending ? <Spinner /> : <RotateCcw className="h-3.5 w-3.5" />}
                    Read again
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setConfirmReprocessId(null)}>
                    Cancel
                  </Button>
                </div>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  className="mt-2 px-0 text-accent"
                  onClick={() => setConfirmReprocessId(detail.id)}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Read again
                </Button>
              )}
            </section>
          ) : null}

          <p className="flex items-center gap-1.5 border-t border-line pt-4 text-xs text-faint">
            <Sparkles className="h-3 w-3" />
            {detail.model ?? 'model'}
          </p>
        </aside>
      </div>
    </div>
  )
}
