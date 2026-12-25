import { z } from 'zod'
import type { TrailEntry } from './api-capture'

/** What the owner can say in one go; anything longer is a document to import. */
export const conversationSayRequestSchema = z.object({
  text: z.string().trim().min(1).max(1_000_000),
  /** A name for a long text or a file, used as the title of the note it becomes. */
  title: z.string().trim().max(300).optional(),
  attachmentIds: z.array(z.uuid()).max(20).optional(),
  /** The item the owner was looking at when they started talking. */
  aboutId: z.uuid().optional(),
  /** A pending finding the owner opened the conversation from, so it can be settled here. */
  findingId: z.uuid().optional(),
})

export const conversationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(40),
  before: z.uuid().optional(),
})

export const conversationStopRequestSchema = z.object({ messageId: z.uuid() })

export const conversationKeepRequestSchema = z.object({ keep: z.boolean() })

export type ConversationSayRequest = z.input<typeof conversationSayRequestSchema>

/** What became of the owner's words. */
export interface ConversationNote {
  /** Still deciding, kept as a note, or passing talk that is only in the conversation. */
  keeping: 'deciding' | 'kept' | 'passing'
  /** The note and how far reading it has come, once it is kept. */
  entry: TrailEntry | null
}

export interface ConversationMessage {
  id: string
  role: 'owner' | 'datum'
  text: string
  state: 'complete' | 'writing' | 'stopped' | 'failed'
  createdAt: string
  replyTo: string | null
  about: { id: string; label: string } | null
  /** Only on the owner's messages. */
  note: ConversationNote | null
  /** Datum spoke first, picking up where things were left. */
  opening: boolean
  /** Items the reply drew on. */
  citations: string[]
  /** Items the reply names, as character ranges of `text`. */
  mentions: Array<{ id: string; start: number; end: number }>
  /** What the reply changed, in plain words. */
  changes: Array<{ summary: string; objectId?: string }>
  error: string | null
}

export interface ConversationPage {
  /** Oldest first. */
  messages: ConversationMessage[]
  /** Pass as `before` for the page that came earlier; null at the beginning. */
  before: string | null
}

export type ConversationEvent =
  /** The owner's message as stored, sent before anything else happens. */
  | { type: 'said'; message: ConversationMessage }
  /** Datum is looking something up; `label` says what in plain words. */
  | { type: 'looking'; label: string }
  | { type: 'text'; delta: string }
  | { type: 'change'; summary: string; objectId?: string }
  /** The finished reply as stored, whatever its state. Null when no model could answer. */
  | { type: 'reply'; message: ConversationMessage | null }
