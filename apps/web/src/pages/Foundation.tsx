import type { FoundationRunSummary } from '@datum/contracts'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { ArrowRight, BookOpenText, FileText, Sparkles } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { Badge, Button, PageHeader, Spinner } from '../components/ui'
import { queryClient } from '../lib/api'
import { foundationDraftKeys, readDraft, removeDraft, writeDraft } from '../lib/drafts'
import {
  queryKeys,
  useFoundations,
  useObject,
  useSession,
  useStartFoundation,
  useStatus,
} from '../lib/hooks'
import { cn, modelStatus, newIdempotencyKey, relativeTime } from '../lib/utils'

const MAX_CHARACTERS = 1_000_000

function statusLabel(run: FoundationRunSummary): string {
  switch (run.status) {
    case 'queued':
      return 'Queued'
    case 'running':
      return run.stage === 'reconciling' ? 'Reconciling' : 'Reading'
    case 'waiting_model':
      return 'Waiting for model'
    case 'completed':
      return 'Read'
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
  if (run.status === 'running') return 'info'
  return 'neutral'
}

function ProgressBar({ percent, className }: { percent: number; className?: string }) {
  return (
    <div className={cn('h-px w-full bg-line', className)} aria-hidden="true">
      <div
        className="h-px bg-brass transition-[width] duration-700"
        style={{ width: `${Math.max(0, Math.min(100, percent))}%` }}
      />
    </div>
  )
}

function RunRow({ run }: { run: FoundationRunSummary }): React.ReactElement {
  return (
    <Link
      to="/foundation/$id"
      params={{ id: run.id }}
      className="group block border-b border-line py-4 transition-colors last:border-b-0 hover:bg-panel-sunken/40"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="flex min-w-0 items-baseline gap-2.5">
          <h3 className="truncate text-[14px] font-medium text-ink group-hover:text-accent">
            {run.title}
          </h3>
          <Badge tone={statusTone(run)}>{statusLabel(run)}</Badge>
        </div>
        <span className="text-[10.5px] text-faint">{relativeTime(run.createdAt)}</span>
      </div>
      <p className="mt-1 line-clamp-1 max-w-3xl text-[12px] leading-relaxed text-muted">
        {run.sourceExcerpt || 'The original narrative is preserved.'}
      </p>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-faint">
        <span>
          {run.progress.completed} of {run.progress.total} sections
        </span>
        <span>·</span>
        <span>{run.stats.entities} identities</span>
        <span>·</span>
        <span>{run.stats.claims} claims recognised</span>
        {run.stats.questions ? (
          <span className="text-brass">· {run.stats.questions} open questions</span>
        ) : null}
        {run.stats.review.claims + run.stats.review.relations + run.stats.review.entities ? (
          <span className="text-brass">
            · {run.stats.review.claims + run.stats.review.relations + run.stats.review.entities}{' '}
            awaiting judgment
          </span>
        ) : null}
        {run.status === 'waiting_model' ? (
          <span className="text-warning">· stored, not yet read</span>
        ) : null}
      </div>
      <ProgressBar percent={run.progress.percent} className="mt-3" />
    </Link>
  )
}

export function FoundationPage(): React.ReactElement {
  const session = useSession()
  const status = useStatus()
  const runs = useFoundations()
  const start = useStartFoundation()
  const navigate = useNavigate()
  const search = useSearch({ from: '/foundation' })
  const contextObject = useObject(search.context ?? '')
  const focus = search.context && contextObject.data ? contextObject.data.object : null
  const [title, setTitle] = React.useState(() => readDraft(foundationDraftKeys.title))
  const [text, setText] = React.useState(() => readDraft(foundationDraftKeys.text))
  const [importedName, setImportedName] = React.useState<string | null>(null)
  const fileRef = React.useRef<HTMLInputElement>(null)

  React.useEffect(() => {
    const timer = setTimeout(() => {
      writeDraft(foundationDraftKeys.text, text)
      writeDraft(foundationDraftKeys.title, title)
    }, 250)
    return () => clearTimeout(timer)
  }, [text, title])

  const model = modelStatus(status.data?.ai)
  const characterCount = text.length
  const canSubmit = !!text.trim() && characterCount <= MAX_CHARACTERS && !start.isPending

  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    if (!canSubmit) return
    start.mutate(
      {
        idempotencyKey: newIdempotencyKey(),
        body: {
          text,
          ...(title.trim() ? { title: title.trim() } : {}),
          ...(search.context ? { contextObjectIds: [search.context] } : {}),
          clientTimezone:
            session.data?.user?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
      },
      {
        onSuccess: (response) => {
          removeDraft(foundationDraftKeys.text)
          removeDraft(foundationDraftKeys.title)
          setText('')
          setTitle('')
          setImportedName(null)
          void queryClient.invalidateQueries({ queryKey: queryKeys.foundations })
          void navigate({ to: '/foundation/$id', params: { id: response.runId } })
        },
        onError: (error) => {
          toast.error('The narrative was not started', {
            description: error.message,
            duration: 9_000,
          })
        },
      },
    )
  }

  const importFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const content = await file.text()
      if (Array.from(content).length > MAX_CHARACTERS) {
        toast.error('That file is too large for one reading', {
          description: 'Split it into two related narratives under one million characters each.',
        })
        return
      }
      setText((current) => (current.trim() ? `${current.trim()}\n\n${content}` : content))
      setImportedName(file.name)
      if (!title.trim()) setTitle(file.name.replace(/\.[^.]+$/, ''))
    } catch (error) {
      toast.error('The file could not be read', {
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return (
    <div className="mx-auto w-full max-w-[1180px]">
      <PageHeader
        eyebrow="Foundation"
        title={
          <>
            Bring what you <span className="text-brass">already know</span>.
          </>
        }
        description="You do not have to start from an empty record. Put down years of history, a biography, journals, notes or the context around one person, project or period. Datum keeps the original first, then reads it in bounded sections."
      />

      <div className="grid gap-12 xl:grid-cols-[minmax(0,1fr)_304px] xl:gap-16">
        <div className="min-w-0">
          <form onSubmit={submit} className="relative border border-line bg-panel-raised">
            {focus ? (
              <div className="flex items-center gap-2 border-b border-line bg-brass-soft/30 px-5 py-2 text-[11px] text-muted">
                <BookOpenText className="h-3 w-3 text-brass" />
                <span>Adding context to</span>
                <Link
                  to="/objects/$id"
                  params={{ id: focus.id }}
                  className="font-medium text-ink hover:text-brass"
                >
                  {focus.label}
                </Link>
              </div>
            ) : null}
            <div className="border-b border-line px-5 py-4">
              <label htmlFor="foundation-title" className="eyebrow block">
                A name for this narrative
              </label>
              <input
                id="foundation-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                maxLength={300}
                placeholder="My life so far, the years in Berlin, the Azinforge story…"
                className="mt-2 w-full bg-transparent text-[17px] text-ink outline-none placeholder:text-faint"
              />
            </div>
            <textarea
              value={text}
              onChange={(event) => setText(event.target.value)}
              aria-label="Narrative"
              placeholder="Write freely, or paste something you already have. Names, places, dates, contradictions and gaps are all useful. You do not need sections, categories or a particular order."
              className="block min-h-[320px] w-full resize-y bg-transparent px-5 py-5 text-[15.5px] leading-[1.75] text-ink outline-none placeholder:text-faint sm:min-h-[380px] sm:text-[16px]"
            />
            <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-2.5">
              <input
                ref={fileRef}
                type="file"
                accept=".txt,.md,.markdown,.csv,.json,text/plain,text/markdown"
                className="hidden"
                onChange={importFile}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => fileRef.current?.click()}
                className="text-muted"
              >
                <FileText className="h-3.5 w-3.5" />
                Import a text file
              </Button>
              {importedName ? (
                <span className="truncate text-[11px] text-faint">Added {importedName}</span>
              ) : null}
              <span className="ml-auto font-mono text-[10px] text-faint">
                {characterCount.toLocaleString()} / {MAX_CHARACTERS.toLocaleString()}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-panel-sunken/45 px-4 py-3">
              <span className="flex items-center gap-2 text-[10.5px] text-faint">
                <span
                  className={cn(
                    'h-1 w-1 rounded-full',
                    model.tone === 'success'
                      ? 'bg-success'
                      : model.tone === 'warning'
                        ? 'bg-warning'
                        : 'bg-faint',
                  )}
                />
                {model.state === 'ready'
                  ? `Stored first · ${model.text} in the background`
                  : model.state === 'offline'
                    ? 'Stored now · the model endpoint is offline; reading waits'
                    : model.state === 'checking'
                      ? 'Stored now · checking the model endpoint'
                      : 'Stored now · reading waits until a model is configured'}
              </span>
              <Button type="submit" variant="primary" disabled={!canSubmit}>
                {start.isPending ? (
                  <Spinner className="border-accent-ink/40 border-t-accent-ink" />
                ) : null}
                Begin reading
                {!start.isPending ? <ArrowRight className="h-3.5 w-3.5" /> : null}
              </Button>
            </div>
          </form>
          <p className="mt-3 max-w-2xl text-[11.5px] leading-relaxed text-muted">
            You can leave immediately. The source is committed before any model is called, and
            closing this page does not stop the durable reading. Questions are rare and never block
            the original.
          </p>

          <section className="mt-12" aria-labelledby="narratives-heading">
            <div className="flex items-end justify-between gap-3 border-b border-line pb-2.5">
              <div>
                <h2 id="narratives-heading" className="eyebrow">
                  Narratives
                </h2>
                <p className="mt-1 text-[11.5px] text-muted">
                  Each reading keeps the original, its progress and its results.
                </p>
              </div>
              {runs.data?.runs.length ? (
                <span className="text-[10.5px] text-faint">{runs.data.runs.length}</span>
              ) : null}
            </div>
            {runs.isLoading ? (
              <div className="space-y-4 py-6">
                {[0, 1, 2].map((index) => (
                  <div key={index} className="shimmer h-20 rounded" />
                ))}
              </div>
            ) : runs.isError ? (
              <p className="py-6 text-[12.5px] text-danger">
                Narratives could not be read: {runs.error.message}
              </p>
            ) : runs.data?.runs.length ? (
              <div>
                {runs.data.runs.map((run) => (
                  <RunRow key={run.id} run={run} />
                ))}
              </div>
            ) : (
              <div className="py-8">
                <p className="display text-[20px] text-ink">Nothing here yet.</p>
                <p className="mt-1 max-w-md text-[12.5px] leading-relaxed text-muted">
                  A first narrative can be long, fragmentary or about one narrow period. Datum will
                  keep the original and make only the parts it can support useful.
                </p>
              </div>
            )}
          </section>
        </div>

        <aside className="space-y-9 border-t border-line pt-6 xl:border-t-0 xl:pt-1">
          <section aria-labelledby="how-read-heading">
            <h2 id="how-read-heading" className="eyebrow">
              How it is read
            </h2>
            <ol className="mt-4 space-y-4">
              {[
                ['Store', 'The complete original and its hash are committed first.'],
                ['Orient', 'A bounded overview records the shape, eras and recurring names.'],
                ['Read', 'Sections are read in order with earlier conclusions and identities.'],
                [
                  'Reconcile',
                  'Names, claims and disagreements are checked across the whole narrative.',
                ],
                ['Decide', 'Only consequential ambiguity reaches Decisions.'],
              ].map(([label, detail], index) => (
                <li key={label} className="flex gap-3">
                  <span className="mt-0.5 w-5 shrink-0 font-mono text-[10px] text-brass">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <span>
                    <span className="block text-[12.5px] font-medium text-ink">{label}</span>
                    <span className="mt-0.5 block text-[11.5px] leading-relaxed text-muted">
                      {detail}
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          </section>

          <section
            aria-labelledby="foundation-limits-heading"
            className="border-t border-line pt-5"
          >
            <h2 id="foundation-limits-heading" className="eyebrow">
              What it will not do
            </h2>
            <p className="mt-3 text-[11.5px] leading-relaxed text-muted">
              It will not invent dates, make an old relationship current or turn a past intention
              into an active plan. Names are not identity, so lookalikes stay separate until you say
              otherwise. Contradictions stay visible.
            </p>
          </section>

          <section className="border-t border-line pt-5">
            <div className="flex items-center gap-2 text-brass">
              <BookOpenText className="h-3.5 w-3.5" />
              <span className="eyebrow text-brass">Optional, always</span>
            </div>
            <p className="mt-2 text-[11.5px] leading-relaxed text-muted">
              Foundation is not onboarding you must finish. Ordinary capture, search and exact
              queries work without it, and you can add another narrative whenever you choose.
            </p>
          </section>

          <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.14em] text-faint">
            <Sparkles className="h-3 w-3" />
            Local model is optional
          </div>
        </aside>
      </div>
    </div>
  )
}
