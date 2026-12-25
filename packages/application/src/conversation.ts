import type { Database } from '@datum/database'
import { type Kysely, sql } from 'kysely'
import type { ServiceContext } from './context'

/** A pause this long ends a sitting: what is said after it starts afresh. */
export const SITTING_GAP_MS = 6 * 60 * 60 * 1000

/** What a reply carries besides its words. */
export interface ReplyDetails {
  opening?: boolean
  citations?: string[]
  mentions?: Array<{ id: string; start: number; end: number }>
  changes?: Array<{ summary: string; objectId?: string }>
  /** Pending findings this reply put in front of the owner, who may settle them next. */
  offered?: string[]
  /** What the owner's words already served as: an answer or a correction, with what it was about. */
  served?: string
  /** The open question this reply had in mind and, if it asked anything, has asked. */
  asked?: string
  /** On the owner's message: how many times its note was let go, so keeping it makes a new one. */
  letGo?: number
  error?: string
}

export interface StoredMessage {
  id: string
  seq: string
  role: 'owner' | 'datum'
  content: string
  state: 'complete' | 'writing' | 'stopped' | 'failed'
  replyTo: string | null
  keeping: 'deciding' | 'kept' | 'passing' | null
  sourceId: string | null
  aboutId: string | null
  details: ReplyDetails
  createdAt: Date
}

interface MessageRow {
  id: string
  seq: string
  role: StoredMessage['role']
  content: string
  state: StoredMessage['state']
  reply_to: string | null
  keeping: StoredMessage['keeping']
  source_id: string | null
  about_id: string | null
  details: unknown
  created_at: Date
}

function stored(row: MessageRow): StoredMessage {
  return {
    id: row.id,
    seq: String(row.seq),
    role: row.role,
    content: row.content,
    state: row.state,
    replyTo: row.reply_to,
    keeping: row.keeping,
    sourceId: row.source_id,
    aboutId: row.about_id,
    details: (typeof row.details === 'string'
      ? JSON.parse(row.details)
      : (row.details ?? {})) as ReplyDetails,
    createdAt: new Date(row.created_at),
  }
}

const one = (rows: readonly MessageRow[]): StoredMessage => {
  const row = rows[0]
  if (!row) throw Object.assign(new Error('Message not found'), { code: 'NOT_FOUND' })
  return stored(row)
}

/** Stores what the owner said, word for word, before anything is made of it. */
export async function sayToDatum(
  context: ServiceContext,
  input: { text: string; aboutId?: string },
): Promise<StoredMessage> {
  const rows = await sql<MessageRow>`
    INSERT INTO conversation_messages (role, content, keeping, about_id)
    VALUES ('owner', ${input.text}, 'deciding', ${input.aboutId ?? null})
    RETURNING *
  `.execute(context.db)
  return one(rows.rows)
}

/** Opens the reply to a message, replacing an earlier one when the owner asks again. */
export async function beginReply(
  context: ServiceContext,
  messageId: string,
): Promise<StoredMessage> {
  return context.db.transaction().execute(async (tx) => {
    await tx.deleteFrom('conversation_messages').where('reply_to', '=', messageId).execute()
    const rows = await sql<MessageRow>`
      INSERT INTO conversation_messages (role, content, state, reply_to)
      VALUES ('datum', '', 'writing', ${messageId})
      RETURNING *
    `.execute(tx)
    return one(rows.rows)
  })
}

/** Closes a reply. Null when the message was removed while the reply was being written. */
export async function finishReply(
  context: ServiceContext,
  replyId: string,
  input: { text: string; state: 'complete' | 'stopped' | 'failed'; details: ReplyDetails },
): Promise<StoredMessage | null> {
  const rows = await sql<MessageRow>`
    UPDATE conversation_messages
       SET content = ${input.text}, state = ${input.state},
           details = ${JSON.stringify(input.details)}::jsonb
     WHERE id = ${replyId} AND state = 'writing'
    RETURNING *
  `.execute(context.db)
  return rows.rows[0] ? stored(rows.rows[0]) : null
}

/**
 * Stores what Datum says first when the owner comes back. An earlier opening nobody answered is
 * replaced, so openings never pile up.
 */
