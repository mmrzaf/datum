import type { TrailEntry } from '@datum/contracts'
import type * as React from 'react'
import { useNotes } from '../../lib/hooks'
import { ObjectLink, useShell } from '../../lib/shell'
import { dayLabel, timeOfDay } from '../../lib/utils'
import { Button, Spinner } from '../ui'
import { NoteState } from './NoteState'

/** A title typed by the owner differs from the first line the server derives. */
function hasOwnTitle(entry: TrailEntry): boolean {
  const title = entry.source.title.replace(/…$/, '').trim()
  return !!title && !entry.source.excerpt.trimStart().startsWith(title)
}

function Note({ entry }: { entry: TrailEntry }): React.ReactElement {
  const shell = useShell()
  const { source } = entry
  const answered = source.title.startsWith('Answer: ')
    ? source.title.slice('Answer: '.length)
    : null
  return (
    <li className="group py-4 first:pt-1">
      <div className="flex items-baseline justify-between gap-3 text-xs text-muted">
        <time dateTime={source.createdAt}>{timeOfDay(source.createdAt)}</time>
        {source.threadId && !['reading', 'waiting', 'failed'].includes(entry.state) ? (
          <button
            type="button"
            onClick={() => shell.openCapture({ threadId: source.threadId as string })}
            className="hover:text-ink sm:opacity-0 sm:transition-opacity sm:focus-visible:opacity-100 sm:group-hover:opacity-100"
          >
            Add to this
          </button>
        ) : null}
      </div>
      <ObjectLink
        id={source.id}
        className="mt-1 line-clamp-4 text-base leading-relaxed text-ink-soft hover:text-ink"
        block
      >
        {answered ? (
          <span className="mb-0.5 block text-sm text-muted">Your answer to “{answered}”</span>
        ) : hasOwnTitle(entry) ? (
          <span className="block font-medium text-ink">{source.title}</span>
        ) : null}
        {source.excerpt}
      </ObjectLink>
      <div className="mt-1.5">
        <NoteState entry={entry} />
      </div>
    </li>
  )
}

/** Everything the owner told Datum, in their own words, latest first. */
export function NoteList(): React.ReactElement {
  const notes = useNotes()
  if (notes.isLoading) {
    return (
      <div className="space-y-5 py-2">
        {[0, 1, 2].map((index) => (
          <div key={index} className="shimmer h-16 rounded-lg" />
        ))}
      </div>
    )
  }
  if (notes.isError) {
    return <p className="py-4 text-sm text-danger">Your notes couldn’t be loaded.</p>
  }
  const entries = notes.data?.pages.flatMap((page) => page.entries) ?? []
  if (!entries.length) {
    return (
      <p className="py-6 text-sm text-muted">
        Nothing yet. What you tell Datum is kept here, in your own words.
      </p>
    )
  }
  const days = new Map<string, TrailEntry[]>()
  for (const entry of entries) {
    const day = dayLabel(entry.source.createdAt)
    days.set(day, [...(days.get(day) ?? []), entry])
  }
  return (
    <div className="space-y-8">
      {[...days].map(([day, items]) => (
        <section key={day} aria-label={day}>
          <h2 className="border-b border-line pb-2 text-sm font-semibold text-ink">{day}</h2>
          <ol className="divide-y divide-line pt-3">
            {items.map((entry) => (
              <Note key={entry.source.id} entry={entry} />
            ))}
          </ol>
        </section>
      ))}
      {notes.hasNextPage ? (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void notes.fetchNextPage()}
          disabled={notes.isFetchingNextPage}
        >
          {notes.isFetchingNextPage ? <Spinner className="h-3.5 w-3.5" /> : null}
          Earlier notes
        </Button>
      ) : null}
    </div>
  )
}
