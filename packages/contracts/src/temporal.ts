import { z } from 'zod'
import { type DateValue, dateValueSchema, formatDateValue, partialDateRange } from './value.js'

/**
 * Valid time describes when a proposition applies in the represented world.
 * It is deliberately distinct from when the system learned it (the changeset
 * sequence) and from occurrence/target times, which are ordinary typed values
 * on the objects they describe.
 */
export const validityKindSchema = z.enum(['atemporal', 'interval', 'unknown'])
export type ValidityKind = z.infer<typeof validityKindSchema>

export const validitySchema = z
  .object({
    kind: validityKindSchema,
    from: dateValueSchema.optional(),
    to: dateValueSchema.optional(),
    approximate: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.kind === 'atemporal' && (value.from || value.to)) {
      ctx.addIssue({ code: 'custom', message: 'Atemporal validity cannot have boundaries' })
    }
    if (value.kind === 'unknown' && (value.from || value.to)) {
      ctx.addIssue({ code: 'custom', message: 'Unknown validity cannot have boundaries' })
    }
    if (value.from && value.to) {
      const fromRange = partialDateRange(value.from.value)
      const toRange = partialDateRange(value.to.value)
      if (fromRange.start > toRange.end) {
        ctx.addIssue({ code: 'custom', message: 'Validity starts after it ends' })
      }
    }
  })

export type Validity = z.infer<typeof validitySchema>

export const UNKNOWN_VALIDITY: Validity = { kind: 'unknown' }
export const ATEMPORAL_VALIDITY: Validity = { kind: 'atemporal' }

export interface NormalizedValidity {
  kind: ValidityKind
  /** Inclusive first day, when known. */
  fromDate: string | null
  /** Inclusive last day, when known. */
  toDate: string | null
  approximate: boolean
}

export function normalizeValidity(validity: Validity | undefined): NormalizedValidity {
  if (!validity) return { kind: 'unknown', fromDate: null, toDate: null, approximate: false }
  return {
    kind: validity.kind,
    fromDate: validity.from ? partialDateRange(validity.from.value).start : null,
    toDate: validity.to ? partialDateRange(validity.to.value).end : null,
    approximate:
      validity.approximate === true ||
      validity.from?.approximate === true ||
      validity.to?.approximate === true,
  }
}

/** Half-open overlap on dates, with atemporal claims always applying. */
export function validityOverlaps(
  validity: NormalizedValidity,
  query: { fromDate: string; toDate: string; includeUnknown: boolean },
): boolean {
  if (validity.kind === 'atemporal') return true
  if (validity.kind === 'unknown') return query.includeUnknown
  const startsBeforeEnd = validity.fromDate === null || validity.fromDate <= query.toDate
  const endsAfterStart = validity.toDate === null || validity.toDate >= query.fromDate
  return startsBeforeEnd && endsAfterStart
}

export function dateValueFromIso(value: string): DateValue {
  const parts = value.split('-')
  const precision = parts.length === 3 ? 'day' : parts.length === 2 ? 'month' : 'year'
  const parsed = dateValueSchema.parse({ kind: 'date', value, precision })
  return parsed
}

export function temporalValueToDate(value: DateValue | undefined): Date | null {
  if (!value) return null
  const range = partialDateRange(value.value)
  return new Date(`${range.start}T00:00:00.000Z`)
}

export function formatValidity(validity: Validity | undefined, locale = 'en'): string {
  if (!validity || validity.kind === 'unknown') return 'time unknown'
  if (validity.kind === 'atemporal') return 'atemporal'
  const from = validity.from
  const to = validity.to
  const format = (value: DateValue) => formatDateValue(value, locale)
  if (from && to) return `${format(from)} – ${format(to)}`
  if (from) return `since ${format(from)}`
  if (to) return `until ${format(to)}`
  return 'open interval'
}
