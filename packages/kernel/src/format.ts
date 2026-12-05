import {
  type AssertionStatus,
  canonicalizeValue,
  canonicalJson,
  formatDateValue,
  type Polarity,
  partialDateRange,
  type Validity,
  type Value,
} from '@datum/contracts'
import { formatMoneyExact } from './decimal.js'

export interface FormatValueOptions {
  locale?: string
  timezone?: string
  resolveReference?: (id: string) => string | undefined
}

export function formatValue(value: Value, options: FormatValueOptions = {}): string {
  const locale = options.locale ?? 'en'
  switch (value.kind) {
    case 'text':
      return value.value
    case 'boolean':
      return value.value ? 'yes' : 'no'
    case 'integer':
    case 'decimal':
      return value.value
    case 'money':
      return formatMoneyExact(value.amount, value.currency)
    case 'rate': {
      const basis = value.basis && value.basis !== 'unknown' ? ` ${value.basis}` : ''
      return `${formatMoneyExact(value.amount, value.currency)} / ${value.per}${basis}`
    }
    case 'quantity':
      return `${value.amount} ${value.unit}`
    case 'date':
      return formatDateValue(value, locale)
    case 'instant': {
      const date = new Date(value.value)
      return new Intl.DateTimeFormat(locale, {
        dateStyle: 'medium',
        timeStyle: 'short',
        ...(options.timezone ? { timeZone: options.timezone } : {}),
      }).format(date)
    }
    case 'duration':
      return `${value.amount} ${value.unit}${value.amount === '1' ? '' : 's'}`
    case 'interval': {
      const start = value.start ? formatDateValue(value.start, locale) : '…'
      const end = value.end ? formatDateValue(value.end, locale) : '…'
      return `${start} – ${end}`
    }
    case 'range': {
      const prefix = value.currency ? `${value.currency} ` : ''
      const suffix = value.unit ? ` ${value.unit}` : ''
      return `${prefix}${value.lower ?? '…'} – ${value.upper ?? '…'}${suffix}`
    }
    case 'reference':
      return options.resolveReference?.(value.id) ?? `object ${value.id.slice(0, 8)}`
    case 'location':
      return value.label ?? `${value.latitude.toFixed(5)}, ${value.longitude.toFixed(5)}`
    case 'json':
      return JSON.stringify(value.value)
  }
}

export function valueEquals(a: Value, b: Value): boolean {
  return canonicalJson(canonicalizeValue(a)) === canonicalJson(canonicalizeValue(b))
}

export interface ConflictClaimInput {
  assertionId: string
  subjectId: string
  propertyKey: string
  value: Value
  validity: Validity
  status: AssertionStatus
  polarity: Polarity
}

export interface ConflictPair {
  subjectId: string
  propertyKey: string
  left: ConflictClaimInput
  right: ConflictClaimInput
  reason: 'overlapping' | 'unknown_validity' | 'atemporal'
}

function intervalsOverlap(a: Validity, b: Validity): boolean {
  if (a.kind === 'atemporal' || b.kind === 'atemporal') return true
  if (a.kind === 'unknown' || b.kind === 'unknown') return true
  const aFrom = a.from ? partialDateRange(a.from.value).start : null
  const aTo = a.to ? partialDateRange(a.to.value).end : null
  const bFrom = b.from ? partialDateRange(b.from.value).start : null
  const bTo = b.to ? partialDateRange(b.to.value).end : null
  if (aFrom && bTo && aFrom > bTo) return false
  if (bFrom && aTo && bFrom > aTo) return false
  return true
}

/**
 * Only accepted positive claims participate in operational conflicts. A
 * reported claim can coexist with a correction; the review centre shows the
 * pair and asks for a decision rather than silently choosing one.
 */
export function findPropertyConflicts(claims: readonly ConflictClaimInput[]): ConflictPair[] {
  const pairs: ConflictPair[] = []
  const bySubjectProperty = new Map<string, ConflictClaimInput[]>()
  for (const claim of claims) {
    if (claim.status !== 'accepted' || claim.polarity !== 'positive') continue
    const key = `${claim.subjectId}\u0000${claim.propertyKey}`
    const bucket = bySubjectProperty.get(key) ?? []
    bucket.push(claim)
    bySubjectProperty.set(key, bucket)
  }
  for (const bucket of bySubjectProperty.values()) {
    for (let i = 0; i < bucket.length; i += 1) {
      for (let j = i + 1; j < bucket.length; j += 1) {
        const left = bucket[i]
        const right = bucket[j]
        if (!left || !right) continue
        if (valueEquals(left.value, right.value)) continue
        if (!intervalsOverlap(left.validity, right.validity)) continue
        const reason: ConflictPair['reason'] =
          left.validity.kind === 'atemporal' || right.validity.kind === 'atemporal'
            ? 'atemporal'
            : left.validity.kind === 'unknown' || right.validity.kind === 'unknown'
              ? 'unknown_validity'
              : 'overlapping'
        pairs.push({
          subjectId: left.subjectId,
          propertyKey: left.propertyKey,
          left,
          right,
          reason,
        })
      }
    }
  }
  return pairs
}

export function assertionStatusRank(status: AssertionStatus): number {
  switch (status) {
    case 'accepted':
      return 3
    case 'unverified':
      return 2
    case 'disputed':
      return 1
    case 'retracted':
      return 0
  }
}
