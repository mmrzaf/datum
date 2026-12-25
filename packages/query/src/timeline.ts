import {
  isRealDate,
  partialDateRange,
  type TimelineItem,
  type TimelineRequest,
  type TimelineResponse,
  type Value,
} from '@datum/contracts'
import { type Database, loadCatalog } from '@datum/database'
import { formatValue, typeDescendants } from '@datum/kernel'
import type { Kysely } from 'kysely'
import { sql } from 'kysely'
import { type ResolvedScope, resolveScope } from './scope'
import { withReadSnapshot } from './snapshot'
import { queryScopeCtes } from './visibility'

const FIRST_DAY = '0001-01-01'
const LAST_DAY = '9999-12-31'

export interface TimelineContext {
  db: Kysely<Database>
  ownerEntityId: string
  timezone: string
  locale: string
  baseCurrency: string
}

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') return new Date(value).toISOString()
  return new Date().toISOString()
}

function validDate(value: string, label: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const error = new Error(`${label} must be an ISO date (YYYY-MM-DD)`)
    Object.assign(error, { code: 'QUERY_INVALID' })
    throw error
  }
  if (!isRealDate(value)) {
    const error = new Error(`${label} is not a real calendar date`)
    Object.assign(error, { code: 'QUERY_INVALID' })
    throw error
  }
  return value
}

function typeFilter(typeKeys: readonly string[] | undefined): ReturnType<typeof sql> {
  if (!typeKeys?.length) return sql``
  return sql`AND (
    EXISTS (
      SELECT 1 FROM propositions cp
        JOIN visible_assertions cva ON cva.proposition_id = cp.id
        JOIN definitions cd ON cd.id = cp.definition_id
       WHERE cp.kind = 'classification' AND cp.subject_id = p.subject_id
         AND cva.polarity = 'positive'
         AND cd.key IN (${sql.join(
           typeKeys.map((key) => sql`${key}`),
           sql`, `,
         )})
    )
    OR EXISTS (
      SELECT 1 FROM relations cr
        JOIN definitions cd ON cd.id = cr.definition_id
       WHERE cr.id = p.subject_id
         AND cd.key IN (${sql.join(
           typeKeys.map((key) => sql`${key}`),
           sql`, `,
         )})
    )
  )`
}

function objectIdsFilter(objectIds: readonly string[] | undefined): ReturnType<typeof sql> {
  if (!objectIds) return sql``
  return sql`AND p.subject_id IN (${sql.join(
    objectIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  )})`
}

function dateIntervalCondition(from: string, to: string): ReturnType<typeof sql> {
  return sql`(
    (v.precision = 'day' AND v.date_value BETWEEN ${from}::date AND ${to}::date)
    OR (
      v.precision = 'month'
      AND date_trunc('month', v.date_value) <= ${to}::date
      AND (date_trunc('month', v.date_value) + interval '1 month - 1 day') >= ${from}::date
    )
    OR (
      v.precision = 'year'
      AND date_trunc('year', v.date_value) <= ${to}::date
      AND (date_trunc('year', v.date_value) + interval '1 year - 1 day') >= ${from}::date
    )
    OR (v.precision IS NULL AND v.date_value BETWEEN ${from}::date AND ${to}::date)
  )`
}

