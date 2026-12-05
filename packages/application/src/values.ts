import type { Value, ValueKind } from '@datum/contracts'
import { canonicalizeValue, canonicalJson, partialDateRange, valueSchema } from '@datum/contracts'
import type { ValuesTable } from '@datum/database'
import type { Executor } from './changeset.js'

export type ValueRow = import('kysely').Selectable<ValuesTable>

export interface InsertValueOptions {
  value: Value
  referenceKind?: string
}

export async function insertValue(db: Executor, value: Value): Promise<string> {
  const normalized = canonicalizeValue(value)
  const base: Omit<ValueRow, 'id' | 'created_at'> = {
    kind: normalized.kind as ValueKind,
    payload: JSON.stringify(normalized),
    text_value: null,
    boolean_value: null,
    numeric_value: null,
    numeric_value_2: null,
    currency: null,
    unit: null,
    date_value: null,
    instant_value: null,
    reference_id: null,
    language: null,
    precision: null,
    approximate: null,
  }
  switch (normalized.kind) {
    case 'text':
      base.text_value = normalized.value
      base.language = normalized.language ?? null
      break
    case 'boolean':
      base.boolean_value = normalized.value
      break
    case 'integer':
    case 'decimal':
      base.numeric_value = normalized.value
      break
    case 'money':
      base.numeric_value = normalized.amount
      base.currency = normalized.currency
      break
    case 'rate':
      base.numeric_value = normalized.amount
      base.currency = normalized.currency
      base.unit = normalized.per
      break
    case 'quantity':
      base.numeric_value = normalized.amount
      base.unit = normalized.unit
      break
    case 'date': {
      base.date_value = partialDateRange(normalized.value).start
      base.precision = normalized.precision
      base.approximate = normalized.approximate ?? false
      break
    }
    case 'instant':
      base.instant_value = new Date(normalized.value)
      break
    case 'duration':
      base.numeric_value = normalized.amount
      base.unit = normalized.unit
      break
    case 'interval':
      base.date_value = normalized.start ? partialDateRange(normalized.start.value).start : null
      break
    case 'range':
      if (normalized.of === 'date') {
        base.date_value = normalized.lower
          ? partialDateRange(normalized.lower).start
          : normalized.upper
            ? partialDateRange(normalized.upper).start
            : null
        base.precision = 'day'
        base.approximate = normalized.approximate ?? false
      } else {
        base.numeric_value = normalized.lower ?? null
        base.numeric_value_2 = normalized.upper ?? null
        base.currency = normalized.currency ?? null
        base.unit = normalized.unit ?? null
      }
      break
    case 'reference':
      base.reference_id = normalized.id
      break
    case 'location':
      base.numeric_value = String(normalized.latitude)
      base.numeric_value_2 = String(normalized.longitude)
      break
    case 'json':
      break
  }
  const row = await db.insertInto('values').values(base).returning('id').executeTakeFirstOrThrow()
  return row.id
}

export function valueFromRow(row: ValueRow): Value {
  if (typeof row.payload === 'string') return valueSchema.parse(JSON.parse(row.payload))
  return valueSchema.parse(row.payload)
}

export function valueContent(value: Value): string {
  return canonicalJson(canonicalizeValue(value))
}

export async function loadValues(
  db: Executor,
  ids: readonly string[],
): Promise<Map<string, Value>> {
  if (ids.length === 0) return new Map()
  const rows = await db
    .selectFrom('values')
    .selectAll()
    .where('id', 'in', [...ids])
    .execute()
  return new Map(rows.map((row) => [row.id, valueFromRow(row)]))
}
