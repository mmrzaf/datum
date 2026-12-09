import type { Validity, Value } from '@datum/contracts'

/** A date as the owner writes it: a year, a month or a day. */
const PARTIAL_DATE = /^\d{4}(-\d{2}(-\d{2})?)?$/

export const DATE_HINT = 'Write a date as 2021, 2021-09 or 2021-09-14.'

export function datePoint(text: string): {
  kind: 'date'
  value: string
  precision: 'year' | 'month' | 'day'
} {
  const parts = text.split('-').length
  return {
    kind: 'date',
    value: text,
    precision: parts === 1 ? 'year' : parts === 2 ? 'month' : 'day',
  }
}

export function isPartialDate(text: string): boolean {
  return PARTIAL_DATE.test(text)
}

/** The start and end of a period as editable text; empty when unknown or not a date. */
export function periodText(validity: Validity): { from: string; to: string } {
  return {
    from: validity.from?.kind === 'date' ? validity.from.value : '',
    to: validity.to?.kind === 'date' ? validity.to.value : '',
  }
}

/** A period from what the owner typed; null when nothing was given. */
export function periodFrom(from: string, to: string): Validity | null {
  if (!from && !to) return null
  return {
    kind: 'interval',
    ...(from ? { from: datePoint(from) } : {}),
    ...(to ? { to: datePoint(to) } : {}),
  }
}

/** Values simple enough to correct as text; anything else is revised through the API. */
export function editableText(value: Value | undefined): string | null {
  if (!value) return null
  switch (value.kind) {
    case 'text':
    case 'integer':
    case 'decimal':
    case 'date':
      return String(value.value)
    default:
      return null
  }
}

/** The corrected value, of the same kind as the one it replaces. */
export function replacement(original: Value, text: string): Value {
  switch (original.kind) {
    case 'date':
      return datePoint(text) as Value
    case 'integer':
    case 'decimal':
      return { kind: original.kind, value: text } as Value
    default:
      return { kind: 'text', value: text } as Value
  }
}
