import { dueBy } from '@datum/contracts'
import { agendaItems } from './agenda'
import type { ServiceContext } from './context'

function icsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
}

function foldLine(line: string): string {
  const encoder = new TextEncoder()
  const parts: string[] = []
  let current = ''
  let bytes = 0
  for (const character of line) {
    const size = encoder.encode(character).length
    if (bytes + size > 73) {
      parts.push(current)
      current = ` ${character}`
      bytes = 1 + size
    } else {
      current += character
      bytes += size
    }
  }
  parts.push(current)
  return parts.join('\r\n')
}

function icsDate(value: string): string {
  return value.replaceAll('-', '')
}

function stamp(date = new Date()): string {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z')
}

function event(origin: string, item: Awaited<ReturnType<typeof agendaItems>>[number]): string[] {
  const prefix =
    item.kind === 'task' ? 'Task' : item.kind === 'commitment' ? 'Promise' : 'Obligation'
  const status = item.overdue ? 'Overdue · ' : ''
  return [
    'BEGIN:VEVENT',
    `UID:${item.kind}-${item.id}@datum`,
    `DTSTAMP:${stamp()}`,
    `DTSTART;VALUE=DATE:${icsDate(dueBy(item.dueDate))}`,
    `SUMMARY:${icsText(`${prefix}: ${item.label}`)}`,
    `DESCRIPTION:${icsText(`${status}${item.detail}\nOpen in Datum: ${origin}/objects/${item.id}`)}`,
    `URL:${origin}/objects/${item.id}`,
    `CATEGORIES:${icsText(prefix)}`,
    'STATUS:CONFIRMED',
    'END:VEVENT',
  ]
}

/** A read-only feed of open tasks, promises and obligations with due dates. */
export async function calendarFeed(context: ServiceContext, origin: string): Promise<string> {
  const items = await agendaItems(context)
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Datum//Datum Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:Datum',
    'X-WR-CALDESC:Due tasks, promises and obligations',
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
    ...items.flatMap((item) => event(origin, item)),
    'END:VCALENDAR',
  ]
  return `${lines.map(foldLine).join('\r\n')}\r\n`
}
