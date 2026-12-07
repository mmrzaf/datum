import { type CaptureResponse, LONG_TEXT_CHARACTERS } from '@datum/contracts'
import { Link } from '@tanstack/react-router'
import { Check, CircleAlert, Paperclip, Sparkles, X } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { composerDraftKey, readDraft, removeDraft, writeDraft } from '../../lib/drafts'
import { useAttempt, useCapture, useSession, useStatus, useUploadArtifact } from '../../lib/hooks'
import { cn, modelStatus, newIdempotencyKey } from '../../lib/utils'
import { Button, Spinner } from '../ui'

export interface ComposerContext {
  id: string
  label: string
}

interface ComposerProps {
  contextObject?: ComposerContext | null
  threadId?: string | null
  initialText?: string
  autoFocus?: boolean
  compact?: boolean
  onSaved?: (response: CaptureResponse, text: string) => void
  onAsk?: (text: string) => void
  onCancel?: () => void
  onTextChange?: (text: string) => void
  className?: string
}

const TEXT_FILE = /\.(txt|md|markdown|csv|json)$/i
const MAX_ATTACHMENTS = 5

function CaptureReceipt({
  response,
  text,
  onDismiss,
}: {
  response: CaptureResponse
  text: string
  onDismiss: () => void
}): React.ReactElement {
  const attempt = useAttempt(response.attemptId ?? null)
  const reading =
    attempt.isLoading || attempt.data?.status === 'pending' || attempt.data?.status === 'running'
  const failed = attempt.data?.status === 'failed' || attempt.data?.status === 'cancelled'
  const proposalId = attempt.data?.proposalId
  const excerpt = text.length > 100 ? `${text.slice(0, 100).trimEnd()}…` : text

  return (
    <div className="mt-2 flex items-start gap-2.5 rounded-lg border border-line bg-panel px-3 py-2.5">
      <span className="mt-0.5 text-success">
        {reading ? (
          <Spinner className="h-3.5 w-3.5" />
        ) : failed ? (
          <CircleAlert className="h-3.5 w-3.5 text-warning" />
        ) : (
          <Check className="h-3.5 w-3.5" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-ink">Saved</p>
        <p className="mt-0.5 line-clamp-1 text-xs text-muted">{excerpt}</p>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          {reading ? <span className="text-muted">Reading it now…</span> : null}
          {failed ? <span className="text-warning">Saved, but it couldn’t be read.</span> : null}
          {!reading && !failed && attempt.data?.status === 'completed' && !proposalId ? (
            <span className="text-muted">Read. Nothing needs review.</span>
          ) : null}
          <Link
            to="/objects/$id"
            params={{ id: response.sourceId }}
            className="text-accent hover:underline"
          >
            Open note
          </Link>
          {proposalId ? (
            <Link
              to="/inbox"
              search={{ proposal: proposalId }}
              className="font-medium text-accent hover:underline"
            >
              Review what was found
            </Link>
          ) : null}
        </div>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss saved note"
        className="rounded p-0.5 text-faint hover:bg-panel-sunken hover:text-ink"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}

export const Composer = React.forwardRef<HTMLTextAreaElement, ComposerProps>(function Composer(
  {
    contextObject,
    threadId: initialThreadId,
    initialText = '',
    autoFocus,
    compact,
    onSaved,
    onAsk,
    onCancel,
    onTextChange,
    className,
  },
  forwardedRef,
) {
  const session = useSession()
  const status = useStatus()
  const capture = useCapture()
  const upload = useUploadArtifact()
  const [threadId, setThreadId] = React.useState<string | null>(initialThreadId ?? null)
  const [text, setText] = React.useState(
    () => initialText || readDraft(composerDraftKey(contextObject?.id, initialThreadId)),
  )
  const [title, setTitle] = React.useState<string | undefined>()
  const [receipt, setReceipt] = React.useState<{
    response: CaptureResponse
    text: string
  } | null>(null)
  const textRef = React.useRef(text)
  React.useEffect(() => {
    textRef.current = text
  }, [text])
  const [attachments, setAttachments] = React.useState<
    Array<{ id: string; filename: string; size: number }>
  >([])
  const [dragging, setDragging] = React.useState(false)
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null)
  const fileRef = React.useRef<HTMLInputElement>(null)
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
    onTextChange?.(text)
  }, [text, onTextChange])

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
    const max = compact ? 280 : 460
    element.style.height = `${Math.min(element.scrollHeight, max)}px`
  }, [text, compact])

  const model = modelStatus(status.data?.ai)
  const pending = capture.isPending || upload.isPending
  const hasContent = !!text.trim()
  const long = text.length >= LONG_TEXT_CHARACTERS

  const submit = React.useCallback(() => {
    const trimmed = text.trim()
    if (!trimmed || pending) return
    setReceipt(null)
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
            setTitle(undefined)
            setAttachments([])
            setThreadId(null)
          }
          setReceipt({ response, text: trimmed })
          if (stillCurrent) {
            onSaved?.(response, trimmed)
            textareaRef.current?.focus()
          }
        },
        onError: (error) => {
          toast.error('Not saved', { description: error.message, duration: 8_000 })
        },
      },
    )
  }, [
    attachments,
    capture,
    contextObject,
    onSaved,
    pending,
    session.data?.user?.timezone,
    text,
    threadId,
    title,
  ])

  const ask = () => {
    if (!hasContent || pending || !onAsk) return
    onAsk(text.trim())
  }

  const addFiles = async (incoming: File[]) => {
    for (const file of incoming) {
      if (TEXT_FILE.test(file.name) || file.type.startsWith('text/')) {
        try {
          const content = await file.text()
          if (content.length > 1_000_000) {
            toast.error('That file is too long', {
              description: 'Text files up to 1,000,000 characters can be saved in one go.',
            })
            continue
          }
          setText((current) => (current.trim() ? `${current.trimEnd()}\n\n${content}` : content))
          if (!title) setTitle(file.name.replace(/\.[^.]+$/, ''))
        } catch (error) {
          toast.error('That file could not be read', {
            description: error instanceof Error ? error.message : String(error),
          })
        }
        continue
      }
      if (attachments.length >= MAX_ATTACHMENTS) {
        toast.error(`You can attach up to ${MAX_ATTACHMENTS} files`)
        break
      }
      try {
        const uploaded = await upload.mutateAsync(file)
        setAttachments((current) => [
          ...current,
          { id: uploaded.id, filename: uploaded.filename, size: uploaded.size },
        ])
      } catch (error) {
        toast.error('Attachment failed', {
          description: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }

  const askButton = (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      onClick={ask}
      disabled={!hasContent || pending || !model.ready}
      title={model.ready ? undefined : model.text}
    >
      <Sparkles className="h-3.5 w-3.5" />
      Ask
    </Button>
  )

  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault()
            setDragging(true)
          }
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          if (!event.dataTransfer.files.length) return
          event.preventDefault()
          setDragging(false)
          void addFiles([...event.dataTransfer.files])
        }}
        className={cn(
          'leaf relative shadow-sm transition-shadow focus-within:border-line-strong focus-within:shadow-md',
          dragging && 'border-accent ring-2 ring-accent/20',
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
          rows={compact ? 3 : 4}
          aria-label={contextObject ? `Note about ${contextObject.label}` : 'Write or ask anything'}
          placeholder={
            contextObject
              ? `What should Datum know about ${contextObject.label}?`
              : 'Write anything, or ask a question…'
          }
          className={cn(
            'block w-full resize-none border-0 bg-transparent px-5 pt-4 text-ink outline-none placeholder:text-faint',
            compact
              ? 'min-h-[96px] text-base leading-relaxed'
              : 'min-h-[128px] text-lg leading-[1.6]',
          )}
        />
        {title || attachments.length ? (
          <div className="flex flex-wrap gap-1.5 px-5 pb-2">
            {title ? (
              <span className="inline-flex items-center gap-1.5 rounded-md bg-panel-sunken px-2 py-1 text-xs text-ink-soft">
                {title}
                <button
                  type="button"
                  onClick={() => setTitle(undefined)}
                  className="text-faint hover:text-danger"
                  aria-label="Remove title"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ) : null}
            {attachments.map((file) => (
              <span
                key={file.id}
                className="inline-flex items-center gap-1.5 rounded-md bg-panel-sunken px-2 py-1 text-xs text-ink-soft"
              >
                <Paperclip className="h-3 w-3 text-faint" />
                <span className="max-w-44 truncate">{file.filename}</span>
                <button
                  type="button"
                  onClick={() =>
                    setAttachments((current) => current.filter((item) => item.id !== file.id))
                  }
                  className="text-faint hover:text-danger"
                  aria-label={`Remove ${file.filename}`}
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <div className="flex items-center gap-1 px-3 pb-3 pt-1">
          <input
            ref={fileRef}
            type="file"
            multiple
            className="hidden"
            onChange={(event) => {
              const files = [...(event.target.files ?? [])]
              event.target.value = ''
              void addFiles(files)
            }}
          />
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => fileRef.current?.click()}
            disabled={upload.isPending}
            aria-label="Attach a file"
            className="text-muted"
          >
            {upload.isPending ? (
              <Spinner className="h-3.5 w-3.5" />
            ) : (
              <Paperclip className="h-4 w-4" />
            )}
            <span className="hidden sm:inline">Attach</span>
          </Button>
          <p className="ml-1 hidden min-w-0 truncate text-xs text-muted md:block">
            {long
              ? 'Long text is saved whole, then read in sections.'
              : hasContent
                ? 'Save: Ctrl or ⌘ + Enter'
                : 'Drop a text file here to import it.'}
          </p>
          <div className="ml-auto flex items-center gap-1.5">
            {onAsk ? askButton : null}
            <Button type="submit" variant="primary" size="sm" disabled={!hasContent || pending}>
              {capture.isPending ? (
                <Spinner className="h-3.5 w-3.5 border-accent-ink/40 border-t-accent-ink" />
              ) : null}
              Save
            </Button>
          </div>
        </div>
      </form>
      {receipt ? (
        <CaptureReceipt
          response={receipt.response}
          text={receipt.text}
          onDismiss={() => setReceipt(null)}
        />
      ) : null}
    </>
  )
})
