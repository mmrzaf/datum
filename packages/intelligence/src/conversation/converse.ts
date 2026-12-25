import {
  type ReplyDetails,
  type ServiceContext,
  SITTING_GAP_MS,
  type StoredMessage,
} from '@datum/application'
import type { ConversationEvent } from '@datum/contracts'
import type { AiProvider, ChatMessage, ChatResponse } from '../provider'
import { contentWords, intersect } from '../resolve/decide'
import {
  type ActionHooks,
  type ActionTurn,
  actionTools,
  describeProposal,
  runAction,
} from './actions'
import { buildBriefing, formatNow, ownerName } from './briefing'
import { SOURCE_MARKER, tidyMarkers, withoutMarkers } from './markers'
import { mentionsFor } from './mentions'
import { briefed, conversationPrompt } from './prompt'
import { executeTool, LOOKUP_TOOLS } from './tools'

/** Messages of the conversation the model sees word for word. */
const HISTORY = 24
/** A long text is read in the background; the reply needs only how it begins. */
const SAID_CHARACTERS = 8_000
const CALLS_PER_STEP = 8

export type TurnEvent = Extract<ConversationEvent, { type: 'looking' | 'text' | 'change' }>

export interface TurnResult {
  text: string
  state: 'complete' | 'stopped' | 'failed'
  details: ReplyDetails
}

export interface TurnInput {
  text: string
  aboutId?: string | null
  /** A pending finding the owner opened the conversation from. */
  findingId?: string | null
  /** What was said before, oldest first. */
  history: readonly StoredMessage[]
}

/** What a lookup is, for the owner to read while it runs. */
const LOOKING: Record<string, string> = {
  agenda: 'Checking your dates',
  waiting: 'Checking what is waiting for you',
  knowledge_search: 'Looking through your notes',
  knowledge_dossier: 'Thinking it all through',
  knowledge_query: 'Checking the details',
  knowledge_inspect: 'Checking the details',
  knowledge_traverse: 'Seeing how things connect',
  knowledge_path: 'Seeing how things connect',
}

/**
 * One reply. The briefing is ready before the model is asked, so an ordinary answer starts at
 * once; lookups are for what the briefing does not hold. What the owner said is kept elsewhere:
 * a reply never waits for it and never writes it.
 */
export async function* converse(
  context: ServiceContext,
  provider: AiProvider,
  input: TurnInput,
  options: {
    maxSteps?: number
    signal?: AbortSignal
    hooks?: ActionHooks
    /** The moment of the conversation; defaults to the current time. */
    now?: Date
  } = {},
): AsyncGenerator<TurnEvent, TurnResult> {
  const now = options.now ?? new Date()
  const signal = options.signal
  const history = input.history.filter((message) => message.content.trim()).slice(-HISTORY)
  const previous = history.at(-1)
  // Only what the reply right before this message put in front of the owner can be settled by it.
  const offered = [
    ...(input.findingId ? [input.findingId] : []),
    ...((previous?.role === 'datum' && previous.details.offered) || []),
  ]
  const settling = Boolean(options.hooks) && offered.length > 0
  const details: ReplyDetails = {}
  const changes: NonNullable<ReplyDetails['changes']> = []
  const known = new Set<string>()
  let written = ''
  const result = (state: TurnResult['state'], text: string): TurnResult => ({
    text,
    state,
    details: { ...details, ...(changes.length ? { changes } : {}) },
  })
  try {
    const [briefing, name] = await Promise.all([
      // While something can be settled, no note is read, so nothing written in one can decide it.
      settling
        ? shownFindings(context, offered, now)
        : buildBriefing(context, provider, {
            about: [previous?.role === 'datum' ? withoutMarkers(previous.content) : '', input.text]
              .join('\n')
              .slice(-2_000),
            now,
            seenSourceIds: history.flatMap((message) => message.sourceId ?? []),
            aboutId: input.aboutId ?? null,
            askedQuestionId: (previous?.role === 'datum' && previous.details.asked) || null,
            askedBefore: history.flatMap((message) => message.details.asked ?? []),
          }),
      ownerName(context),
    ])
    for (const id of briefing.objectIds) known.add(id)
    const turn: ActionTurn = {
      said: input.text,
      offered: new Set(offered),
      readNotes: !settling,
      questionId: briefing.question?.id ?? null,
      details,
    }
    const acting = options.hooks
      ? actionTools({ settling, asking: briefing.question !== null })
      : []
    const actions = new Set(acting.map((tool) => tool.function.name))
    const tools = [...LOOKUP_TOOLS, ...acting]
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: conversationPrompt(context, {
          ownerName: name,
          canSettle: Boolean(options.hooks),
          settling,
        }),
      },
      ...asChat(history, context.timezone),
      { role: 'user', content: briefed(briefing.text, excerptOf(input.text)) },
    ]
    const maxSteps = Math.max(1, Math.min(options.maxSteps ?? 8, 20))
    for (let step = 1; step <= maxSteps + 1; step += 1) {
      if (signal?.aborted) return result('stopped', tidyMarkers(written.trim()))
      written = ''
      const last = step > maxSteps
      if (last) {
        messages.push({
          role: 'user',
          content:
            'Answer now from what you have, without looking anything else up. Say what you could not find.',
        })
      }
      const response = yield* say(
        provider,
        { messages, ...(last ? {} : { tools }), temperature: 0.4, ...(signal ? { signal } : {}) },
        (text) => {
          written += text
        },
      )
      if (response.toolCalls.length && !last) {
        messages.push({
          role: 'assistant',
          content: response.content || null,
          tool_calls: response.toolCalls,
        })
        for (const [index, call] of response.toolCalls.entries()) {
          const tool = call.function.name
          if (index >= CALLS_PER_STEP) {
            // Every call needs an answer, or the next request is malformed.
            messages.push({
              role: 'tool',
              tool_call_id: call.id,
              content: JSON.stringify({ error: 'Too many lookups at once; ask again if needed' }),
            })
            continue
          }
          yield { type: 'looking', label: LOOKING[tool] ?? 'Thinking' }
          written = ''
          if (signal?.aborted) return result('stopped', '')
          let outcome: Awaited<ReturnType<typeof runAction>>
          if (options.hooks && actions.has(tool)) {
            outcome = await runAction(context, tool, call.function.arguments, options.hooks, turn)
          } else {
            outcome = await executeTool(context, provider, tool, call.function.arguments, now)
            turn.readNotes = true
          }
          for (const id of outcome.objectIds) known.add(id.toLowerCase())
          if (outcome.change) {
            const change = {
              summary: outcome.change,
              ...(outcome.changeObjectId ? { objectId: outcome.changeObjectId } : {}),
            }
            changes.push(change)
            yield { type: 'change', ...change }
          }
          messages.push({ role: 'tool', tool_call_id: call.id, content: outcome.content })
        }
        continue
      }
      const text = tidyMarkers(response.content.trim())
      if (!text) {
        details.error = 'No answer came back. Try again.'
        return result('failed', '')
      }
      details.citations = citationsIn(text, known)
      if (
        briefing.question &&
        briefing.question.id !== previous?.details.asked &&
        asksAbout(text, briefing.question)
      ) {
        details.asked = briefing.question.id
      }
      const mentions = await mentionsFor(context, text, known).catch(() => [])
      if (mentions.length) details.mentions = mentions
      return result('complete', text)
    }
    return result('failed', '')
  } catch (error) {
    if (signal?.aborted) return result('stopped', tidyMarkers(written.trim()))
    details.error = plainError(error)
    return result('failed', tidyMarkers(written.trim()))
  }
}

