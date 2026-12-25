import type { Modality, QueryScope, ResolvedQueryScope } from '@datum/contracts'
import { isRealDate, partialDateRange, todayIsoDate } from '@datum/contracts'
import type { Database } from '@datum/database'
import type { Kysely } from 'kysely'
import { sql } from 'kysely'

export interface ScopeContext {
  ownerEntityId: string
  timezone: string
}

export interface ResolvedScope extends ResolvedQueryScope {
  ownerEntityId: string
  validFrom: string
  validTo: string
  knownAtSeq: number
  knownAt: string
  current: boolean
}

function queryError(message: string): Error {
  const error = new Error(message)
  Object.assign(error, { code: 'QUERY_INVALID' })
  return error
}

function asDate(value: string, label: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw queryError(`${label} must be an ISO date (YYYY-MM-DD)`)
  }
  if (!isRealDate(value)) throw queryError(`${label} is not a real calendar date`)
  return value
}

const BEGINNING = '0001-01-01'
const END = '9999-12-31'

function normalizeModalities(raw: QueryScope['modality']): Modality[] | 'any' {
  if (raw === 'any') return 'any'
  if (raw === undefined) return ['actual']
  if (typeof raw === 'string') return [raw]
  const unique = [...new Set(raw)]
  if (unique.length === 0) throw queryError('At least one modality is required')
  return unique
}

/**
 * Resolve a query scope against one database snapshot. Every part of a query
 * result must be derived from the returned validity range and knowledge cutoff;
 * callers execute inside a repeatable-read transaction so the max sequence they
 * see is the same sequence the data is read at.
 */
export async function resolveScope(
  db: Kysely<Database>,
  rawScope: QueryScope | undefined,
  context: ScopeContext,
): Promise<ResolvedScope> {
  const scope = rawScope ?? {}
  if (scope.validAt && (scope.validFrom || scope.validTo)) {
    throw queryError('validAt cannot be combined with validFrom or validTo')
  }
  const today = todayIsoDate(context.timezone)
  let validFrom = today
  let validTo = today
  if (scope.validAt) {
    const date = asDate(scope.validAt, 'validAt')
    validFrom = date
    validTo = date
  } else {
    if (scope.validFrom) validFrom = asDate(scope.validFrom, 'validFrom')
    if (scope.validTo) validTo = asDate(scope.validTo, 'validTo')
    // One bound alone reaches from it to today, or, on the far side of today, as far as it goes.
    if (!scope.validFrom && validTo < today) validFrom = BEGINNING
    if (!scope.validTo && validFrom > today) validTo = END
  }
  if (validFrom > validTo) throw queryError('The validity range starts after it ends')

  const maxRow = await sql<{ seq: string; at: Date | null }>`
    SELECT COALESCE(max(committed_seq), 0)::text AS seq,
           max(committed_at) AS at
      FROM changesets
  `.execute(db)
  const maxSeq = Number(maxRow.rows[0]?.seq ?? '0')
  let knownAtSeq = maxSeq
  let knownAt = maxRow.rows[0]?.at?.toISOString() ?? new Date().toISOString()
  const knownAtInput = scope.knownAt ?? 'current'
  if (typeof knownAtInput === 'object' && 'seq' in knownAtInput) {
    if (!Number.isInteger(knownAtInput.seq) || knownAtInput.seq < 0) {
      throw queryError('The knowledge cutoff sequence must be a non-negative integer')
    }
    if (knownAtInput.seq > maxSeq) {
      throw queryError('The requested knowledge cutoff is in the future')
    }
    knownAtSeq = knownAtInput.seq
    const row = await sql<{ at: Date | null }>`
      SELECT committed_at AS at FROM changesets
       WHERE committed_seq <= ${knownAtSeq}
       ORDER BY committed_seq DESC LIMIT 1
    `.execute(db)
    knownAt = row.rows[0]?.at?.toISOString() ?? knownAt
  } else if (typeof knownAtInput === 'object' && 'at' in knownAtInput) {
    const cutoff = new Date(knownAtInput.at)
    if (Number.isNaN(cutoff.getTime()))
      throw queryError('The knowledge cutoff is not a valid instant')
    const row = await sql<{ seq: string; at: Date | null }>`
      SELECT COALESCE(max(committed_seq), 0)::text AS seq,
             max(committed_at) AS at
        FROM changesets
       WHERE committed_at <= ${knownAtInput.at}::timestamptz
    `.execute(db)
    knownAtSeq = Number(row.rows[0]?.seq ?? '0')
    knownAt = row.rows[0]?.at?.toISOString() ?? knownAtInput.at
  } else if (knownAtInput !== 'current') {
    throw queryError('The knowledge cutoff is invalid')
  }

  const assertions = scope.assertions ?? 'accepted'
  const includeRetracted = scope.includeRetracted ?? false
  const modalities = normalizeModalities(scope.modality)
  return {
    validFrom,
    validTo,
    knownAtSeq,
    knownAt,
    current: knownAtSeq === maxSeq,
    assertions,
    includeRetracted,
    modalities,
    includeUnknownValidity: scope.includeUnknownValidity ?? true,
    includeNegative: scope.includeNegative ?? false,
    perspective: scope.perspective ?? 'owner',
    ownerEntityId: context.ownerEntityId,
  }
}

export function dateValueBounds(value: { value: string }): { start: string; end: string } {
  return partialDateRange(value.value)
}
