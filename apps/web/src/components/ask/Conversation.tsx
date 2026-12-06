import type { AskEvent } from '@datum/contracts'
import { useQueries } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  CircleStop,
  Copy,
  CornerDownLeft,
  RotateCcw,
  Sparkles,
  Wrench,
} from 'lucide-react'
import * as React from 'react'
import { api } from '../../lib/api'
import { askStream, useStatus } from '../../lib/hooks'
import { ObjectLink } from '../../lib/shell'
import { Markdown } from '../knowledge'
import { Button, Spinner, Textarea } from '../ui'
import { type Mention, withMentions, withoutMarkers, withoutPartialMarker } from './mentions'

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
  mentions?: Mention[]
  changes?: Array<{ summary: string; objectId?: string }>
  error?: string
  streaming?: boolean
}

const SUGGESTIONS = [
  'What promises of mine are still open?',
  'Who do I know that could help with my current projects?',
  'What did I learn recently?',
  'How much do I owe over the next 90 days?',
]

function Message({
  message,
  onRetry,
}: {
  message: ChatMessage
  onRetry?: (() => void) | undefined
}): React.ReactElement {
  const [showTrace, setShowTrace] = React.useState(false)
  const [copied, setCopied] = React.useState(false)
  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[88%] rounded-lg rounded-br-sm bg-accent px-3.5 py-2 text-sm leading-relaxed text-accent-ink">
          {message.content}
        </div>
      </div>
    )
  }
  return (
    <div className="rise-in flex gap-2.5">
      <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-line bg-panel">
        <Sparkles className="h-3 w-3 text-accent" />
      </div>
      <div className="min-w-0 flex-1">
        {message.traces.length ? (
          <div className="mb-1.5">
            <button
              type="button"
              onClick={() => setShowTrace((value) => !value)}
              className="inline-flex items-center gap-1.5 text-xs text-faint transition-colors hover:text-ink"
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
                    className="border-l border-line pl-2 text-xs text-faint"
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
          <div className="rounded-md border border-danger/25 bg-danger-soft px-3 py-2 text-sm text-danger">
            {message.error}
          </div>
        ) : message.content ? (
          <Markdown hideCitations>
            {withMentions(withoutPartialMarker(message.content), message.mentions)}
          </Markdown>
        ) : null}
        {message.changes?.length ? (
          <ul className="mt-2 space-y-1">
            {message.changes.map((change, index) => (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: changes are append-only
                key={index}
                className="flex items-center gap-1.5 text-xs text-muted"
              >
                <Check className="h-3 w-3 text-success" />
                {change.summary}
                {change.objectId ? (
                  <Link
                    to="/objects/$id"
                    params={{ id: change.objectId }}
                    className="text-accent hover:underline"
                  >
                    Open
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        {!message.streaming && message.content ? (
          <div className="mt-1.5 flex items-center gap-3 text-xs text-faint">
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(withoutMarkers(message.content)).then(() => {
                  setCopied(true)
                  window.setTimeout(() => setCopied(false), 1500)
                })
              }}
              className="inline-flex items-center gap-1 transition-colors hover:text-ink"
            >
              {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
            {onRetry ? (
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1 transition-colors hover:text-ink"
              >
                <RotateCcw className="h-3 w-3" />
                Try again
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

/** Questions that follow from what the answer touched, worked out from the items themselves. */
function FollowUps({
  mentions,
  onAsk,
}: {
  mentions: Mention[]
  onAsk: (question: string) => void
}): React.ReactElement | null {
  const queries = useQueries({
    queries: mentions.slice(0, 6).map((mention) => ({
      queryKey: ['object', mention.id],
      queryFn: () => api.object(mention.id),
      staleTime: 60_000,
    })),
  })
  const items = queries.flatMap((query) => (query.data ? [query.data.object] : []))
  const people = items.filter((item) => item.typeKeys.some((key) => key.includes('person')))
  const questions: string[] = []
  const [first, second] = items
  if (first && second) questions.push(`How are ${first.label} and ${second.label} connected?`)
  const person = people[0]
  if (person) questions.push(`What is still open with ${person.label}?`)
  const other = items.find((item) => item.id !== person?.id && item.id !== first?.id) ?? first
  if (other) questions.push(`What else is connected to ${other.label}?`)
  const unique = [...new Set(questions)].slice(0, 3)
  if (!unique.length) return null
  return (
    <div className="flex flex-wrap gap-1.5 pl-8">
      {unique.map((question) => (
        <button
          key={question}
          type="button"
          onClick={() => onAsk(question)}
          className="rounded-full border border-line bg-panel px-3 py-1 text-left text-xs text-ink-soft transition-colors hover:border-line-strong hover:text-ink"
        >
          {question}
        </button>
      ))}
    </div>
  )
}

export function Conversation({
  initialQuestion,
  onQuestionConsumed,
  onClose,
}: {
  initialQuestion?: string | undefined
  onQuestionConsumed?: (() => void) | undefined
  onClose?: (() => void) | undefined
}): React.ReactElement {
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

  // Leaving the page cancels the request. Resetting here also lets a remount
  // (React StrictMode in development) send the initial question again.
  React.useEffect(
    () => () => {
      abortRef.current?.abort()
      consumed.current = null
      setMessages([])
    },
    [],
  )

  // biome-ignore lint/correctness/useExhaustiveDependencies: follow new messages and status text
  React.useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [messages, statusText])

  const send = React.useCallback(
    async (question: string, base: ChatMessage[] = messages) => {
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
      const previous = base
        .slice(-20)
        .map((message) => ({ role: message.role, content: message.content.slice(0, 30_000) }))
      setMessages([...base, userMessage, assistant])
      setInput('')
      setBusy(true)
      setStatusText('Looking through your notes…')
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
                content: '',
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
            } else if (event.type === 'change') {
              update((message) => ({
                ...message,
                changes: [
                  ...(message.changes ?? []),
                  {
                    summary: event.summary,
                    ...(event.objectId ? { objectId: event.objectId } : {}),
                  },
                ],
              }))
            } else if (event.type === 'text') {
              update((message) => ({ ...message, content: message.content + event.delta }))
            } else if (event.type === 'done') {
              update((message) => ({
                ...message,
                content: event.text || message.content,
                citations: event.citations,
                ...(event.mentions ? { mentions: event.mentions } : {}),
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

  const lastMentions = messages.at(-1)?.mentions ?? []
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
      <div className={'rounded-lg border border-line bg-panel p-6'}>
        <Spinner />
      </div>
    )
  }
  if (disabled) {
    return (
      <div className={'rounded-lg border border-line bg-panel p-5'}>
        <div className="flex items-start gap-2.5">
          <Sparkles className="mt-0.5 h-4 w-4 text-faint" />
          <div>
            <p className="text-sm text-ink">
              {status.data?.ai.configured ? 'The model is offline' : 'No model is set up'}
            </p>
            <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted">
              Saving, searching and browsing all work without one. Connect a model to ask questions.
            </p>
            <div className="mt-3 flex items-center gap-3">
              <Link to="/settings" className="text-xs text-accent hover:underline">
                Model settings
              </Link>
              {onClose ? (
                <button
                  type="button"
                  onClick={onClose}
                  className="text-xs text-muted hover:text-ink"
                >
                  Back to writing
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col">
      <div className="space-y-5">
        {messages.length === 0 ? (
          <div className="border-l border-line pl-4">
            <div className="flex items-center gap-2 text-xs text-faint">
              <Sparkles className="h-3 w-3" />
              Talk to your notes
            </div>
            <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-muted">
              Ask anything, or just tell me something and I’ll save it, fix what’s unclear and keep
              track of what’s still open.
            </p>
            <div className="mt-4 flex flex-wrap gap-1.5">
              {SUGGESTIONS.slice(0, 3).map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => void send(suggestion)}
                  className="rounded-full border border-line bg-panel px-3 py-1.5 text-left text-xs text-ink-soft transition-colors hover:border-line-strong hover:text-ink"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {messages.map((message, index) => {
          const question = messages[index - 1]
          const last = index === messages.length - 1
          return (
            <Message
              key={message.id}
              message={message}
              onRetry={
                last && !busy && message.role === 'assistant' && question
                  ? () => void send(question.content, messages.slice(0, index - 1))
                  : undefined
              }
            />
          )
        })}
        {lastMentions.length && !busy ? (
          <FollowUps mentions={lastMentions} onAsk={(question) => void send(question)} />
        ) : null}
        {statusText ? (
          <div className="flex items-center gap-2 pl-8 text-xs text-muted">
            <Spinner className="h-3 w-3" />
            {statusText}
          </div>
        ) : null}
        <div ref={bottomRef} className="scroll-mb-40" />
      </div>

      {citationIds.length > 0 && !busy ? (
        <div className="mt-4 border-t border-line pt-3">
          <div className="section-title mb-2">Sources</div>
          <div className="flex flex-wrap gap-1.5">
            {citationQueries.map((query, index) => {
              const id = citationIds[index]
              if (!id) return null
              return (
                <ObjectLink
                  key={id}
                  id={id}
                  className="inline-flex items-center gap-1.5 rounded border border-line bg-panel px-2 py-1 text-xs text-ink-soft hover:border-line-strong"
                >
                  {query.data?.object.label ?? 'object'}
                  {query.data?.object.typeLabels?.[0] ? (
                    <span className="text-xs text-faint">{query.data.object.typeLabels[0]}</span>
                  ) : null}
                </ObjectLink>
              )
            })}
          </div>
        </div>
      ) : null}

      {/* The conversation scrolls with the page; the box to write in stays within reach, above the
          tab bar on a phone. */}
      <form
        className="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-10 mt-4 bg-canvas/90 pb-1 pt-2 backdrop-blur-md sm:bottom-0"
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
            placeholder="Ask about people, plans, history, ideas…"
            aria-label="Your question"
            rows={1}
            className="max-h-36 min-h-[38px] resize-none border-0 bg-transparent py-2 text-sm shadow-none focus:ring-0"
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
        <div className="mt-1 flex items-center justify-between px-0.5 text-xs text-faint">
          <span className="inline-flex items-center gap-1">
            <CornerDownLeft className="h-2.5 w-2.5" /> Tell me anything. I’ll save it and sort it
            out
          </span>
          {onClose ? (
            <button type="button" onClick={onClose} className="hover:text-ink">
              Back to writing
            </button>
          ) : null}
        </div>
      </form>
    </div>
  )
}