export async function openWith(
  context: ServiceContext,
  input: { text: string; details: ReplyDetails; after: string | null },
): Promise<StoredMessage | null> {
  return context.db.transaction().execute(async (tx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext('datum.conversation_opening'))`.execute(tx)
    const last = (await latest(tx, 1))[0]
    // The owner spoke, or another window opened, while the words were being found.
    if ((last?.id ?? null) !== input.after) return null
    if (last?.details.opening) {
      await tx.deleteFrom('conversation_messages').where('id', '=', last.id).execute()
    }
    const rows = await sql<MessageRow>`
      INSERT INTO conversation_messages (role, content, details)
      VALUES ('datum', ${input.text}, ${JSON.stringify({ ...input.details, opening: true })}::jsonb)
      RETURNING *
    `.execute(tx)
    return one(rows.rows)
  })
}

async function latest(
  db: Kysely<Database>,
  limit: number,
  before?: string,
): Promise<StoredMessage[]> {
  const rows = await sql<MessageRow>`
    SELECT * FROM conversation_messages
     ${before ? sql`WHERE seq < (SELECT seq FROM conversation_messages WHERE id = ${before})` : sql``}
     ORDER BY seq DESC LIMIT ${limit}
  `.execute(db)
  return rows.rows.map(stored)
}

/** The latest messages, or those before one of them, oldest first. */
export async function conversationBefore(
  context: ServiceContext,
  options: { before?: string; limit: number },
): Promise<StoredMessage[]> {
  return (await latest(context.db, options.limit, options.before)).reverse()
}

export async function conversationMessage(
  context: ServiceContext,
  id: string,
): Promise<StoredMessage | null> {
  const rows = await sql<MessageRow>`
    SELECT * FROM conversation_messages WHERE id = ${id}
  `.execute(context.db)
  return rows.rows[0] ? stored(rows.rows[0]) : null
}

/** Ties a message to the note it became, or lets it pass as talk. */
export async function settleKeeping(
  context: ServiceContext,
  messageId: string,
  sourceId: string | null,
): Promise<void> {
  await sql`
    UPDATE conversation_messages
       SET keeping = ${sourceId ? 'kept' : 'passing'}, source_id = ${sourceId},
           details = CASE WHEN source_id IS NOT NULL AND ${sourceId}::uuid IS NULL
             THEN jsonb_set(details, '{letGo}', to_jsonb(COALESCE((details->>'letGo')::int, 0) + 1))
             ELSE details END
     WHERE id = ${messageId} AND role = 'owner'
  `.execute(context.db)
}

/** The capture thread of the current sitting, so notes said together are read together. */
export async function sittingThread(
  context: ServiceContext,
  message: StoredMessage,
): Promise<string | null> {
  const rows = await sql<{ thread_id: string | null }>`
    SELECT s.thread_id
      FROM conversation_messages m
      JOIN sources s ON s.id = m.source_id
     WHERE m.seq < ${message.seq}
       AND m.created_at > ${new Date(message.createdAt.getTime() - SITTING_GAP_MS)}
     ORDER BY m.seq DESC
     LIMIT 1
  `.execute(context.db)
  return rows.rows[0]?.thread_id ?? null
}

/**
 * What was said just before a message that became a note, in the same sitting and oldest first.
 * It lets a reader understand "he" or "yes, that one"; it is never something to learn from.
 */
export async function exchangeBefore(
  context: ServiceContext,
  sourceId: string,
): Promise<StoredMessage[] | null> {
  const note = await context.db
    .selectFrom('conversation_messages')
    .select(['id', 'created_at'])
    .where('source_id', '=', sourceId)
    .executeTakeFirst()
  if (!note) return null
  const earliest = (note.created_at as unknown as Date).getTime() - SITTING_GAP_MS
  return (await conversationBefore(context, { before: note.id, limit: 10 })).filter(
    (message) => message.createdAt.getTime() >= earliest && message.content.trim(),
  )
}

/** Whether something was said a moment ago of which it is not decided yet if it becomes a note. */
export async function stillDeciding(db: Kysely<Database>): Promise<boolean> {
  const rows = await sql`
    SELECT 1 FROM conversation_messages
     WHERE role = 'owner' AND keeping = 'deciding' AND created_at > now() - interval '2 minutes'
     LIMIT 1
  `.execute(db)
  return rows.rows.length > 0
}

/** Messages still undecided when the process stopped, oldest first. */
export async function undecidedMessages(db: Kysely<Database>): Promise<StoredMessage[]> {
  const rows = await sql<MessageRow>`
    SELECT * FROM conversation_messages
     WHERE role = 'owner' AND keeping = 'deciding'
     ORDER BY seq
  `.execute(db)
  return rows.rows.map(stored)
}

/** The reply to a message, if there is one. */
export async function replyTo(
  context: ServiceContext,
  messageId: string,
): Promise<StoredMessage | null> {
  const rows = await sql<MessageRow>`
    SELECT * FROM conversation_messages WHERE reply_to = ${messageId}
  `.execute(context.db)
  return rows.rows[0] ? stored(rows.rows[0]) : null
}

/** Removes a message with its reply. A note it became is deleted separately, and takes it along. */
export async function forgetMessage(context: ServiceContext, id: string): Promise<void> {
  await context.db.deleteFrom('conversation_messages').where('id', '=', id).execute()
}

/** Replies cut off when the process stopped are closed, so none waits forever. */
export async function closeInterruptedReplies(db: Kysely<Database>): Promise<void> {
  await sql`
    UPDATE conversation_messages
       SET state = 'failed',
           details = jsonb_build_object('error', 'Datum was restarted before it could answer.')
     WHERE state = 'writing'
  `.execute(db)
}
