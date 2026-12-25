import type { PortraitLine, PortraitTheme } from '@datum/contracts'
import { Link } from '@tanstack/react-router'
import { RefreshCw } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { Button, Spinner } from '../components/ui'
import {
  usePortrait,
  useRefreshPortrait,
  useRejectPortraitLine,
  useSession,
  useStatus,
} from '../lib/hooks'
import { ObjectLink } from '../lib/shell'
import { formatDate, modelStatus, relativeTime } from '../lib/utils'

const THEMES: Array<{ key: PortraitTheme; title: string }> = [
  { key: 'now', title: 'Going on now' },
  { key: 'mind', title: 'On your mind' },
  { key: 'matters', title: 'What matters to you' },
  { key: 'self', title: 'How you are' },
]

function Line({ line }: { line: PortraitLine }): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const reject = useRejectPortraitLine()
  return (
    <li className="group py-3">
      <p className="text-base leading-relaxed text-ink">{line.text}</p>
      <div className="mt-1 flex items-center gap-4 text-xs text-muted">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="hover:text-ink"
        >
          {open ? 'Hide your words' : 'Your words'}
        </button>
        <button
          type="button"
          disabled={reject.isPending}
          onClick={() =>
            reject.mutate(line.id, {
              onSuccess: () => toast.success('Gone. Datum won’t say that again.'),
              onError: (error) => toast.error(error.message),
            })
          }
          className="hover:text-ink disabled:opacity-50"
        >
          Not right
        </button>
      </div>
      {open ? (
        <ul className="mt-2 space-y-2 border-l-2 border-line pl-3">
          {line.evidence.map((item) => (
            <li key={`${item.sourceId}:${item.quote}`} className="text-sm text-ink-soft">
              <ObjectLink id={item.sourceId} className="hover:text-ink">
                “{item.quote}” <span className="text-xs text-muted">{formatDate(item.at)}</span>
              </ObjectLink>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  )
}

/** What Datum understands about the owner as a person, each line resting on their own words. */
export function YouPage(): React.ReactElement {
  const session = useSession()
  const status = useStatus()
  const portrait = usePortrait()
  const refresh = useRefreshPortrait()
  const data = portrait.data
  const working = refresh.isPending || !!data?.refreshing
  const ready = modelStatus(status.data?.ai).ready
  return (
    <div className="mx-auto max-w-[44rem]">
      <header className="mb-2 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-ink">You</h1>
        {data && (data.unread > 0 || working) ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={working || !ready}
            onClick={() =>
              refresh.mutate(undefined, { onError: (error) => toast.error(error.message) })
            }
          >
            {working ? <Spinner className="h-3.5 w-3.5" /> : <RefreshCw className="h-3.5 w-3.5" />}
            {working ? 'Reading…' : data.lines.length ? 'Update' : 'Read my notes'}
          </Button>
        ) : null}
      </header>
      <p className="text-sm text-muted">
        What Datum understands about you, from what you told it. Tell it when something isn’t right.
      </p>
      {portrait.isLoading ? (
        <div className="mt-8 space-y-4">
          {[0, 1, 2].map((index) => (
            <div key={index} className="shimmer h-12 rounded-lg" />
          ))}
        </div>
      ) : portrait.isError ? (
        <p className="mt-8 text-sm text-danger">This couldn’t be loaded.</p>
      ) : data?.lines.length ? (
        <div className="mt-8 space-y-8">
          {THEMES.map((theme) => {
            const lines = data.lines.filter((line) => line.theme === theme.key)
            return lines.length ? (
              <section key={theme.key} aria-label={theme.title}>
                <h2 className="section-title border-b border-line pb-2">{theme.title}</h2>
                <ul className="divide-y divide-line">
                  {lines.map((line) => (
                    <Line key={line.id} line={line} />
                  ))}
                </ul>
              </section>
            ) : null
          })}
          {data.updatedAt ? (
            <p className="text-xs text-faint">Updated {relativeTime(data.updatedAt)}</p>
          ) : null}
        </div>
      ) : (
        <p className="mt-8 text-base text-ink-soft">
          {working
            ? 'Reading what you told it. This can take a minute.'
            : 'Nothing yet. This fills in as you talk.'}
        </p>
      )}
      {session.data?.user ? (
        <p className="mt-10 border-t border-line pt-4 text-sm">
          <Link
            to="/objects/$id"
            params={{ id: session.data.user.ownerEntityId }}
            className="text-accent hover:underline"
          >
            Your facts and connections
          </Link>
        </p>
      ) : null}
    </div>
  )
}