/** What the owner has in front of them to decide, in place of everything else. */
async function shownFindings(
  context: ServiceContext,
  ids: readonly string[],
  now: Date,
): Promise<{ text: string; objectIds: string[]; question: null }> {
  const findings = await Promise.all(ids.map((id) => describeProposal(context, id)))
  const waiting = findings.filter((finding) => finding?.status === 'pending')
  return {
    text: `NOW\n${formatNow(now, context.timezone)}\n\nSHOWN TO THEM, WAITING FOR THEIR DECISION\n${
      waiting.map((finding) => JSON.stringify(finding)).join('\n') || 'Nothing any more.'
    }`,
    objectIds: [],
    question: null,
  }
}

/** Asks the model, passing its words on as they are written when it can stream. */
async function* say(
  provider: AiProvider,
  request: Parameters<AiProvider['chat']>[0],
  onText: (text: string) => void,
): AsyncGenerator<TurnEvent, ChatResponse> {
  if (!provider.chatStream) {
    const response = await provider.chat(request)
    if (response.content && !response.toolCalls.length) {
      onText(response.content)
      yield { type: 'text', delta: response.content }
    }
    return response
  }
  const stream = provider.chatStream(request)
  for (;;) {
    const next = await stream.next()
    if (next.done) return next.value
    onText(next.value)
    yield { type: 'text', delta: next.value }
  }
}

function excerptOf(text: string): string {
  if (text.length <= SAID_CHARACTERS) return text
  return `${text.slice(0, SAID_CHARACTERS)}\n[It goes on: ${text.length.toLocaleString('en')} characters in all, being read in the background.]`
}

/** The conversation as chat turns; each sitting begins with when it was. */
function asChat(history: readonly StoredMessage[], timezone: string): ChatMessage[] {
  let before: Date | null = null
  return history.map((message) => {
    const fresh = !before || message.createdAt.getTime() - before.getTime() > SITTING_GAP_MS
    before = message.createdAt
    if (message.role === 'datum') {
      return { role: 'assistant', content: withoutMarkers(message.content) }
    }
    return {
      role: 'user',
      content: `${fresh ? `[${formatNow(message.createdAt, timezone)}]\n` : ''}${message.content.slice(0, SAID_CHARACTERS)}`,
    }
  })
}

/**
 * Whether a reply asks the open question. Any other question it ends on must not pass for it, or a
 * plain "yes" to that one would settle this one.
 */
export function asksAbout(
  reply: string,
  open: { question: string; candidates: readonly string[] },
): boolean {
  const about = contentWords([open.question, ...open.candidates].join('\n'))
  const asked = withoutMarkers(reply).match(/[^.!?\n]*\?/g) ?? []
  return asked.some((sentence) => intersect(contentWords(sentence), about).length > 0)
}

export function citationsIn(text: string, known: ReadonlySet<string>): string[] {
  const ids = [...text.matchAll(SOURCE_MARKER)].flatMap((match) => match[1]?.toLowerCase() ?? [])
  return [...new Set(ids)].filter((id) => known.has(id))
}

function plainError(error: unknown): string {
  switch ((error as { code?: string }).code) {
    case 'AI_TIMEOUT':
      return 'That took too long. Try again.'
    case 'AI_UNAVAILABLE':
      return 'The model can’t be reached right now. What you said is safe, and I’ll catch up as soon as it is back.'
    case 'AI_SETUP':
      return 'The model turned down the key, address or name it was set up with. What you said is safe; check the setup and try again.'
    case 'AI_LIMIT':
      return 'The model has used up its allowance for now. What you said is safe, and I’ll catch up as soon as it is back.'
    default:
      return 'Something went wrong while answering. Try again.'
  }
}
