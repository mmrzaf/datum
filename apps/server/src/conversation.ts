import {
  beginReply,
  captureSource,
  conversationBefore,
  conversationMessage,
  finishReply,
  forgetMessage,
  objectLabels,
  openWith,
  runCommands,
  type ServiceContext,
  SITTING_GAP_MS,
  type StoredMessage,
  settleKeeping,
  sittingThread,
} from '@datum/application'
import {
  type ConversationEvent,
  type ConversationMessage,
  type ConversationSayRequest,
  DatumError,
  runCommandsRequestSchema,
  type TrailEntry,
} from '@datum/contracts'
import { composeOpening, converse } from '@datum/intelligence'
import { queueInterpretation } from './service'
import { afterWrite, type ServerServices } from './service-context'
import { trailEntries } from './trail'

/** Longer than anything said in passing: kept without asking whether it is worth keeping. */
const PLAINLY_A_NOTE = 1_500
const HISTORY = 24

/** A reply being written. */
interface Turn {
  messageId: string | null
  stop: AbortController
}

/**
 * Replies being written in this process. A reply belongs to the conversation, not to the page that
 * asked for it: it is finished and stored when the owner looks away, and only Stop ends it early.
 * One is written at a time, because each answers the last thing said.
 */
export class ConversationTurns {
  private current: Turn | null = null
  private finished: Promise<unknown> = Promise.resolve()
  private openingTriedAt = 0

  constructor(
    private readonly services: ServerServices,
    /** The time of the conversation; an evaluation lives through days in minutes. */
    private readonly clock: () => Date = () => new Date(),
  ) {}

  stop(messageId: string): boolean {
    if (this.current?.messageId !== messageId) return false
    this.current.stop.abort()
    return true
  }

  async shutdown(): Promise<void> {
    this.current?.stop.abort()
    await this.finished
  }

  /**
   * Runs one exchange, telling `emit` as it goes. The turn is taken before `take` stores anything,
   * so a message is never stored and then refused an answer.
   */
  async exchange(
    context: ServiceContext,
    take: () => Promise<StoredMessage>,
    emit: (event: ConversationEvent) => void,
    options: { findingId?: string; canSettle: boolean },
  ): Promise<void> {
    if (this.current) throw new DatumError('CONFLICT', 'Datum is still answering')
    const turn: Turn = { messageId: null, stop: new AbortController() }
    this.current = turn
    const run = (async () => {
      const message = await take()
      turn.messageId = message.id
      const { provider } = this.services
      if (!provider) {
        emit({ type: 'reply', message: null })
        return
      }
      await this.write(context, provider, turn, message, emit, options)
    })().finally(() => {
      this.current = null
    })
    this.finished = run.catch(() => undefined)
    await run
  }

  /**
   * What Datum says first when the owner comes back after a while, or null: when they were just
   * here, when nothing is worth bringing up, and when they spoke before the words were found.
   */
  async open(context: ServiceContext): Promise<StoredMessage | null> {
    const now = this.clock()
    const { provider } = this.services
    if (!provider || this.current) return null
    const history = await conversationBefore(context, { limit: HISTORY })
    const last = history.at(-1)
    const recent = (at: number) => now.getTime() - at < SITTING_GAP_MS
    if ((last && recent(last.createdAt.getTime())) || recent(this.openingTriedAt)) return null
    this.openingTriedAt = now.getTime()
    const opening = await composeOpening(context, provider, { history, now })
    if (!opening) return null
    return openWith(context, {
      text: opening.text,
      details: { citations: opening.citations, mentions: opening.mentions },
      after: last?.id ?? null,
    })
  }

  private async write(
    context: ServiceContext,
    provider: NonNullable<ServerServices['provider']>,
    turn: Turn,
    message: StoredMessage,
    emit: (event: ConversationEvent) => void,
    options: { findingId?: string; canSettle: boolean },
  ): Promise<void> {
    const reply = await beginReply(context, message.id)
    const writing = converse(
      context,
      provider,
      {
        text: message.content,
        aboutId: message.aboutId,
        findingId: options.findingId ?? null,
        history: await conversationBefore(context, { before: message.id, limit: HISTORY }),
      },
      {
        now: this.clock(),
        maxSteps: this.services.config.ai.conversationMaxSteps,
        signal: turn.stop.signal,
        ...(options.canSettle
          ? {
              hooks: {
                afterWrite: (ids) => afterWrite(this.services, ids),
                readAgain: async (sourceRevisionId) => {
                  await queueInterpretation(this.services, context, sourceRevisionId)
                },
                revise: async (proposalId, instruction) => {
                  await this.services.jobs.enqueue({
                    kind: 'finding.revise',
                    dedupeKey: `revise:${proposalId}`,
                    payload: { proposalId, instruction, messageId: message.id },
                  })
                },
              },
            }
          : {}),
      },
    )
    for (;;) {
      const next = await writing.next()
      if (!next.done) {
        emit(next.value)
        continue
      }
      const stored = await finishReply(context, reply.id, next.value)
      if (next.value.state === 'complete') await this.services.jobs.resume()
      emit({
        type: 'reply',
        message: stored ? ((await presentMessages(context, [stored]))[0] ?? null) : null,
      })
      return
    }
  }
}

