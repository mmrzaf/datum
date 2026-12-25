import type { ConversationMessage } from '@datum/contracts'
import { useQueries } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  Check,
  Copy,
  FileText,
  MessageCircle,
  MoreHorizontal,
  RotateCcw,
  Trash2,
} from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { api } from '../../lib/api'
import { useKeepMessage, useRemoveMessage } from '../../lib/hooks'
import { ObjectLink } from '../../lib/shell'
import { cn } from '../../lib/utils'
import { Markdown } from '../knowledge'
import { NoteState } from '../notes/NoteState'
import {
  Button,
  Dialog,
  DialogContent,
  DropdownItem,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownSeparator,
} from '../ui'
import { withMentions, withoutMarkers, withoutPartialMarker } from './mentions'

/** Past this many characters a message shows its beginning until opened. */
const LONG = 1_600

const quiet =
  'text-faint transition-opacity hover:text-ink sm:opacity-0 sm:focus-visible:opacity-100 sm:group-hover:opacity-100 sm:data-[state=open]:opacity-100'

export function Said({ text, children }: { text: string; children?: React.ReactNode }) {
  const [open, setOpen] = React.useState(false)
  const long = text.length > LONG
  return (
    <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-accent-soft px-4 py-2.5 text-base leading-relaxed text-ink">
      {children}
      {long && !open ? `${text.slice(0, LONG).trimEnd()}…` : text}
      {long ? (
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          className="mt-1 block text-sm text-accent hover:underline"
        >
          {open ? 'Show less' : 'Show all'}
        </button>
      ) : null}
    </div>
  )
}

