import { z } from 'zod'
import { uuidSchema } from './ids.js'
import { jsonValueSchema } from './json.js'

/**
 * Typed values are the literal information in Datum. Representation, semantic
 * units and uncertainty stay separate:
 *  - a date carries its own precision rather than pretending to be a day;
 *  - money carries a currency, never a bare number;
 *  - rates carry a period and an optional gross/net basis;
 *  - a reference is a link to an independently referable object.
 */
export const decimalStringSchema = z
  .string()
  .trim()
  .regex(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/, 'Expected a plain decimal such as 240 or 1250.50')

export const currencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'Expected a three-letter ISO 4217 currency code')

export const languageSchema = z
  .string()
  .trim()
  .min(2)
  .max(35)
  .regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/)

const textValueSchema = z.object({
  kind: z.literal('text'),
  value: z.string().max(200_000),
  language: languageSchema.optional(),
})

const booleanValueSchema = z.object({
  kind: z.literal('boolean'),
  value: z.boolean(),
})

const integerValueSchema = z.object({
  kind: z.literal('integer'),
  value: z.string().regex(/^-?(?:0|[1-9]\d*)$/),
})

const decimalValueSchema = z.object({
  kind: z.literal('decimal'),
  value: decimalStringSchema,
})

export const moneyValueSchema = z.object({
  kind: z.literal('money'),
  amount: decimalStringSchema,
  currency: currencySchema,
})

export const ratePeriodSchema = z.enum(['hour', 'day', 'week', 'month', 'year'])
export type RatePeriod = z.infer<typeof ratePeriodSchema>

const rateValueSchema = z.object({
  kind: z.literal('rate'),
  amount: decimalStringSchema,
  currency: currencySchema,
  per: ratePeriodSchema,
  basis: z.enum(['gross', 'net', 'unknown']).optional(),
})

const quantityValueSchema = z.object({
  kind: z.literal('quantity'),
  amount: decimalStringSchema,
  unit: z.string().trim().min(1).max(40),
})

export const datePrecisionSchema = z.enum(['year', 'month', 'day'])
export type DatePrecision = z.infer<typeof datePrecisionSchema>

function daysInMonth(year: number, month: number): number {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  if (month === 2) return leap ? 29 : 28
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}

export function isRealDate(value: string): boolean {
  return realDate(value)
}

function realDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number) as [number, number, number]
  if (!year || year < 1 || !month || month < 1 || month > 12 || !day || day < 1) return false
  return day <= daysInMonth(year, month)
}

export const partialDateSchema = z
  .string()
  .regex(/^\d{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/)
  .refine((value) => {
    const parts = value.split('-')
    const year = Number(parts[0])
    const month = parts[1]
    const day = parts[2]
    if (year < 1) return false
    if (month !== undefined && day !== undefined) return realDate(value)
    return true
  }, 'Expected a real calendar date')

const INSTANT_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})$/

