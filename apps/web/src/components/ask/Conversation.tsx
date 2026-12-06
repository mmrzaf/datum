import type { AskEvent } from '@datum/contracts'
import { useQueries } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ArrowUp,
  ChevronDown,
  ChevronRight,
  CircleStop,
  CornerDownLeft,
  Sparkles,
  Wrench,
} from 'lucide-react'
import * as React from 'react'
import { api } from '../../lib/api'
import { askStream, useSession, useStatus } from '../../lib/hooks'
import { cn } from '../../lib/utils'
import { Markdown } from '../knowledge'
import { Button, Spinner, Textarea } from '../ui'

interface ToolTrace {
  name: string
  label: string
  status: 'running' | 'done'
  summary?: string
  objectIds: string[]
}

interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  traces: ToolTrace[]
  citations: string[]
  error?: string
  streaming?: boolean
}

const SUGGESTIONS = [
  'What commitments are still open, and which are overdue?',
  'Who do I know with experience relevant to my active projects?',
  'What did I learn this year that changed my mind?',
  'How much do I owe over the next 90 days?',
]

function Message({ message }: { message: ChatMessage }): React.ReactElement {
  const [showTrace, setShowTrace] = React.useState(false)
  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[88%] rounded-lg rounded-br-sm bg-accent px-3.5 py-2 text-[12.5px] leading-relaxed text-accent-ink">
          {message.content}
        </div>
      </div>
    )
  }
  return (
    <div className="rise-in flex gap-2.5">
      <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-line bg-panel">
        <Sparkles className="h-3 w-3 text-brass" />
      </div>
      <div className="min-w-0 flex-1">
        {message.traces.length ? (
          <div className="mb-1.5">
            <button
              type="button"
              onClick={() => setShowTrace((value) => !value)}
              className="inline-flex items-center gap-1.5 text-[10px] text-faint transition-colors hover:text-ink"
            >
              {showTrace ? (
                <ChevronDown className="h-3 w-3" />
              ) : (
                <ChevronRight className="h-3 w-3" />
              )}
              <Wrench className="h-3 w-3" />
              {message.traces.length} {message.traces.length === 1 ? 'lookup' : 'lookups'}
            </button>
            {showTrace ? (
              <div className="mt-1 space-y-1">
                {message.traces.map((trace) => (
                  <div
                    key={JSON.stringify(trace)}
                    className="border-l border-line pl-2 text-[9.5px] text-faint"
                  >
                    <span className="font-mono">{trace.name}</span>
                    {trace.summary ? (
                      <span className="ml-2 line-clamp-1">{trace.summary}</span>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        {message.error ? (
          <div className="rounded-md border border-danger/25 bg-danger-soft px-3 py-2 text-[12px] text-danger">
            {message.error}
          </div>
        ) : message.content ? (
          <Markdown>{message.content}</Markdown>
        ) : message.streaming ? (
          <div className="flex items-center gap-2 text-[12px] text-muted">
            <Spinner className="h-3 w-3" />
            Reading the record…
          </div>
        ) : null}
      </div>
    </div>
  )
}

export function Conversation({
  initialQuestion,
  onQuestionConsumed,
  compact = false,
  onClose,
}: {
  initialQuestion?: string | undefined
  onQuestionConsumed?: (() => void) | undefined
  compact?: boolean
  onClose?: (() => void) | undefined
}): React.ReactElement {
  const session = useSession()
  const status = useStatus()
  const [messages, setMessages] = React.useState<ChatMessage[]>([])
  const [input, setInput] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [statusText, setStatusText] = React.useState<string | null>(null)
  const abortRef = React.useRef<AbortController | null>(null)
  const bottomRef = React.useRef<HTMLDivElement>(null)
  const textareaRef = React.useRef<HTMLTextAreaElement>(null)
  const consumed = React.useRef<string | null>(null)

  const disabled =
    !!status.data && (!status.data.ai.configured || status.data.ai.reachable === false)

  React.useEffect(() => () => abortRef.current?.abort(), [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: follow new messages and status text
  React.useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [messages, statusText])

  const send = React.useCallback(
    async (question: string) => {
      const trimmed = question.trim()
      if (!trimmed || busy) return
      const userMessage: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'user',
        content: trimmed,
        traces: [],
        citations: [],
      }
      const assistantId = crypto.randomUUID()
      const assistant: ChatMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        traces: [],
        citations: [],
        streaming: true,
      }
      const previous = messages
        .slice(-20)
        .map((message) => ({ role: message.role, content: message.content.slice(0, 30_000) }))
      setMessages((current) => [...current, userMessage, assistant])
      setInput('')
      setBusy(true)
      setStatusText('Reading your record…')
      const controller = new AbortController()
      abortRef.current = controller
      const update = (patch: (message: ChatMessage) => ChatMessage) => {
        setMessages((current) =>
          current.map((message) => (message.id === assistantId ? patch(message) : message)),
        )
      }
      try {
        await askStream(
          { question: trimmed, conversation: previous },
          (event: AskEvent) => {
            if (event.type === 'status') {
              setStatusText(event.message)
            } else if (event.type === 'tool') {
              setStatusText(`Looking at ${event.label.toLowerCase()}…`)
              update((message) => ({
                ...message,
                traces: [
                  ...message.traces,
                  { name: event.name, label: event.label, status: 'running', objectIds: [] },
                ],
              }))
            } else if (event.type === 'toolResult') {
              update((message) => ({
                ...message,
                traces: message.traces.map((trace, index) =>
                  index === message.traces.length - 1
                    ? {
                        ...trace,
                        status: 'done',
                        summary: event.summary,
                        objectIds: event.objectIds,
                      }
                    : trace,
                ),
              }))
            } else if (event.type === 'text') {
              update((message) => ({ ...message, content: message.content + event.delta }))
            } else if (event.type === 'done') {
              update((message) => ({
                ...message,
                content: event.text || message.content,
                citations: event.citations,
                streaming: false,
              }))
              setStatusText(null)
            } else if (event.type === 'error') {
              update((message) => ({ ...message, error: event.message, streaming: false }))
              setStatusText(null)
            }
          },
          controller.signal,
        )
      } catch (error) {
        if ((error as Error).name !== 'AbortError') {
          update((message) => ({
            ...message,
            error: error instanceof Error ? error.message : String(error),
            streaming: false,
          }))
        }
      } finally {
        update((message) => (message.streaming ? { ...message, streaming: false } : message))
        setBusy(false)
        setStatusText(null)
        if (abortRef.current === controller) abortRef.current = null
      }
    },
    [busy, messages],
  )

  React.useEffect(() => {
    if (!initialQuestion || consumed.current === initialQuestion) return
    consumed.current = initialQuestion
    void send(initialQuestion)
    onQuestionConsumed?.()
  }, [initialQuestion, onQuestionConsumed, send])

  const stop = () => {
    abortRef.current?.abort()
    setBusy(false)
    setStatusText(null)
    setMessages((current) =>
      current.map((message) => (message.streaming ? { ...message, streaming: false } : message)),
    )
  }

  const citationIds = [...new Set(messages.flatMap((message) => message.citations))].slice(0, 12)
  const citationQueries = useQueries({
    queries: citationIds.map((id) => ({
      queryKey: ['object', id],
      queryFn: () => api.object(id),
      staleTime: 60_000,
    })),
  })

  if (status.isLoading) {
    return (
      <div className={cn('border border-line bg-panel p-6', compact ? 'rounded-lg' : 'rounded-xl')}>
        <Spinner />
      </div>
    )
  }
  if (disabled) {
    return (
      <div className={cn('border border-line bg-panel p-5', compact ? 'rounded-lg' : 'rounded-xl')}>
        <div className="flex items-start gap-2.5">
          <Sparkles className="mt-0.5 h-4 w-4 text-faint" />
          <div>
            <p className="text-[13px] text-ink">
              {status.data?.ai.configured
                ? 'The model endpoint is offline'
                : 'No model is configured'}
            </p>
            <p className="mt-1 max-w-xl text-[11.5px] leading-relaxed text-muted">
              Capture, exact queries, search, the graph and the timeline all work without one. Point
              Datum at a local OpenAI-compatible endpoint when you want conversation.
            </p>
            <div className="mt-3 flex items-center gap-3">
              <Link to="/settings" className="text-[11.5px] text-brass hover:underline">
                Model settings
              </Link>
              {onClose ? (
                <button
                  type="button"
                  onClick={onClose}
                  className="text-[11.5px] text-muted hover:text-ink"
                >
                  Back to capture
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className={cn('flex flex-col', compact ? '' : 'min-h-[calc(100vh-11rem)]')}>
      <div className={cn('flex-1 space-y-5 overflow-y-auto', compact && 'max-h-[52vh] pr-1')}>
        {messages.length === 0 ? (
          <div className="border-l border-line pl-4">
            <div className="flex items-center gap-2 text-[10.5px] uppercase tracking-[0.14em] text-faint">
              <Sparkles className="h-3 w-3" />
              {session.data?.user?.displayName
                ? `Ask about your record`
                : 'A conversation with your record'}
            </div>
            <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-muted">
              Ask a question. The model reads the same scoped record you see, and exact totals come
              from deterministic queries.
            </p>
            <div className="mt-4 flex flex-wrap gap-1.5">
              {SUGGESTIONS.slice(0, compact ? 3 : 4).map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => void send(suggestion)}
                  className="rounded-full border border-line bg-panel px-3 py-1.5 text-left text-[11.5px] text-ink-soft transition-colors hover:border-line-strong hover:text-ink"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {messages.map((message) => (
          <Message key={message.id} message={message} />
        ))}
        {statusText ? (
          <div className="flex items-center gap-2 pl-8 text-[11px] text-muted">
            <Spinner className="h-3 w-3" />
            {statusText}
          </div>
        ) : null}
        <div ref={bottomRef} />
      </div>

      {citationIds.length > 0 && !busy ? (
        <div className="mt-4 border-t border-line pt-3">
          <div className="eyebrow mb-2">From the record</div>
          <div className="flex flex-wrap gap-1.5">
            {citationQueries.map((query, index) => {
              const id = citationIds[index]
              if (!id) return null
              return (
                <Link
                  key={id}
                  to="/objects/$id"
                  params={{ id }}
                  className="inline-flex items-center gap-1.5 rounded border border-line bg-panel px-2 py-1 text-[11px] text-ink-soft hover:border-line-strong"
                >
                  {query.data?.object.label ?? 'object'}
                  {query.data?.object.typeLabels?.[0] ? (
                    <span className="text-[9px] uppercase tracking-wide text-faint">
                      {query.data.object.typeLabels[0]}
                    </span>
                  ) : null}
                </Link>
              )
            })}
          </div>
        </div>
      ) : null}

      <form
        className={cn('mt-4', compact ? '' : 'sticky bottom-4')}
        onSubmit={(event) => {
          event.preventDefault()
          void send(input)
        }}
      >
        <div className="flex items-end gap-1.5 border border-line bg-panel-raised px-2 py-1.5 transition-colors focus-within:border-line-strong">
          <Textarea
            ref={textareaRef}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                void send(input)
              }
            }}
            placeholder="Ask about people, commitments, history, ideas…"
            aria-label="Your question"
            rows={1}
            className="max-h-36 min-h-[38px] resize-none border-0 bg-transparent py-2 text-[13px] shadow-none focus:ring-0"
          />
          {busy ? (
            <Button type="button" variant="ghost" size="icon" onClick={stop} aria-label="Stop">
              <CircleStop className="h-4 w-4" />
            </Button>
          ) : (
            <Button
              type="submit"
              variant="primary"
              size="icon"
              disabled={!input.trim()}
              aria-label="Send question"
            >
              <ArrowUp className="h-4 w-4" />
            </Button>
          )}
        </div>
        <div className="mt-1 flex items-center justify-between px-0.5 text-[9.5px] text-faint">
          <span className="inline-flex items-center gap-1">
            <CornerDownLeft className="h-2.5 w-2.5" /> read-only · exact totals from queries
          </span>
          {onClose ? (
            <button type="button" onClick={onClose} className="hover:text-ink">
              Back to capture
            </button>
          ) : null}
        </div>
      </form>
    </div>
  )
}