/** What the owner said, with what became of it underneath. */
export function OwnerMessage({ message }: { message: ConversationMessage }): React.ReactElement {
  const navigate = useNavigate()
  const keep = useKeepMessage()
  const remove = useRemoveMessage()
  const [removing, setRemoving] = React.useState(false)
  const entry = message.note?.entry ?? null
  const kept = message.note?.keeping === 'kept'
  const failed = (error: Error) => {
    toast.error(error.message)
  }
  return (
    <div className="group flex flex-col items-end">
      <div className="flex w-full items-center justify-end gap-1">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="More about this message"
              className={cn('rounded-md p-1.5', quiet)}
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-60">
            {entry ? (
              <DropdownItem
                onSelect={() =>
                  void navigate({
                    to: '.',
                    resetScroll: false,
                    search: (previous: Record<string, unknown>) => ({
                      ...previous,
                      o: entry.source.id,
                    }),
                  })
                }
              >
                <FileText className="h-4 w-4 text-faint" />
                Open the note
              </DropdownItem>
            ) : null}
            <DropdownItem
              disabled={keep.isPending || message.note?.keeping === 'deciding'}
              onSelect={() => keep.mutate({ id: message.id, keep: !kept }, { onError: failed })}
            >
              {kept ? (
                <MessageCircle className="h-4 w-4 text-faint" />
              ) : (
                <FileText className="h-4 w-4 text-faint" />
              )}
              {kept ? 'Don’t keep as a note' : 'Keep as a note'}
            </DropdownItem>
            <DropdownItem onSelect={() => void navigator.clipboard.writeText(message.text)}>
              <Copy className="h-4 w-4 text-faint" />
              Copy
            </DropdownItem>
            <DropdownSeparator />
            <DropdownItem onSelect={() => setRemoving(true)}>
              <Trash2 className="h-4 w-4 text-faint" />
              Remove…
            </DropdownItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Said text={message.text}>
          {message.about ? (
            <span className="mb-1 block text-xs text-muted">
              About{' '}
              <ObjectLink id={message.about.id} className="font-medium hover:underline">
                {message.about.label}
              </ObjectLink>
            </span>
          ) : null}
        </Said>
      </div>
      {entry ? (
        <div className="mt-1.5 max-w-[85%] text-right [&>div]:justify-end">
          <NoteState entry={entry} />
        </div>
      ) : null}
      <Dialog open={removing} onOpenChange={setRemoving}>
        <DialogContent title="Remove this message?">
          <p className="text-sm text-muted">
            {kept
              ? 'The message, its reply, the note it became and everything read from that note are deleted for good.'
              : 'The message and its reply are deleted for good.'}
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button onClick={() => setRemoving(false)}>Cancel</Button>
            <Button
              variant="danger"
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(message.id, {
                  onSuccess: () => setRemoving(false),
                  onError: failed,
                })
              }
            >
              Remove
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** The notes and items a reply drew on and does not already link by name. */
function Sources({ ids }: { ids: string[] }): React.ReactElement | null {
  const [open, setOpen] = React.useState(false)
  const items = useQueries({
    queries: open
      ? ids.map((id) => ({
          queryKey: ['object', id],
          queryFn: () => api.object(id),
          staleTime: 60_000,
        }))
      : [],
  })
  if (!ids.length) return null
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="hover:text-ink"
      >
        {ids.length === 1 ? '1 source' : `${ids.length} sources`}
      </button>
      {open ? (
        <ul className="order-last w-full space-y-1">
          {ids.map((id, index) => (
            <li key={id}>
              <ObjectLink id={id} className="line-clamp-1 text-ink-soft hover:underline">
                {items[index]?.data?.object.label ?? '…'}
              </ObjectLink>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  )
}

function CopyButton({ text }: { text: string }): React.ReactElement {
  const [copied, setCopied] = React.useState(false)
  return (
    <button
      type="button"
      onClick={() =>
        void navigator.clipboard.writeText(withoutMarkers(text)).then(() => {
          setCopied(true)
          window.setTimeout(() => setCopied(false), 1_500)
        })
      }
      className="hidden items-center gap-1 hover:text-ink sm:inline-flex"
    >
      {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}

export function DatumMessage({
  message,
  onAgain,
}: {
  message: ConversationMessage
  /** Only on the last reply, and only when it changed nothing. */
  onAgain: (() => void) | null
}): React.ReactElement {
  const named = new Set(message.mentions.map((mention) => mention.id))
  const sources = message.citations.filter((id) => !named.has(id))
  return (
    <div className="group max-w-[92%]">
      {message.text ? (
        <Markdown hideCitations>{withMentions(message.text, message.mentions)}</Markdown>
      ) : null}
      {message.changes.map((change) => (
        <p key={change.summary} className="mt-1 flex items-center gap-1.5 text-xs text-muted">
          <Check className="h-3 w-3 text-success" />
          {change.summary}
          {change.objectId ? (
            <ObjectLink id={change.objectId} className="text-accent hover:underline">
              Open
            </ObjectLink>
          ) : null}
        </p>
      ))}
      {message.state === 'stopped' ? (
        <p className="mt-1 text-xs text-faint">You stopped this.</p>
      ) : null}
      {message.error ? <p className="mt-1 text-sm text-warning">{message.error}</p> : null}
      <div
        className={cn(
          'mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-faint',
          !message.error && !onAgain && 'sm:opacity-0 sm:transition-opacity',
          'sm:focus-within:opacity-100 sm:group-hover:opacity-100',
        )}
      >
        <Sources ids={sources} />
        {message.text ? <CopyButton text={message.text} /> : null}
        {onAgain ? (
          <button
            type="button"
            onClick={onAgain}
            className="inline-flex items-center gap-1 hover:text-ink"
          >
            <RotateCcw className="h-3 w-3" />
            Try again
          </button>
        ) : null}
      </div>
    </div>
  )
}

/** The reply while it is being written. */
export function WritingMessage({
  text,
  looking,
  changes,
}: {
  text: string
  looking: string | null
  changes: string[]
}): React.ReactElement {
  return (
    <div className="max-w-[92%]" aria-live="polite">
      {changes.map((change) => (
        <p key={change} className="mb-1 flex items-center gap-1.5 text-xs text-muted">
          <Check className="h-3 w-3 text-success" />
          {change}
        </p>
      ))}
      {text ? (
        <Markdown hideCitations>{withoutPartialMarker(text)}</Markdown>
      ) : (
        <p className="flex h-7 items-center gap-2.5 text-sm text-muted">
          <span className="typing" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span className={looking ? '' : 'sr-only'}>{looking ?? 'Datum is thinking'}</span>
        </p>
      )}
    </div>
  )
}
