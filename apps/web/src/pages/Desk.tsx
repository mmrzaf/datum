import type { TrailEntry } from '@datum/contracts'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { ArrowRight, Landmark, Sparkles } from 'lucide-react'
import * as React from 'react'
import { Conversation } from '../components/ask/Conversation'
import { Composer } from '../components/capture/Composer'
import { NeedsYou, OpenLoops } from '../components/desk/SidePanels'
import { Trail } from '../components/trail/Trail'
import { useSession, useStatus, useTrail } from '../lib/hooks'

function greeting(timeZone?: string): string {
  const hour =
    Number(
      new Intl.DateTimeFormat('en', { hour: 'numeric', hour12: false, timeZone }).format(
        new Date(),
      ),
    ) % 24
  if (hour < 5) return 'Still awake'
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

export function DeskPage(): React.ReactElement {
  const session = useSession()
  const status = useStatus()
  const trail = useTrail(30)
  const [threadId, setThreadId] = React.useState<string | null>(null)
  const [composerText, setComposerText] = React.useState('')
  const [askQuestion, setAskQuestion] = React.useState<string | null>(null)
  const composerRef = React.useRef<HTMLTextAreaElement>(null)
  const search = useSearch({ from: '/' })
  const navigate = useNavigate()
  const user = session.data?.user
  const entries = trail.data?.entries ?? []

  React.useEffect(() => {
    if (search.ask !== undefined) {
      setAskQuestion(search.ask)
      void navigate({ to: '/', search: {}, replace: true })
      return
    }
    if (search.capture !== undefined) {
      setComposerText(search.capture)
      void navigate({ to: '/', search: {}, replace: true })
    }
  }, [navigate, search.ask, search.capture])

  const continueThread = (entry: TrailEntry) => {
    setAskQuestion(null)
    setThreadId(entry.source.threadId)
    setComposerText('')
    requestAnimationFrame(() => composerRef.current?.focus())
  }

  const startAsk = (question: string) => {
    setComposerText('')
    setAskQuestion(question)
  }

  return (
    <div className="mx-auto w-full max-w-[1240px]">
      <div className="grid gap-12 xl:grid-cols-[minmax(0,1fr)_286px] xl:gap-16">
        <div className="min-w-0">
          <header className="mb-7">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="eyebrow">
                {new Intl.DateTimeFormat('en', {
                  weekday: 'long',
                  day: 'numeric',
                  month: 'long',
                  ...(user?.timezone ? { timeZone: user.timezone } : {}),
                }).format(new Date())}
              </p>
              <p className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.14em] text-faint">
                <span
                  className={
                    status.data?.ai.configured
                      ? status.data.ai.reachable
                        ? 'h-1 w-1 rounded-full bg-success'
                        : 'h-1 w-1 rounded-full bg-warning'
                      : 'h-1 w-1 rounded-full bg-faint'
                  }
                />
                {status.data?.ai.configured
                  ? status.data.ai.location === 'local'
                    ? 'AI endpoint · local'
                    : status.data.ai.location === 'network'
                      ? 'AI endpoint · network'
                      : 'AI endpoint unverified'
                  : 'No model configured'}
              </p>
            </div>
            <h1 className="display mt-2 text-[34px] leading-[1.08] text-ink sm:text-[40px]">
              {greeting(user?.timezone)}
              {user ? <span className="text-brass">, {user.displayName.split(' ')[0]}</span> : null}
              .
            </h1>
            <p className="mt-2 max-w-xl text-[13px] leading-relaxed text-muted">
              {askQuestion
                ? 'Ask the record. Nothing here changes it.'
                : 'Put the whole thing down. It is stored before Datum tries to understand it.'}
            </p>
          </header>

          {askQuestion !== null ? (
            <div className="mb-9">
              <Conversation
                initialQuestion={askQuestion}
                compact
                onClose={() => setAskQuestion(null)}
              />
            </div>
          ) : (
            <Composer
              ref={composerRef}
              threadId={threadId}
              initialText={composerText}
              onSaved={() => {
                setThreadId(null)
                requestAnimationFrame(() => composerRef.current?.focus())
              }}
              onAsk={startAsk}
              autoFocus
            />
          )}

          <section className="mt-10" aria-labelledby="trail-heading">
            <div className="flex items-end justify-between gap-3 border-b border-line pb-2.5">
              <div>
                <h2 id="trail-heading" className="eyebrow">
                  The trail
                </h2>
                <p className="mt-1 text-[11.5px] text-muted">
                  Original words first. Interpretation is a later layer, never a replacement.
                </p>
              </div>
              <div className="flex items-center gap-3 text-[11px] text-faint">
                {trail.data?.counts.reading ? (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-1 w-1 animate-pulse rounded-full bg-brass" />
                    {trail.data.counts.reading} reading
                  </span>
                ) : null}
                {entries.length ? <span>{entries.length} recent</span> : null}
              </div>
            </div>
            {trail.isLoading ? (
              <div className="space-y-4 py-6">
                {[0, 1, 2].map((index) => (
                  <div key={index} className="shimmer h-16 rounded" />
                ))}
              </div>
            ) : trail.isError ? (
              <div className="py-6 text-[12.5px] text-danger">
                The trail could not be read: {trail.error.message}
              </div>
            ) : (
              <Trail entries={entries} onContinue={continueThread} />
            )}
          </section>
        </div>

        <aside className="space-y-8 border-t border-line pt-6 xl:border-t-0 xl:pt-1">
          <NeedsYou />
          <OpenLoops />
          <section aria-labelledby="ask-record-heading">
            <h2 id="ask-record-heading" className="eyebrow">
              Ask
            </h2>
            <p className="mt-3 text-[12.5px] leading-relaxed text-muted">
              Talk to the record instead of writing to it. Answers are explanatory, not new facts.
            </p>
            <button
              type="button"
              onClick={() => startAsk('')}
              className="mt-3 inline-flex items-center gap-1.5 text-[11.5px] text-brass hover:underline"
            >
              <Sparkles className="h-3 w-3" />
              Open a conversation
            </button>
          </section>
          <section aria-labelledby="foundation-heading">
            <h2 id="foundation-heading" className="eyebrow">
              Foundation
            </h2>
            <p className="mt-3 text-[12.5px] leading-relaxed text-muted">
              Already have years of context? Bring a longer history, a biography or a pile of notes.
              It is stored first and read in the background.
            </p>
            <Link
              to="/foundation"
              className="mt-3 inline-flex items-center gap-1.5 text-[11.5px] text-brass hover:underline"
            >
              <Landmark className="h-3 w-3" />
              Bring your history in
            </Link>
          </section>
          <section aria-labelledby="instrument-heading">
            <h2 id="instrument-heading" className="eyebrow">
              Instrument
            </h2>{' '}
            <dl className="mt-3 space-y-1.5 text-[11.5px]">
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted">Entities</dt>
                <dd className="font-mono text-ink-soft">{status.data?.counts.entities ?? '—'}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted">Claims</dt>
                <dd className="font-mono text-ink-soft">{status.data?.counts.assertions ?? '—'}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted">Model</dt>
                <dd className="text-ink-soft">
                  {status.data?.ai.configured
                    ? status.data.ai.reachable
                      ? 'ready'
                      : 'offline'
                    : 'off'}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted">Index</dt>
                <dd className="text-ink-soft">
                  {status.data?.ai.semanticSearchAvailable ? 'current' : 'lexical only'}
                </dd>
              </div>
            </dl>
          </section>
          <div className="border-t border-line pt-4">
            <Link
              to="/explore"
              className="inline-flex items-center gap-1.5 text-[11.5px] text-muted transition-colors hover:text-ink"
            >
              Explore the whole record <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
        </aside>
      </div>
    </div>
  )
}