export function parseInstant(value: string): Date | null {
  const match = INSTANT_PATTERN.exec(value)
  if (!match) return null
  const [, year, month, day, hour, minute, second, , offset] = match
  if (!year || !month || !day || !hour || !minute || !offset) return null
  const y = Number(year)
  const mo = Number(month)
  const d = Number(day)
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null
  if (Number(hour) > 23 || Number(minute) > 59 || (second ? Number(second) > 59 : false))
    return null
  if (offset !== 'Z') {
    const [oh, om] = offset.slice(1).split(':').map(Number) as [number, number]
    if (oh > 23 || om > 59) return null
  }
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

export const dateValueSchema = z
  .object({
    kind: z.literal('date'),
    value: partialDateSchema,
    precision: datePrecisionSchema,
    approximate: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    const parts = value.value.split('-')
    const expected = parts.length === 3 ? 'day' : parts.length === 2 ? 'month' : 'year'
    if (value.precision !== expected) {
      ctx.addIssue({
        code: 'custom',
        message: `Date precision ${value.precision} does not match the supplied ${expected}`,
      })
    }
  })

const instantValueSchema = z.object({
  kind: z.literal('instant'),
  value: z
    .string()
    .refine(
      (value) => parseInstant(value) !== null,
      'Expected a real ISO 8601 instant with an offset',
    ),
  timezone: z.string().min(1).max(64).optional(),
})

const durationUnitSchema = z.enum(['second', 'minute', 'hour', 'day', 'week', 'month', 'year'])

const durationValueSchema = z.object({
  kind: z.literal('duration'),
  amount: decimalStringSchema,
  unit: durationUnitSchema,
})

const intervalValueSchema = z
  .object({
    kind: z.literal('interval'),
    start: dateValueSchema.optional(),
    end: dateValueSchema.optional(),
    startInclusive: z.boolean().optional(),
    endInclusive: z.boolean().optional(),
  })
  .refine(
    (value) => value.start !== undefined || value.end !== undefined,
    'An interval needs a boundary',
  )
  .refine(
    (value) =>
      !value.start ||
      !value.end ||
      partialDateRange(value.start.value).start <= partialDateRange(value.end.value).end,
    'The interval starts after it ends',
  )

export const rangeValueSchema = z
  .object({
    kind: z.literal('range'),
    of: z.enum(['decimal', 'money', 'date', 'quantity']),
    lower: z.string().optional(),
    upper: z.string().optional(),
    currency: currencySchema.optional(),
    unit: z.string().max(40).optional(),
    precision: datePrecisionSchema.optional(),
    approximate: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.lower === undefined && value.upper === undefined) {
      ctx.addIssue({ code: 'custom', message: 'A range needs a boundary' })
      return
    }
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message })
    if (value.of === 'decimal') {
      if (value.currency || value.unit || value.precision !== undefined) {
        fail('A decimal range cannot carry a currency, unit or date precision')
      }
      for (const bound of [value.lower, value.upper]) {
        if (bound !== undefined && !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(bound)) {
          fail(`Invalid decimal range bound: ${bound}`)
        }
      }
      if (value.lower && value.upper && compareDecimalBounds(value.lower, value.upper) > 0) {
        fail('The range starts after it ends')
      }
    } else if (value.of === 'money') {
      if (!value.currency || value.unit || value.precision !== undefined) {
        fail('A money range needs a currency and no unit or date precision')
      }
      for (const bound of [value.lower, value.upper]) {
        if (bound !== undefined && !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(bound)) {
          fail(`Invalid money range bound: ${bound}`)
        }
      }
      if (value.lower && value.upper && compareDecimalBounds(value.lower, value.upper) > 0) {
        fail('The range starts after it ends')
      }
    } else if (value.of === 'quantity') {
      if (!value.unit || value.currency || value.precision !== undefined) {
        fail('A quantity range needs a unit and no currency or date precision')
      }
      for (const bound of [value.lower, value.upper]) {
        if (bound !== undefined && !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(bound)) {
          fail(`Invalid quantity range bound: ${bound}`)
        }
      }
      if (value.lower && value.upper && compareDecimalBounds(value.lower, value.upper) > 0) {
        fail('The range starts after it ends')
      }
    } else {
      if (value.currency || value.unit) {
        fail('A date range cannot carry a currency or unit')
      }
      for (const bound of [value.lower, value.upper]) {
        if (bound !== undefined) {
          const parsed = partialDateSchema.safeParse(bound)
          if (!parsed.success) fail(`Invalid date range bound: ${bound}`)
        }
      }
      if (
        value.lower &&
        value.upper &&
        partialDateSchema.safeParse(value.lower).success &&
        partialDateSchema.safeParse(value.upper).success &&
        partialDateRange(value.lower).start > partialDateRange(value.upper).end
      ) {
        fail('The range starts after it ends')
      }
    }
  })