/**
 * Has it decided, off the reply's path, whether a message becomes a note. With no model to ask,
 * everything said is kept: nothing the owner tells Datum may depend on a model being there.
 */
export async function decideKeeping(
  services: ServerServices,
  context: ServiceContext,
  message: StoredMessage,
): Promise<void> {
  if (message.keeping !== 'deciding') return
  if (!services.provider) {
    await keepMessage(services, context, message)
    return
  }
  await services.jobs.enqueue({
    kind: 'conversation.keep',
    dedupeKey: `keep:${message.id}`,
    payload: { messageId: message.id },
  })
}

/** Whether the message is a note whatever a model would say. */
export function plainlyANote(request: ConversationSayRequest): boolean {
  return request.text.length >= PLAINLY_A_NOTE || !!request.attachmentIds?.length || !!request.title
}

/**
 * Makes a note of what the owner said, word for word, and queues reading it. Repeating it for the
 * same message changes nothing.
 */
export async function keepMessage(
  services: ServerServices,
  context: ServiceContext,
  message: StoredMessage,
  extra: { title?: string; attachmentIds?: string[] } = {},
): Promise<string> {
  if (message.sourceId) return message.sourceId
  const threadId = await sittingThread(context, message)
  const captured = await captureSource(context, {
    text: message.content,
    sourceKind: 'capture',
    interpret: true,
    recordedAt: message.createdAt.toISOString(),
    idempotencyKey: `conversation:${message.id}:${message.details.letGo ?? 0}`,
    ...(extra.title ? { title: extra.title } : {}),
    ...(extra.attachmentIds?.length ? { attachmentIds: extra.attachmentIds } : {}),
    ...(threadId ? { threadId } : {}),
    ...(message.aboutId ? { contextObjectIds: [message.aboutId] } : {}),
  })
  await settleKeeping(context, message.id, captured.sourceId)
  await afterWrite(services, [captured.sourceId])
  if (!captured.idempotentReplay) {
    await queueInterpretation(services, context, captured.sourceRevisionId)
  }
  return captured.sourceId
}

/** Lets a message pass as talk: the note goes with all that was read from it, the words stay. */
export async function letPass(
  services: ServerServices,
  context: ServiceContext,
  message: StoredMessage,
): Promise<void> {
  await services.jobs.cancel({ dedupeKey: `keep:${message.id}` })
  await settleKeeping(context, message.id, null)
  if (message.sourceId) await deleteNote(services, context, message.sourceId)
}

/** Removes a message and its reply, with the note it became and all that was read from it. */
export async function removeMessage(
  services: ServerServices,
  context: ServiceContext,
  message: StoredMessage,
): Promise<void> {
  await services.jobs.cancel({ dedupeKey: `keep:${message.id}` })
  await forgetMessage(context, message.id)
  if (message.sourceId) await deleteNote(services, context, message.sourceId)
}

async function deleteNote(
  services: ServerServices,
  context: ServiceContext,
  sourceId: string,
): Promise<void> {
  await runCommands(
    context,
    runCommandsRequestSchema.parse({
      idempotencyKey: `conversation:drop:${sourceId}`,
      commands: [
        { kind: 'deleteObject', objectId: sourceId, mode: 'cascade', confirmDependents: true },
      ],
    }),
  )
  await afterWrite(services, [sourceId])
}

export async function requireMessage(
  context: ServiceContext,
  id: string,
  role?: StoredMessage['role'],
): Promise<StoredMessage> {
  const message = await conversationMessage(context, id)
  if (!message || (role && message.role !== role)) {
    throw new DatumError('NOT_FOUND', 'Message not found')
  }
  return message
}

/** Stored messages as the conversation shows them, each note with how far reading has come. */
export async function presentMessages(
  context: ServiceContext,
  messages: readonly StoredMessage[],
): Promise<ConversationMessage[]> {
  const sourceIds = messages.flatMap((message) => message.sourceId ?? [])
  const aboutIds = messages.flatMap((message) => message.aboutId ?? [])
  const [entries, labels] = await Promise.all([
    trailEntries(context, { sourceIds }),
    aboutIds.length
      ? objectLabels(context.db, aboutIds)
      : Promise.resolve(new Map<string, string>()),
  ])
  const byId = new Map<string, TrailEntry>(entries.map((entry) => [entry.source.id, entry]))
  return messages.map((message) => ({
    id: message.id,
    role: message.role,
    text: message.content,
    state: message.state,
    createdAt: message.createdAt.toISOString(),
    replyTo: message.replyTo,
    about: message.aboutId
      ? { id: message.aboutId, label: labels.get(message.aboutId) ?? 'something removed' }
      : null,
    note: message.keeping
      ? {
          keeping: message.keeping,
          entry: message.sourceId ? (byId.get(message.sourceId) ?? null) : null,
        }
      : null,
    opening: message.details.opening ?? false,
    citations: message.details.citations ?? [],
    mentions: message.details.mentions ?? [],
    changes: message.details.changes ?? [],
    error: message.details.error ?? null,
  }))
}
