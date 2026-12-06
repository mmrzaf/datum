import type { JsonValue } from '@datum/contracts'
import { type RawBuilder, sql } from 'kysely'

/** Explicit JSONB parameterization. Values are always bound, never interpolated. */
export function jsonb(value: unknown): RawBuilder<JsonValue> {
  return sql<JsonValue>`${JSON.stringify(value)}::jsonb`
}
