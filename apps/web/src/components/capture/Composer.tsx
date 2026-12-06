import type { CaptureResponse } from '@datum/contracts'
import { ArrowUp, Check, Paperclip, Sparkles, X } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { queryClient } from '../../lib/api'
import { composerDraftKey, readDraft, removeDraft, writeDraft } from '../../lib/drafts'
import { queryKeys, useCapture, useSession, useStatus, useUploadArtifact } from '../../lib/hooks'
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
  submitLabel?: string
  onSaved?: (response: CaptureResponse, text: string) => void
  onAsk?: (text: string) => void
  onCancel?: () => void
  className?: string
}

export const Composer = React.forwardRef<HTMLTextAreaElement, ComposerProps>(function Composer(
  {
    contextObject,
    threadId: initialThreadId,
    initialText = '',
    autoFocus,
    compact,
    submitLabel,
    onSaved,
    onAsk,
    onCancel,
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
  const [attachments, setAttachments] = React.useState<
    Array<{ id: string; filename: string; size: number }>
  >([])
  const [justSaved, setJustSaved] = React.useState<CaptureResponse | null>(null)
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
    const max = compact ? 260 : 440
    element.style.height = `${Math.min(element.scrollHeight, max)}px`
  }, [text, compact])

  React.useEffect(() => {
    if (!justSaved) return
    const timer = setTimeout(() => setJustSaved(null), 4_000)
    return () => clearTimeout(timer)
  }, [justSaved])

  const model = modelStatus(status.data?.ai)
  const pending = capture.isPending || upload.isPending
  const canSubmit = !!text.trim() && !pending

  const submit = React.useCallback(
    (event?: React.FormEvent) => {
      event?.preventDefault()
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
      setJustSaved(null)
      capture.mutate(
        {
          idempotencyKey,
          body: {
            text: trimmed,
            sourceKind: 'capture',
            interpret: true,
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
            removeDraft(composerDraftKey(contextObject?.id, threadId))
            setText('')
            setAttachments([])
            setThreadId(null)
            setJustSaved(response)
            void queryClient.invalidateQueries({ queryKey: queryKeys.trail })
            void queryClient.invalidateQueries({ queryKey: queryKeys.sources })
            onSaved?.(response, trimmed)
            textareaRef.current?.focus()
          },
          onError: (error) => {
            toast.error('The original was not saved', {
              description: error.message,
              duration: 8_000,
            })
          },
        },
      )
    },
    [
      attachments,
      capture,
      contextObject,
      onSaved,
      pending,
      session.data?.user?.timezone,
      text,
      threadId,
    ],
  )

  const onFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])].slice(0, 5 - attachments.length)
    event.target.value = ''
    for (const file of files) {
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

  const ask = () => {
    if (!canSubmit || !onAsk) return
    onAsk(text.trim())
  }

  return (
    <form
      onSubmit={submit}
      className={cn(
        'group/composer relative border border-line bg-panel-raised transition-colors focus-within:border-line-strong',
        compact ? 'rounded-lg' : 'rounded-xl',
        className,
      )}
    >
      {contextObject ? (
        <div className="flex items-center gap-2 border-b border-line px-4 py-2 text-[11px] text-muted">
          <Sparkles className="h-3 w-3 text-brass" />
          <span>Adding to</span>
          <span className="font-medium text-ink">{contextObject.label}</span>
          {onCancel ? (
            <button
              type="button"
              onClick={onCancel}
              className="ml-auto rounded p-0.5 text-faint hover:text-ink"
              aria-label="Stop adding to this object"
            >
              <X className="h-3 w-3" />
            </button>
          ) : null}
        </div>
      ) : null}
      {threadId && !contextObject ? (
        <div className="flex items-center gap-2 border-b border-line px-4 py-2 text-[11px] text-muted">
          <span className="h-1 w-1 rounded-full bg-brass" />
          <span>Continuing this thought</span>
          <button
            type="button"
            onClick={() => setThreadId(null)}
            className="ml-auto text-[11px] text-faint hover:text-ink"
          >
            End thread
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
        // biome-ignore lint/a11y/noAutofocus: the capture instrument is the primary action
        autoFocus={autoFocus}
        rows={compact ? 3 : 4}
        aria-label={contextObject ? `Add information to ${contextObject.label}` : 'Capture'}
        placeholder={
          contextObject
            ? `What should Datum know about ${contextObject.label}?`
            : 'Tell Datum anything. A sentence, a tangle of thoughts, a correction, a question for later.'
        }
        className={cn(
          'block w-full resize-none border-0 bg-transparent px-4 pt-4 text-ink outline-none placeholder:text-faint sm:px-5',
          compact
            ? 'min-h-[92px] text-[14px] leading-[1.65]'
            : 'min-h-[132px] text-[16px] leading-[1.7] sm:text-[16.5px]',
        )}
      />
      {attachments.length ? (
        <div className="flex flex-wrap gap-1.5 px-4 pb-2 sm:px-5">
          {attachments.map((file) => (
            <span
              key={file.id}
              className="inline-flex items-center gap-1.5 rounded border border-line bg-panel-sunken px-2 py-1 text-[11px] text-ink-soft"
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
      <div className="flex flex-wrap items-center gap-1 border-t border-line px-2.5 py-2">
        <input ref={fileRef} type="file" multiple className="hidden" onChange={onFile} />
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          disabled={upload.isPending || attachments.length >= 5}
          aria-label="Attach a file"
          className="inline-flex h-7 items-center gap-1.5 rounded px-2 text-[11.5px] text-muted transition-colors hover:bg-panel-sunken hover:text-ink disabled:opacity-40"
        >
          {upload.isPending ? (
            <Spinner className="h-3 w-3" />
          ) : (
            <Paperclip className="h-3.5 w-3.5" />
          )}
          <span className="hidden sm:inline">Attach</span>
        </button>
        <span className="hidden items-center gap-1.5 pl-1 text-[10.5px] text-faint sm:flex">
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
          Stored first · {model.text}
        </span>
        {text.length > 1_500 ? (
          <span className="ml-2 font-mono text-[10px] text-faint">
            {text.length.toLocaleString()}
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-1">
          {onAsk ? (
            <button
              type="button"
              onClick={ask}
              disabled={!canSubmit || !model.ready}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[12px] text-muted transition-colors hover:bg-panel-sunken hover:text-ink disabled:pointer-events-none disabled:opacity-35"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Ask
            </button>
          ) : null}
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={!canSubmit}
            className="rounded-md"
          >
            {capture.isPending ? (
              <Spinner className="border-accent-ink/40 border-t-accent-ink" />
            ) : null}
            {submitLabel ?? 'Save'}
            {!capture.isPending && !compact ? <ArrowUp className="h-3.5 w-3.5" /> : null}
          </Button>
        </div>
      </div>
      <div className="flex min-h-5 items-center justify-between gap-3 px-4 pb-1.5 text-[10px] text-faint">
        <span>
          {justSaved
            ? justSaved.interpretation === 'foundation'
              ? 'Saved. Reading as one connected narrative.'
              : justSaved.interpretation === 'queued'
                ? 'Saved. Reading in the background.'
                : justSaved.interpretation === 'disabled'
                  ? (justSaved.notice ?? 'Saved. Interpretation is off.')
                  : 'Saved.'
            : text.trim()
              ? '⌘ ↵ to save'
              : 'Draft kept on this device.'}
        </span>
        {justSaved?.foundationRunId ? (
          <a
            href={`/foundation/${justSaved.foundationRunId}`}
            className="text-brass underline-offset-2 hover:underline"
          >
            View reading
          </a>
        ) : null}
        {justSaved ? (
          <span className="inline-flex items-center gap-1 text-success">
            <Check className="h-3 w-3" /> Durable
          </span>
        ) : null}
      </div>
    </form>
  )
})
