import { type CaptureResponse, LONG_TEXT_CHARACTERS } from '@datum/contracts'
import { X } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { composerDraftKey, readDraft, removeDraft, writeDraft } from '../../lib/drafts'
import { useFiles } from '../../lib/files'
import { useCapture, useSession } from '../../lib/hooks'
import { cn, newIdempotencyKey } from '../../lib/utils'
import { Button, Spinner } from '../ui'
import { AttachButton, FileChips } from './Files'

export interface ComposerContext {
  id: string
  label: string
}

interface ComposerProps {
  contextObject?: ComposerContext | null
  threadId?: string | null
  initialText?: string
  autoFocus?: boolean
  onSaved?: (response: CaptureResponse) => void
  onCancel?: () => void
  className?: string
}

export const Composer = React.forwardRef<HTMLTextAreaElement, ComposerProps>(function Composer(
  {
    contextObject,
    threadId: initialThreadId,
    initialText = '',
    autoFocus,
    onSaved,
    onCancel,
    className,
  },
  forwardedRef,
) {
  const session = useSession()
  const capture = useCapture()
  const [threadId, setThreadId] = React.useState<string | null>(initialThreadId ?? null)
  const [text, setText] = React.useState(
    () => initialText || readDraft(composerDraftKey(contextObject?.id, initialThreadId)),
  )
  const files = useFiles(setText)
  const { title, attachments, clear: clearFiles } = files
  const textRef = React.useRef(text)
  React.useEffect(() => {
    textRef.current = text
  }, [text])
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null)
  const idempotency = React.useRef<{ signature: string; key: string } | null>(null)

  React.useImperativeHandle(forwardedRef, () => textareaRef.current as HTMLTextAreaElement)

  React.useEffect(() => {
    setThreadId(initialThreadId ?? null)
  }, [initialThreadId])

  React.useEffect(() => {
    if (!initialText) return
    setText(initialText)
    textareaRef.current?.focus()
  }, [initialText])

  React.useEffect(() => {
    const timer = setTimeout(() => {
      writeDraft(composerDraftKey(contextObject?.id, threadId), text)
    }, 250)
    return () => clearTimeout(timer)
  }, [text, contextObject?.id, threadId])

  // biome-ignore lint/correctness/useExhaustiveDependencies: the textarea height follows its value
  React.useEffect(() => {
    const element = textareaRef.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, 280)}px`
  }, [text])

  const pending = capture.isPending || files.uploading
  const hasContent = !!text.trim()
  const long = text.length >= LONG_TEXT_CHARACTERS

  const submit = React.useCallback(() => {
    const trimmed = text.trim()
    if (!trimmed || pending) return
    const signature = JSON.stringify({
      text: trimmed,
      attachments: attachments.map((attachment) => attachment.id),
      context: contextObject?.id ?? null,
      thread: threadId,
    })
    const idempotencyKey =
      idempotency.current?.signature === signature ? idempotency.current.key : newIdempotencyKey()
    idempotency.current = { signature, key: idempotencyKey }
    capture.mutate(
      {
        idempotencyKey,
        body: {
          text: trimmed,
          sourceKind: 'capture',
          interpret: true,
          ...(title ? { title } : {}),
          clientTimezone:
            session.data?.user?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
          ...(attachments.length ? { attachmentIds: attachments.map((item) => item.id) } : {}),
          ...(contextObject ? { contextObjectIds: [contextObject.id] } : {}),
          ...(threadId ? { threadId } : {}),
        },
      },
      {
        onSuccess: (response) => {
          idempotency.current = null
          // A slow save must not erase a new note the owner started typing while it ran.
          const stillCurrent = textRef.current.trim() === trimmed
          if (stillCurrent) {
            removeDraft(composerDraftKey(contextObject?.id, threadId))
            setText('')
            clearFiles()
            setThreadId(null)
          }
          if (stillCurrent) onSaved?.(response)
        },
        onError: (error) => {
          toast.error('Not saved', { description: error.message, duration: 8_000 })
        },
      },
    )
  }, [
    attachments,
    capture,
    clearFiles,
    contextObject,
    onSaved,
    pending,
    session.data?.user?.timezone,
    text,
    threadId,
    title,
  ])

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
      {...files.dropZone}
      className={cn(
        'leaf relative shadow-sm transition-shadow focus-within:border-line-strong focus-within:shadow-md',
        files.dragging && 'border-accent ring-2 ring-accent/20',
        className,
      )}
    >
      {contextObject ? (
        <div className="flex items-center gap-2 border-b border-line px-4 py-2.5 text-sm text-muted">
          <span>About</span>
          <span className="font-medium text-ink">{contextObject.label}</span>
          {onCancel ? (
            <button
              type="button"
              onClick={onCancel}
              className="ml-auto rounded p-1 text-faint hover:text-ink"
              aria-label="Remove context"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      ) : null}
      {threadId && !contextObject ? (
        <div className="flex items-center gap-2 border-b border-line px-4 py-2.5 text-sm text-muted">
          <span>Adding to an earlier note</span>
          <button
            type="button"
            onClick={() => setThreadId(null)}
            className="ml-auto text-sm text-accent hover:underline"
          >
            Start a new note
          </button>
        </div>
      ) : null}
      <textarea
        ref={(element) => {
          textareaRef.current = element
          if (typeof forwardedRef === 'function') forwardedRef(element)
          else if (forwardedRef) forwardedRef.current = element
        }}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault()
            submit()
          }
        }}
        // biome-ignore lint/a11y/noAutofocus: writing is the primary action on this surface
        autoFocus={autoFocus}
        rows={3}
        aria-label={contextObject ? `Note about ${contextObject.label}` : 'Your note'}
        placeholder={
          contextObject ? `What should Datum know about ${contextObject.label}?` : 'Write anything…'
        }
        className="block min-h-[96px] w-full resize-none border-0 bg-transparent px-5 pt-4 text-base leading-relaxed text-ink outline-none placeholder:text-faint"
      />
      <FileChips files={files} className="px-5 pb-2" />
      <div className="flex items-center gap-1 px-3 pb-3 pt-1">
        <AttachButton files={files} />
        <p className="ml-1 hidden min-w-0 truncate text-xs text-muted md:block">
          {long
            ? 'Long text is saved whole, then read in sections.'
            : hasContent
              ? 'Save: Ctrl or ⌘ + Enter'
              : 'Drop a text file here to import it.'}
        </p>
        <div className="ml-auto flex items-center gap-1.5">
          <Button type="submit" variant="primary" size="sm" disabled={!hasContent || pending}>
            {capture.isPending ? (
              <Spinner className="h-3.5 w-3.5 border-accent-ink/40 border-t-accent-ink" />
            ) : null}
            Save
          </Button>
        </div>
      </div>
    </form>
  )
})
