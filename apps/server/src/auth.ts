import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import type { Database } from '@datum/database'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { Kysely } from 'kysely'
import { sql } from 'kysely'
import type { AppConfig } from './config'

function scryptAsync(
  password: string,
  salt: Buffer,
  keyLength: number,
  options: { N: number; r: number; p: number; maxmem: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, keyLength, options, (error, derived) => {
      if (error) reject(error)
      else resolve(derived)
    })
  })
}

function asDate(value: unknown): Date {
  return value instanceof Date ? value : new Date(value as string)
}
const N = 32_768
const R = 8
const P = 1
const KEY_LENGTH = 64

export interface AuthInfo {
  userId: string
  displayName: string
  via: 'session' | 'token'
  scopes: string[]
  sessionId?: string
  tokenId?: string
}

export interface SessionUser extends AuthInfo {
  username: string
  timezone: string
  locale: string
  baseCurrency: string
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthInfo | null
  }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const derived = await scryptAsync(password, salt, KEY_LENGTH, {
    N,
    r: R,
    p: P,
    maxmem: 128 * 1024 * 1024,
  })
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64url')}$${derived.toString('base64url')}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const n = Number(parts[1])
  const r = Number(parts[2])
  const p = Number(parts[3])
  const salt = Buffer.from(parts[4] ?? '', 'base64url')
  const expected = Buffer.from(parts[5] ?? '', 'base64url')
  if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p)) return false
  const derived = await scryptAsync(password, salt, expected.length, {
    N: n,
    r,
    p,
    maxmem: 128 * 1024 * 1024,
  })
  return derived.length === expected.length && timingSafeEqual(derived, expected)
}

export function newSessionToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url')
  return { token, hash: createHash('sha256').update(token).digest('hex') }
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export const SESSION_COOKIE = 'datum_session'

export function setSessionCookie(reply: FastifyReply, token: string, config: AppConfig): void {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    secure: config.cookieSecure,
    maxAge: 30 * 24 * 60 * 60,
  })
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: '/' })
}

const API_SCOPES = ['read', 'propose', 'write', 'admin'] as const

async function tokenAuth(
  db: Kysely<Database>,
  token: string,
  allowedScopes: readonly string[],
): Promise<AuthInfo | null> {
  if (!token) return null
  const row = await db
    .selectFrom('api_tokens')
    .innerJoin('users', 'users.id', 'api_tokens.user_id')
    .select([
      'api_tokens.id',
      'api_tokens.user_id',
      'api_tokens.scopes',
      'users.display_name',
      'api_tokens.expires_at',
      'api_tokens.revoked_at',
    ])
    .where('api_tokens.token_hash', '=', hashToken(token))
    .executeTakeFirst()
  if (!row || row.revoked_at) return null
  if (row.expires_at && asDate(row.expires_at).getTime() < Date.now()) return null
  if (!row.scopes.some((scope) => allowedScopes.includes(scope))) return null
  await db
    .updateTable('api_tokens')
    .set({ last_used_at: sql`now()` })
    .where('id', '=', row.id)
    .execute()
  return {
    userId: row.user_id,
    displayName: row.display_name,
    via: 'token',
    scopes: row.scopes,
    tokenId: row.id,
  }
}

/** A normal read/propose token. Calendar-only tokens never authenticate here. */
export function authenticateApiToken(
  db: Kysely<Database>,
  token: string,
): Promise<AuthInfo | null> {
  return tokenAuth(db, token, API_SCOPES)
}

/** The unguessable, calendar-only credential used by calendar clients. */
export function authenticateCalendarToken(
  db: Kysely<Database>,
  token: string,
): Promise<AuthInfo | null> {
  return tokenAuth(db, token, ['calendar'])
}

export async function authenticate(
  request: FastifyRequest,
  db: Kysely<Database>,
): Promise<AuthInfo | null> {
  const authorization = request.headers.authorization
  if (authorization?.startsWith('Bearer ')) {
    return authenticateApiToken(db, authorization.slice(7).trim())
  }
  const cookie = request.cookies[SESSION_COOKIE]
  if (!cookie) return null
  const row = await db
    .selectFrom('sessions')
    .innerJoin('users', 'users.id', 'sessions.user_id')
    .select([
      'sessions.id',
      'sessions.user_id',
      'sessions.expires_at',
      'sessions.last_seen_at',
      'users.display_name',
    ])
    .where('sessions.token_hash', '=', hashToken(cookie))
    .executeTakeFirst()
  if (!row) return null
  if (asDate(row.expires_at).getTime() < Date.now()) {
    await db.deleteFrom('sessions').where('id', '=', row.id).execute()
    return null
  }
  if (Date.now() - asDate(row.last_seen_at).getTime() > 60 * 60 * 1000) {
    await db
      .updateTable('sessions')
      .set({ last_seen_at: sql`now()` })
      .where('id', '=', row.id)
      .execute()
  }
  return {
    userId: row.user_id,
    displayName: row.display_name,
    via: 'session',
    scopes: ['read', 'propose', 'write', 'admin'],
    sessionId: row.id,
  }
}

export async function sessionUser(
  db: Kysely<Database>,
  userId: string,
): Promise<{
  id: string
  username: string
  displayName: string
  timezone: string
  locale: string
  baseCurrency: string
} | null> {
  const row = await db
    .selectFrom('users')
    .select(['id', 'username', 'display_name', 'timezone', 'locale', 'base_currency'])
    .where('id', '=', userId)
    .executeTakeFirst()
  if (!row) return null
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    timezone: row.timezone,
    locale: row.locale,
    baseCurrency: row.base_currency,
  }
}

export function hasScope(auth: AuthInfo | null, scope: string): boolean {
  if (!auth) return false
  if (auth.scopes.includes('write') || auth.scopes.includes('admin')) return true
  return auth.scopes.includes(scope)
}

export async function userCount(db: Kysely<Database>): Promise<number> {
  const row = await db
    .selectFrom('users')
    .select(({ fn }) => fn.countAll<string>().as('count'))
    .executeTakeFirst()
  return Number(row?.count ?? '0')
}