export async function buildTimeline(
  context: TimelineContext,
  request: TimelineRequest,
): Promise<TimelineResponse> {
  return withReadSnapshot(context.db, { statementTimeoutMs: 15_000 }, async (tx) => {
    const scope = await resolveScope(tx, request.scope, context)
    return buildTimelineInSnapshot(tx, context, request, scope)
  })
}
async function buildTimelineInSnapshot(
  db: Kysely<Database>,
  context: TimelineContext,
  request: TimelineRequest,
  scope: ResolvedScope,
): Promise<TimelineResponse> {
  // A whole life unless a range is asked for: a year left out would look like a year without events.
  const from = request.from ? validDate(request.from, 'from') : FIRST_DAY
  const to = request.to ? validDate(request.to, 'to') : LAST_DAY
  // With more than fits, the latest are shown, or the first ones after the day that was asked for.
  const order = request.from ? sql`ASC` : sql`DESC`
  if (from > to) {
    const error = new Error('The timeline range starts after it ends')
    Object.assign(error, { code: 'QUERY_INVALID' })
    throw error
  }
  const limit = request.limit ?? 100
  const mode = request.mode ?? 'occurrence'
  const warnings: TimelineResponse['warnings'] = []
  if (request.objectIds && request.objectIds.length === 0) {
    return {
      items: [],
      truncated: false,
      mode,
      range: { from, to },
      scope: scopeView(scope),
      warnings,
    }
  }
  let typeKeys = request.typeKeys
  if (typeKeys?.length) {
    const catalog = await loadCatalog(db)
    const expanded = new Set<string>()
    for (const key of typeKeys) {
      if (!catalog.byKey.has(key)) continue
      for (const descendant of typeDescendants(key, catalog.kernel)) expanded.add(descendant)
    }
    typeKeys = [...expanded]
  }
  const keys = typeFilter(typeKeys)
  const allowed = objectIdsFilter(request.objectIds)

  let rows: Array<{
    subject_id: string
    kind: string
    label: string
    created_at: Date
    payload: unknown
    date_value: string | null
    instant_value?: string | null
    precision: string | null
    approximate: boolean | null
    basis: string
    status: string
    type_keys: string[] | null
  }> = []
  let extra = false

  if (mode === 'occurrence' || mode === 'target') {
    const propertyKey = mode === 'occurrence' ? 'core.occurred_at' : 'core.due'
    const result = await sql<{
      subject_id: string
      kind: string
      label: string
      created_at: Date
      payload: unknown
      date_value: string | null
      instant_value: string | null
      precision: string | null
      approximate: boolean | null
      basis: string
      status: string
      type_keys: string[] | null
    }>`
      ${queryScopeCtes(scope)}
      SELECT p.subject_id, o.kind, vol.label, o.created_at, v.payload,
             v.date_value::text AS date_value,
             v.instant_value::text AS instant_value,
             v.precision, v.approximate,
             va.basis, va.status,
             (SELECT array_agg(d.key ORDER BY d.key)
                FROM propositions cp
                JOIN visible_assertions cva ON cva.proposition_id = cp.id
                JOIN definitions d ON d.id = cp.definition_id
               WHERE cp.kind = 'classification' AND cp.subject_id = p.subject_id) AS type_keys
        FROM propositions p
        JOIN visible_assertions va ON va.proposition_id = p.id
        JOIN values v ON v.id = p.value_id
        JOIN definitions d ON d.id = p.definition_id
        JOIN objects o ON o.id = p.subject_id
        JOIN v_object_label vol ON vol.id = p.subject_id
       WHERE p.kind = 'property' AND d.key = ${propertyKey}
         AND (
           (v.date_value IS NOT NULL AND ${dateIntervalCondition(from, to)})
           OR (
             v.instant_value IS NOT NULL
             AND (v.instant_value AT TIME ZONE ${context.timezone})::date BETWEEN ${from}::date AND ${to}::date
           )
         )
         ${keys}
         ${allowed}
       ORDER BY COALESCE(v.date_value, (v.instant_value AT TIME ZONE ${context.timezone})::date) ${order},
                vol.label ASC, p.subject_id ASC
       LIMIT ${limit + 1}
    `.execute(db)
    rows = result.rows
    extra = rows.length > limit
    rows = rows.slice(0, limit)
  } else if (mode === 'validity') {
    const result = await sql<{
      subject_id: string
      kind: string
      label: string
      created_at: Date
      payload: unknown
      date_value: string
      precision: string | null
      approximate: boolean | null
      basis: string
      status: string
      type_keys: string[] | null
      from_date: string | null
      to_date: string | null
    }>`
      ${queryScopeCtes(scope)}
      SELECT DISTINCT ON (p.subject_id, va.valid_from_date, va.valid_to_date)
             p.subject_id, o.kind, vol.label, o.created_at,
             '{}'::jsonb AS payload, COALESCE(va.valid_from_date, va.valid_to_date)::text AS date_value,
             'day' AS precision, va.approximate, va.basis, va.status,
             (SELECT array_agg(d.key ORDER BY d.key)
                FROM propositions cp
                JOIN visible_assertions cva ON cva.proposition_id = cp.id
                JOIN definitions d ON d.id = cp.definition_id
               WHERE cp.kind = 'classification' AND cp.subject_id = p.subject_id) AS type_keys,
             va.valid_from_date::text AS from_date, va.valid_to_date::text AS to_date
        FROM propositions p
        JOIN visible_assertions va ON va.proposition_id = p.id
        JOIN objects o ON o.id = p.subject_id
        JOIN v_object_label vol ON vol.id = p.subject_id
       WHERE va.validity_kind = 'interval'
         AND (va.valid_from_date IS NOT NULL OR va.valid_to_date IS NOT NULL)
         AND (va.valid_from_date IS NULL OR va.valid_from_date <= ${to}::date)
         AND (va.valid_to_date IS NULL OR va.valid_to_date >= ${from}::date)
         ${keys}
         ${allowed}
       ORDER BY p.subject_id, va.valid_from_date ASC NULLS FIRST, va.valid_to_date ASC,
                vol.label ASC
       LIMIT ${limit + 1}
    `.execute(db)
    const validityRows = result.rows
    extra = validityRows.length > limit
    const sliced = validityRows.slice(0, limit)
    const items = sliced.map((row) => {
      const start = row.from_date ?? row.to_date ?? from
      return {
        id: `${row.subject_id}:validity:${row.from_date ?? 'open'}:${row.to_date ?? 'open'}`,
        object: {
          id: row.subject_id,
          kind: row.kind as TimelineItem['object']['kind'],
          label: row.label,
          typeKeys: row.type_keys ?? [],
          typeLabels: [],
          createdAt: iso(row.created_at),
        },
        date: start,
        ...(row.to_date ? { endDate: row.to_date } : {}),
        precision: 'day',
        approximate: row.approximate ?? false,
        mode,
        title: row.label,
        detail:
          row.from_date && row.to_date
            ? `${row.from_date} → ${row.to_date}`
            : row.from_date
              ? `since ${row.from_date}`
              : `until ${row.to_date}`,
        basis: row.basis,
        status: row.status,
      } satisfies TimelineItem
    })
    return {
      items: sortItems(items),
      truncated: extra,
      mode,
      range: { from, to },
      scope: scopeView(scope),
      warnings,
    }
  } else {
    const result = await sql<{
      object_id: string
      kind: string
      label: string | null
      committed_at: Date
      created_at: Date
    }>`
      SELECT first.*, vol.label
        FROM (
          -- When something was saved is when it first was, and only of what one would call saved:
          -- things and notes, not each fact about them or the types that describe them.
          SELECT DISTINCT ON (o.id) o.id AS object_id, o.kind, o.created_at,
                 cs.committed_at, cs.committed_seq
            FROM changesets cs
            JOIN change_items ci ON ci.changeset_id = cs.id
            JOIN objects o ON o.id = ci.object_id
           WHERE o.kind IN ('entity', 'source')
             AND cs.committed_seq <= ${scope.knownAtSeq}
             ${
               request.objectIds
                 ? sql`AND ci.object_id IN (${sql.join(
                     request.objectIds.map((id) => sql`${id}::uuid`),
                     sql`, `,
                   )})`
                 : sql``
             }
           ORDER BY o.id, cs.committed_seq
        ) first
        JOIN v_object_label vol ON vol.id = first.object_id
       WHERE first.committed_at::date BETWEEN ${from}::date AND ${to}::date
       ORDER BY first.committed_seq ${order}, first.object_id
       LIMIT ${limit + 1}
    `.execute(db)
    rows = result.rows.map((row) => ({
      subject_id: row.object_id,
      kind: row.kind,
      label: row.label ?? 'Object',
      created_at: row.created_at,
      payload: {},
      date_value: row.committed_at.toISOString(),
      instant_value: null,
      precision: 'instant',
      approximate: false,
      basis: '',
      status: '',
      type_keys: [],
    }))
    extra = rows.length > limit
    rows = rows.slice(0, limit)
    const items: TimelineItem[] = rows.map((row) => ({
      id: `${row.subject_id}:recorded:${row.date_value}`,
      object: {
        id: row.subject_id,
        kind: row.kind as TimelineItem['object']['kind'],
        label: row.label,
        typeKeys: [],
        typeLabels: [],
        createdAt: iso(row.created_at),
      },
      date: row.date_value ?? row.created_at.toISOString(),
      precision: 'instant',
      approximate: false,
      mode,
      title: row.label,
      detail: row.basis,
    }))
    return {
      items: sortItems(items),
      truncated: extra,
      mode,
      range: { from, to },
      scope: scopeView(scope),
      warnings,
    }
  }

  if (!scope.current) {
    warnings.push({
      code: 'CURRENT_LABELS',
      message:
        'Timeline labels are current names; claim values, validity and evidence honour the knowledge cutoff.',
    })
  }
  const items: TimelineItem[] = rows.map((row) => {
    const value = (typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload) as Value
    const boundary = value.kind === 'date' ? partialDateRange(value.value) : null
    const date = row.instant_value ?? boundary?.start ?? row.date_value ?? from
    return {
      id: `${row.subject_id}:${date}:${mode}`,
      object: {
        id: row.subject_id,
        kind: row.kind as TimelineItem['object']['kind'],
        label: row.label,
        typeKeys: row.type_keys ?? [],
        typeLabels: [],
        createdAt: iso(row.created_at),
      },
      date,
      ...(boundary && boundary.end !== boundary.start ? { endDate: boundary.end } : {}),
      precision: row.instant_value ? 'instant' : (row.precision ?? 'day'),
      approximate: row.approximate ?? false,
      mode,
      title: row.label,
      detail: formatValue(value, { locale: context.locale, timezone: context.timezone }),
      basis: row.basis,
      status: row.status,
    }
  })
  return {
    items: sortItems(items),
    truncated: extra,
    mode,
    range: { from, to },
    scope: scopeView(scope),
    warnings,
  }
}

function sortItems(items: TimelineItem[]): TimelineItem[] {
  return items.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
}

function scopeView(scope: ResolvedScope): TimelineResponse['scope'] {
  return {
    knownAtSeq: scope.knownAtSeq,
    knownAt: scope.knownAt,
    current: scope.current,
    assertions: scope.assertions,
    includeRetracted: scope.includeRetracted,
    modality: scope.modalities,
    includeUnknownValidity: scope.includeUnknownValidity,
    includeNegative: scope.includeNegative,
    perspective: scope.perspective,
  }
}
