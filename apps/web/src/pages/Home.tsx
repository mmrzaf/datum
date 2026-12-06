import type { TrailEntry } from '@datum/contracts'
import { useNavigate, useSearch } from '@tanstack/react-router'
import * as React from 'react'
import { Conversation } from '../components/ask/Conversation'
import { Composer } from '../components/capture/Composer'
import { Recent } from '../components/home/Recent'
import { Related } from '../components/home/Related'
import { Today } from '../components/home/Today'
import { useSession } from '../lib/hooks'

function greeting(timeZone?: string): string {
  const hour =
    Number(
      new Intl.DateTimeFormat('en', { hour: 'numeric', hour12: false, timeZone }).format(
        new Date(),
      ),
    ) % 24
  if (hour < 5) return 'Still up'
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

export function HomePage(): React.ReactElement {
  const session = useSession()
  const user = session.data?.user
  const [threadId, setThreadId] = React.useState<string | null>(null)
  const [composerText, setComposerText] = React.useState('')
  const [draft, setDraft] = React.useState('')
  const [question, setQuestion] = React.useState<string | null>(null)
  const composerRef = React.useRef<HTMLTextAreaElement>(null)
  const search = useSearch({ from: '/' })
  const navigate = useNavigate()

  React.useEffect(() => {
    if (search.ask !== undefined) {
      setQuestion(search.ask)
      void navigate({
        to: '/',
        search: (previous) => ({ ...previous, ask: undefined }),
        replace: true,
      })
    }
  }, [navigate, search.ask])

  const continueThread = (entry: TrailEntry) => {
    setQuestion(null)
    setThreadId(entry.source.threadId)
    setComposerText('')
    window.scrollTo({ top: 0, behavior: 'smooth' })
    requestAnimationFrame(() => composerRef.current?.focus())
  }

  return (
    <div>
      <h1 className="mb-5 text-2xl font-semibold text-ink sm:text-3xl">
        {greeting(user?.timezone)}
        {user ? `, ${user.displayName.split(' ')[0]}` : ''}
      </h1>
      {question !== null ? (
        <Conversation initialQuestion={question} onClose={() => setQuestion(null)} />
      ) : (
        <>
          <Composer
            ref={composerRef}
            threadId={threadId}
            initialText={composerText}
            onSaved={() => {
              setThreadId(null)
              setComposerText('')
              requestAnimationFrame(() => composerRef.current?.focus())
            }}
            onAsk={setQuestion}
            onTextChange={setDraft}
            autoFocus
          />
          <Related text={draft} />
        </>
      )}

      <div className="mt-10 grid gap-10 lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-14">
        <section aria-labelledby="recent-heading" className="min-w-0">
          <h2 id="recent-heading" className="mb-3 text-base font-semibold text-ink">
            Recent
          </h2>
          <Recent onContinue={continueThread} />
        </section>
        <aside className="order-first lg:order-last">
          <Today />
        </aside>
      </div>
    </div>
  )
}
