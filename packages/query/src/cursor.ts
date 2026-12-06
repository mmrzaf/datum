import { createHash } from 'node:crypto'
import { queryError } from './sql-fragments'

export function hashObject(value: unknown): string {
  const canonical = JSON.stringify(sortJson(value))
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
}

export function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, sortJson(item)]),
    )
  }
  return value
}

export interface QueryCursor {
  o: number
  h: string
  k: number
  v: string
  w: string
}

export function encodeCursor(input: QueryCursor): string {
  return Buffer.from(JSON.stringify(input), 'utf8').toString('base64url')
}

export function validIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number) as [number, number, number]
  const probe = new Date(Date.UTC(year, month - 1, day))
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  )
}

export function decodeCursor(cursor: string): QueryCursor {
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as Partial<QueryCursor>
    if (
      !Number.isInteger(parsed.o) ||
      (parsed.o as number) < 0 ||
      typeof parsed.h !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(parsed.h) ||
      !Number.isInteger(parsed.k) ||
      (parsed.k as number) < 0 ||
      typeof parsed.v !== 'string' ||
      !validIsoDate(parsed.v) ||
      typeof parsed.w !== 'string' ||
      !validIsoDate(parsed.w) ||
      parsed.v > parsed.w
    ) {
      throw new Error('malformed')
    }
    return parsed as QueryCursor
  } catch {
    throw queryError('Invalid query cursor', 'STALE_CURSOR')
  }
}