function compareDecimalBounds(a: string, b: string): number {
  const left = a.split('.')
  const right = b.split('.')
  const leftWhole = (left[0] ?? '0').replace(/^-/, '')
  const rightWhole = (right[0] ?? '0').replace(/^-/, '')
  const leftNegative = a.startsWith('-')
  const rightNegative = b.startsWith('-')
  if (leftNegative !== rightNegative) return leftNegative ? -1 : 1
  const wholeCompare =
    leftWhole.length === rightWhole.length
      ? leftWhole.localeCompare(rightWhole)
      : leftWhole.length - rightWhole.length
  if (wholeCompare !== 0) return leftNegative ? -wholeCompare : wholeCompare
  const leftFraction = (left[1] ?? '').replace(/0+$/, '')
  const rightFraction = (right[1] ?? '').replace(/0+$/, '')
  const max = Math.max(leftFraction.length, rightFraction.length)
  const fractionCompare = leftFraction
    .padEnd(max, '0')
    .localeCompare(rightFraction.padEnd(max, '0'))
  return leftNegative ? -fractionCompare : fractionCompare
}

const referenceValueSchema = z.object({
  kind: z.literal('reference'),
  id: uuidSchema,
})

const locationValueSchema = z.object({
  kind: z.literal('location'),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  label: z.string().max(500).optional(),
})

const jsonValuePayloadSchema = z.object({
  kind: z.literal('json'),
  value: jsonValueSchema,
})

export const valueSchema = z.discriminatedUnion('kind', [
  textValueSchema,
  booleanValueSchema,
  integerValueSchema,
  decimalValueSchema,
  moneyValueSchema,
  rateValueSchema,
  quantityValueSchema,
  dateValueSchema,
  instantValueSchema,
  durationValueSchema,
  intervalValueSchema,
  rangeValueSchema,
  referenceValueSchema,
  locationValueSchema,
  jsonValuePayloadSchema,
])

export type Value = z.infer<typeof valueSchema>
export type TextValue = z.infer<typeof textValueSchema>
export type MoneyValue = z.infer<typeof moneyValueSchema>
export type RateValue = z.infer<typeof rateValueSchema>
export type DateValue = z.infer<typeof dateValueSchema>
export type InstantValue = z.infer<typeof instantValueSchema>
export type IntervalValue = z.infer<typeof intervalValueSchema>
export type QuantityValue = z.infer<typeof quantityValueSchema>
export type ReferenceValue = z.infer<typeof referenceValueSchema>

export const valueKindSchema = z.enum([
  'text',
  'boolean',
  'integer',
  'decimal',
  'money',
  'rate',
  'quantity',
  'date',
  'instant',
  'duration',
  'interval',
  'range',
  'reference',
  'location',
  'json',
])
export type ValueKind = z.infer<typeof valueKindSchema>

/** Canonical decimal string: no plus sign, no exponent, no insignificant zeros. */
export function canonicalDecimal(input: string): string {
  const trimmed = input.trim()
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    throw new Error(`Invalid decimal: ${input}`)
  }
  const negative = trimmed.startsWith('-')
  const unsigned = negative ? trimmed.slice(1) : trimmed
  const [whole = '0', fraction = ''] = unsigned.split('.')
  const normalizedWhole = whole.replace(/^0+(?=\d)/, '')
  const normalizedFraction = fraction.replace(/0+$/, '')
  const result = normalizedFraction ? `${normalizedWhole}.${normalizedFraction}` : normalizedWhole
  return negative && result !== '0' ? `-${result}` : result
}

export function canonicalizeValue(value: Value): Value {
  switch (value.kind) {
    case 'integer':
      return { ...value, value: canonicalDecimal(value.value) }
    case 'decimal':
      return { ...value, value: canonicalDecimal(value.value) }
    case 'money':
      return {
        ...value,
        amount: canonicalDecimal(value.amount),
        currency: value.currency.toUpperCase(),
      }
    case 'rate':
      return {
        ...value,
        amount: canonicalDecimal(value.amount),
        currency: value.currency.toUpperCase(),
      }
    case 'quantity':
      return { ...value, amount: canonicalDecimal(value.amount), unit: normalizeUnit(value.unit) }
    case 'date':
      return { ...value, value: canonicalPartialDate(value.value) }
    case 'instant': {
      const parsed = parseInstant(value.value)
      return {
        ...value,
        value: parsed ? parsed.toISOString() : value.value,
        ...(value.timezone ? { timezone: value.timezone } : {}),
      }
    }
    case 'duration':
      return { ...value, amount: canonicalDecimal(value.amount) }
    case 'interval': {
      return {
        ...value,
        ...(value.start ? { start: canonicalizeValue(value.start) as DateValue } : {}),
        ...(value.end ? { end: canonicalizeValue(value.end) as DateValue } : {}),
      }
    }
    case 'range': {
      if (value.of === 'date') {
        return {
          ...value,
          ...(value.lower === undefined ? {} : { lower: canonicalPartialDate(value.lower) }),
          ...(value.upper === undefined ? {} : { upper: canonicalPartialDate(value.upper) }),
        }
      }
      return {
        ...value,
        ...(value.lower === undefined ? {} : { lower: canonicalDecimal(value.lower) }),
        ...(value.upper === undefined ? {} : { upper: canonicalDecimal(value.upper) }),
      }
    }
    default:
      return value
  }
}

