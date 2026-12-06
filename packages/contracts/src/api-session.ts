import { z } from 'zod'

export const setupRequestSchema = z.object({
  password: z.string().min(10).max(200),
  displayName: z.string().trim().min(1).max(120),
  timezone: z.string().min(1).max(64),
  locale: z.string().min(2).max(20).default('en'),
  baseCurrency: z.string().length(3).default('USD'),
})

export type SetupRequest = z.infer<typeof setupRequestSchema>

export const loginRequestSchema = z.object({
  password: z.string().min(1).max(200),
})

export type LoginRequest = z.infer<typeof loginRequestSchema>

export interface SessionInfo {
  authenticated: boolean
  needsSetup: boolean
  user?: {
    id: string
    displayName: string
    username: string
    timezone: string
    locale: string
    baseCurrency: string
    ownerEntityId: string
  }
}
