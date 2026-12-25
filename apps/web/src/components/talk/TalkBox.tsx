import { type ConversationSayRequest, LONG_TEXT_CHARACTERS } from '@datum/contracts'
import { ArrowUp, Square, X } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { composerDraftKey, readDraft, removeDraft, writeDraft } from '../../lib/drafts'
import { useFiles } from '../../lib/files'
import type { TalkRequest } from '../../lib/shell'
import { cn } from '../../lib/utils'
import { AttachButton, FileChips } from '../capture/Files'
import { Button, Spinner } from '../ui'

const DRAFT = composerDraftKey(null, 'talk')

/** Enter sends with a keyboard; on a touch screen it starts a new line and the button sends. */
const touch = (): boolean => window.matchMedia('(pointer: coarse)').matches

export function TalkBox({
  topic,
  onClearTopic,
  onSay,
  busy,
  onStop,
}: {
  topic: TalkRequest | null
  onClearTopic: () => void
  onSay: (body: ConversationSayRequest) => Promise<void>
  busy: boolean
  /** Null until there is something to stop. */
  onStop: (() => void) | null
}): React.ReactElement {
  const [text, setText] = React.useState(() => readDraft(DRAFT))
  const files = useFiles(setText)
  const box = React.useRef<HTMLTextAreaElement>(null)
  const about = topic?.about ?? topic?.finding

  React.useEffect(() => {
    const timer = setTimeout(() => writeDraft(DRAFT, text), 250)
    return () => clearTimeout(timer)
  }, [text])

  // biome-ignore lint/correctness/useExhaustiveDependencies: the height follows the text
  React.useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, window.innerHeight * 0.4)}px`
  }, [text])

  React.useEffect(() => {
    if (about || !touch()) box.current?.focus({ preventScroll: true })
  }, [about])

  const deliver = async (body: ConversationSayRequest): Promise<boolean> => {
    try {
      await onSay(body)
      return true
    } catch (error) {
      // Nothing written may be lost: unsent words go back where they were, on this page or later.
      writeDraft(DRAFT, body.text)
      setText((current) => (current.trim() ? `${body.text}\n\n${current}` : body.text))
      toast.error('Not sent', {
        description: error instanceof Error ? error.message : String(error),
      })
      return false
    }
  }

  const send = async () => {
    const said = text.trim()
    if (!said || busy || files.uploading) return
    setText('')
    removeDraft(DRAFT)
    const sent = await deliver({
      text: said,
      ...(files.title ? { title: files.title } : {}),
      ...(files.attachments.length
        ? { attachmentIds: files.attachments.map((item) => item.id) }
        : {}),
      ...(topic?.about ? { aboutId: topic.about.id } : {}),
      ...(topic?.finding ? { findingId: topic.finding.id } : {}),
    })
    if (!sent) return
    files.clear()
    onClearTopic()
  }

  // Something said from elsewhere, such as the search box, waits until Datum has finished.
  const taken = React.useRef<TalkRequest | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: it is sent once, when there is room
  React.useEffect(() => {
    if (!topic?.say || busy || taken.current === topic) return
    taken.current = topic
    onClearTopic()
    void deliver({ text: topic.say })
  }, [topic, busy])

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void send()
      }}
      {...files.dropZone}
      className={cn(
        'leaf shadow-md transition-colors focus-within:border-line-strong',
        files.dragging && 'border-accent ring-2 ring-accent/20',
      )}
    >
      {about ? (
        <div className="flex items-center gap-2 border-b border-line py-2 pl-4 pr-2 text-sm text-muted">
          <span className="shrink-0">About</span>
          <span className="truncate font-medium text-ink">{about.label}</span>
          <button
            type="button"
            onClick={onClearTopic}
            className="ml-auto rounded p-1 text-faint hover:text-ink"
            aria-label="Talk about something else"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}
      <FileChips files={files} className="px-4 pt-3" />
      <div className="flex items-end gap-1 p-1.5">
        <AttachButton files={files} />
        <textarea
          ref={box}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            const chord = event.metaKey || event.ctrlKey
            if (chord || (!event.shiftKey && !touch())) {
              event.preventDefault()
              void send()
            }
          }}
          rows={1}
          aria-label="Talk to Datum"
          placeholder="Say anything…"
          className="block max-h-[40vh] min-h-9 w-full resize-none border-0 bg-transparent px-1.5 py-1.5 text-base leading-6 text-ink outline-none placeholder:text-faint"
        />
        {busy ? (
          <Button
            type="button"
            variant="secondary"
            size="icon"
            onClick={() => onStop?.()}
            disabled={!onStop}
            aria-label="Stop"
            title="Stop"
          >
            {onStop ? <Square className="h-3.5 w-3.5 fill-current" /> : <Spinner />}
          </Button>
        ) : (
          <Button
            type="submit"
            variant="primary"
            size="icon"
            disabled={!text.trim() || files.uploading}
            aria-label="Send"
            title="Send"
          >
            <ArrowUp className="h-4 w-4" />
          </Button>
        )}
      </div>
      {text.length >= LONG_TEXT_CHARACTERS ? (
        <p className="px-4 pb-2.5 text-xs text-muted">
          Long text is saved whole, then read in sections.
        </p>
      ) : null}
    </form>
  )
}