function canonicalPartialDate(value: string): string {
  const [year, month, day] = value.split('-')
  return [year?.padStart(4, '0'), month, day].filter((part) => part !== undefined).join('-')
}

export function normalizeUnit(unit: string): string {
  const trimmed = unit.trim().replace(/\s+/g, ' ')
  const lower = trimmed.toLowerCase()
  const words: Record<string, string> = {
    hour: 'hour',
    hours: 'hour',
    minute: 'minute',
    minutes: 'minute',
    second: 'second',
    seconds: 'second',
    day: 'day',
    days: 'day',
    week: 'week',
    weeks: 'week',
    month: 'month',
    months: 'month',
    year: 'year',
    years: 'year',
    kilogram: 'kg',
    kilograms: 'kg',
    gram: 'g',
    grams: 'g',
    kilometre: 'km',
    kilometre_s: 'km',
    kilometer: 'km',
    kilometers: 'km',
    kilometres: 'km',
    metre: 'm',
    meter: 'm',
    metres: 'm',
    meters: 'm',
    centimetre: 'cm',
    centimeter: 'cm',
    centimetres: 'cm',
    centimeters: 'cm',
    byte: 'byte',
    bytes: 'byte',
    piece: 'piece',
    pieces: 'piece',
    item: 'item',
    items: 'item',
  }
  // Known words are case-insensitive; symbols such as MB and Mb are
  // case-sensitive and are preserved rather than collapsed into one unit.
  return words[lower] ?? trimmed
}

/**
 * Parse a partial date into an inclusive normalized day range. The end is the
 * last day implied by the precision; it is not extra precision about reality.
 */
export function partialDateRange(value: string): { start: string; end: string } {
  const parts = value.split('-')
  const year = Number(parts[0])
  const month = parts[1] === undefined ? undefined : Number(parts[1])
  const day = parts[2] === undefined ? undefined : Number(parts[2])
  const paddedYear = String(year).padStart(4, '0')
  if (day !== undefined && month !== undefined) {
    const iso = `${paddedYear}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    return { start: iso, end: iso }
  }
  if (month !== undefined) {
    const start = `${paddedYear}-${String(month).padStart(2, '0')}-01`
    const lastDay = daysInMonth(year, month)
    const end = `${paddedYear}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`
    return { start, end }
  }
  return {
    start: `${paddedYear}-01-01`,
    end: `${paddedYear}-12-31`,
  }
}

export function todayIsoDate(timezone: string, now: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  return formatter.format(now)
}

function utcDate(year: number, month: number, day: number): Date {
  const date = new Date(0)
  date.setUTCHours(0, 0, 0, 0)
  date.setUTCFullYear(year, month - 1, day)
  return date
}

export function formatDateValue(value: DateValue, locale = 'en'): string {
  const parts = value.value.split('-').map(Number)
  const year = parts[0] ?? 0
  const month = parts[1]
  const day = parts[2]
  if (day !== undefined && month !== undefined) {
    return new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(utcDate(year, month, day))
  }
  if (month !== undefined) {
    return new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    }).format(utcDate(year, month, 1))
  }
  return value.approximate ? `around ${year}` : String(year)
}

export function formatMoney(amount: string, currency: string, locale = 'en'): string {
  const numeric = Number(amount)
  if (!Number.isFinite(numeric)) return `${amount} ${currency}`
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
  }).format(numeric)
}
