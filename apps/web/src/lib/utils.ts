import { type ClassValue, clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/
const MONTH_ONLY = /^\d{4}-\d{2}$/
const YEAR_ONLY = /^\d{4}$/

export function formatDate(value: string | Date | null | undefined, locale = 'en'): string {
  if (!value) return 'unknown'
  if (typeof value === 'string') {
    // Partial dates name a calendar period, not an instant. Formatting them in
    // the browser zone turns 2024-09-01 into August 31 west of UTC.
    if (YEAR_ONLY.test(value)) return value
    if (MONTH_ONLY.test(value)) {
      return new Intl.DateTimeFormat(locale, {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      }).format(new Date(`${value}-01T00:00:00Z`))
    }
  }
  const date = typeof value === 'string' ? new Date(value) : value
  if (Number.isNaN(date.getTime())) return String(value)
  const timeZone = typeof value === 'string' && DATE_ONLY.test(value) ? { timeZone: 'UTC' } : {}
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', ...timeZone }).format(date)
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return 'unknown'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`
}

export function formatDateTime(value: string | Date | null | undefined, locale = 'en'): string {
  if (!value) return 'unknown'
  const date = typeof value === 'string' ? new Date(value) : value
  if (Number.isNaN(date.getTime())) return String(value)
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

export function relativeTime(value: string | Date | null | undefined): string {
  if (!value) return ''
  const date = typeof value === 'string' ? new Date(value) : value
  if (Number.isNaN(date.getTime())) return ''
  const diff = date.getTime() - Date.now()
  const abs = Math.abs(diff)
  const formatter = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  if (abs < 60_000) return 'just now'
  if (abs < 3_600_000) return formatter.format(Math.round(diff / 60_000), 'minute')
  if (abs < 86_400_000) return formatter.format(Math.round(diff / 3_600_000), 'hour')
  if (abs < 2_592_000_000) return formatter.format(Math.round(diff / 86_400_000), 'day')
  if (abs < 31_536_000_000) return formatter.format(Math.round(diff / 2_592_000_000), 'month')
  return formatter.format(Math.round(diff / 31_536_000_000), 'year')
}

/** The day a moment falls on, the way people name it. */
export function dayLabel(value: string, now = new Date()): string {
  const date = new Date(value)
  const midnight = (moment: Date) => new Date(moment).setHours(0, 0, 0, 0)
  const days = Math.round((midnight(now) - midnight(date)) / 86_400_000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return new Intl.DateTimeFormat('en-GB', {
    ...(days < 7 ? { weekday: 'long' } : { weekday: 'short', day: 'numeric', month: 'long' }),
    ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  }).format(date)
}

/** When something is due: near days by name, the rest as a date. Takes a plain calendar date. */
export function dueLabel(date: string, now = new Date()): string {
  // Only the month or the year is known, so no day is named.
  if (date.length < 10) return `in ${formatDate(date).replace(` ${now.getFullYear()}`, '')}`
  const [year = 0, month = 1, day = 1] = date.slice(0, 10).split('-').map(Number)
  const due = new Date(year, month - 1, day)
  const days = Math.round((due.getTime() - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000)
  if (days === 0) return 'today'
  if (days === 1) return 'tomorrow'
  if (days === -1) return 'yesterday'
  if (days > 1 && days < 7) {
    return new Intl.DateTimeFormat('en-GB', { weekday: 'long' }).format(due)
  }
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(due.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  }).format(due)
}

export function timeOfDay(value: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeStyle: 'short' }).format(new Date(value))
}

export function initials(label: string): string {
  return label
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
}

/** The most specific plain-language label for a search hit: its type, else its kind. */
export function hitLabel(hit: { kind: string; typeKeys: string[] }): string {
  const key = hit.kind === 'entity' ? hit.typeKeys[0]?.split('.').pop() : undefined
  if (!key) return kindLabel(hit.kind)
  const spaced = key.replaceAll('_', ' ')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

export function kindLabel(kind: string): string {
  switch (kind) {
    case 'entity':
      return 'Item'
    case 'relation':
      return 'Connection'
    case 'assertion':
      return 'Fact'
    case 'definition':
      return 'Type'
    case 'source':
      return 'Note'
    case 'proposition':
      return 'Statement'
    default:
      return kind
  }
}

export function statusTone(status: string): 'success' | 'warning' | 'danger' | 'neutral' | 'info' {
  switch (status) {
    case 'accepted':
    case 'active':
    case 'completed':
    case 'done':
    case 'paid':
      return 'success'
    case 'unverified':
    case 'pending':
    case 'provisional':
    case 'reported_settled':
      return 'warning'
    case 'conflict':
    case 'disputed':
    case 'overdue':
    case 'retracted':
    case 'abandoned':
      return 'danger'
    case 'possible':
    case 'intended':
    case 'desired':
    case 'planned':
      return 'info'
    default:
      return 'neutral'
  }
}

export function modalityLabel(modality: string): string {
  switch (modality) {
    case 'actual':
      return 'Actual'
    case 'possible':
      return 'Possible'
    case 'intended':
      return 'Intended'
    case 'desired':
      return 'Desired'
    case 'hypothetical':
      return 'Hypothetical'
    case 'normative':
      return 'Normative'
    case 'counterfactual':
      return 'Counterfactual'
    default:
      return modality
  }
}

/** Where a claim stands, in the owner's words. */
export function statusLabel(status: string): string {
  switch (status) {
    case 'accepted':
      return 'Recorded'
    case 'unverified':
      return 'Not checked'
    case 'disputed':
      return 'Disputed'
    case 'retracted':
      return 'Withdrawn'
    default:
      return status.replaceAll('_', ' ')
  }
}

/** How the claim is known, in the owner's words. */
export function basisLabel(basis: string): string {
  switch (basis) {
    case 'observed':
      return 'Seen'
    case 'stated':
      return 'Said'
    case 'reported':
      return 'Told'
    case 'inferred':
      return 'Worked out'
    case 'assumed':
      return 'Assumed'
    case 'imported':
      return 'Imported'
    case 'calculated':
      return 'Calculated'
    default:
      return basis
  }
}

/** The day it is where the owner is, as YYYY-MM-DD. */
export function today(): string {
  return new Intl.DateTimeFormat('en-CA').format(new Date())
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID()
}

export type ModelLocation = 'local' | 'network' | 'unknown'

/**
 * Says where captured text goes to be read, without claiming more than the
 * server knows. A loopback endpoint may still forward data; a network endpoint
 * may be personally operated. Only the classification is certain.
 */
export function readerPhrase(location: ModelLocation | undefined): string {
  if (location === 'local') return 'read by a loopback endpoint'
  if (location === 'network') return 'read by a network endpoint'
  if (location === 'unknown') return 'read by an unverified endpoint'
  return 'read by your model endpoint'
}

export interface ModelEndpointStatus {
  configured: boolean
  reachable: boolean | null
  location: ModelLocation
}

export type ModelState = 'checking' | 'off' | 'offline' | 'ready'

/** One honest status for the composer, Foundation and Settings-adjacent copy. */
export function modelStatus(ai: ModelEndpointStatus | undefined): {
  state: ModelState
  tone: 'success' | 'warning' | 'muted'
  text: string
  ready: boolean
} {
  if (!ai) return { state: 'checking', tone: 'muted', text: 'checking model', ready: false }
  if (!ai.configured) return { state: 'off', tone: 'muted', text: 'model off', ready: false }
  if (ai.reachable === null) {
    return { state: 'checking', tone: 'muted', text: 'checking model', ready: false }
  }
  if (ai.reachable === false) {
    return { state: 'offline', tone: 'warning', text: 'model endpoint offline', ready: false }
  }
  return { state: 'ready', tone: 'success', text: readerPhrase(ai.location), ready: true }
}

/** Every IANA time zone the browser knows, with UTC first. */
export function timeZones(): string[] {
  const zones =
    typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  return ['UTC', ...zones.filter((zone) => zone !== 'UTC')]
}

export function plural(count: number, one: string, many: string): string {
  return count > 0 ? `${count} ${count === 1 ? one : many}` : ''
}

/** Index text starts with the item's own name; drop that so the line adds something. */
export function withoutLabel(snippet: string, label: string): string {
  let rest = snippet
  let matched = 0
  const target = label.trim().toLowerCase()
  while (rest.length && matched < target.length) {
    if (rest.startsWith('<')) {
      const end = rest.indexOf('>')
      if (end === -1) break
      rest = rest.slice(end + 1)
    } else if (rest[0]?.toLowerCase() === target[matched]) {
      rest = rest.slice(1)
      matched += 1
    } else {
      return snippet
    }
  }
  return matched === target.length ? rest.replace(/^(<\/?mark>|[\s:\-—.,])+/i, '') : snippet
}
