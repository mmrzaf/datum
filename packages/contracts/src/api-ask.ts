import { z } from 'zod'

export const askRequestSchema = z.object({
  question: z.string().min(1).max(10_000),
  conversation: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(30_000),
      }),
    )
    .max(20)
    .default([]),
})

export type AskRequest = z.infer<typeof askRequestSchema>

export type AskEvent =
  | { type: 'status'; message: string; step?: number }
  | { type: 'tool'; name: string; label: string; input: unknown }
  | { type: 'toolResult'; name: string; summary: string; objectIds: string[] }
  | { type: 'change'; summary: string; objectId?: string }
  | { type: 'text'; delta: string }
  | {
      type: 'done'
      text: string
      citations: string[]
      /** Items the answer talks about, as character ranges of `text`. */
      mentions?: Array<{ id: string; start: number; end: number }>
      steps: number
      truncated: boolean
    }
  | { type: 'error'; code: string; message: string }

export const apiTokenCreateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z
    .array(z.enum(['read', 'propose']))
    .min(1)
    .max(2)
    .default(['read']),
  expiresInDays: z.number().int().min(1).max(3650).optional(),
})

export type ApiTokenCreate = z.infer<typeof apiTokenCreateSchema>

export interface ApiTokenView {
  id: string
  name: string
  scopes: string[]
  createdAt: string
  lastUsedAt: string | null
  expiresAt: string | null
  revokedAt: string | null
}

export const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(10).max(200),
})

export type PasswordChange = z.infer<typeof passwordChangeSchema>
