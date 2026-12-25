import {
  commitmentsSummary,
  financialSummary,
  objectLabels,
  type ServiceContext,
  tasksSummary,
} from '@datum/application'
import { dueBy, todayIsoDate } from '@datum/contracts'
import { formatMoneyExact, LABEL_STOPWORDS, truncate, wordsOf } from '@datum/kernel'
import { sql } from 'kysely'
import { hybridSearch } from '../embeddings'
import { portraitLines } from '../portrait/store'
import type { AiProvider } from '../provider'
import { findCandidates } from '../resolve/candidates'
import { type EntityProfile, loadProfiles, type ProfileConnection } from '../resolve/profiles'

/** How far ahead what is due is always in view. */
const HORIZON_DAYS = 14
const RECENT_NOTES = 8
const RECENT_DAYS = 21
const RECENT_CHARACTERS = 420
const PASSAGES = 6
const PASSAGE_CHARACTERS = 700
/** Words of what was said by which an older note is looked for. */
const ANY_OF = 30
const PROFILES = 10
const PROFILE_CONNECTIONS = 10
/** What a life is told by: work, study, homes, family. */
const LIFE = [
  'core.employment',
  'core.founder_of',
  'core.education',
  'core.residence',
  'core.partnership',
  'core.family',
]
const LIFE_LINES = 30
/** Connections that place someone somewhere others may be too. */
const BELONGING = ['core.employment', 'core.membership', 'core.founder_of', 'core.education']
const PEOPLE_THERE = 20
/** Told as one line for each debt, with what is left of it, instead of piece by piece. */
const MONEY = ['core.obligation', 'core.payment', 'core.allocation']

interface Money {
  lines: Map<string, string[]>
  /** Payments that settle no debt anyone knows of, and so are told on their own. */
  apart: ReadonlySet<string>
}

export interface Briefing {
  text: string
  /** Items the briefing names with their id, which a reply may cite. */
  objectIds: string[]
  /** The open question the briefing carries, if there is one. */
  question: OpenQuestion | null
}

/**
 * What Datum has in mind before it answers: the date, what is due, what the owner told it lately,
 * what it understands about them, and whatever the message touches. It is put together by code from
 * the record, so an ordinary reply needs no lookups and starts at once.
 */
export async function buildBriefing(
  context: ServiceContext,
  provider: AiProvider | null,
  input: {
    /** What the owner said, with what it answers, for finding what it is about. */
    about: string
    now: Date
    /** Notes already in view as messages of this conversation. */
    seenSourceIds?: readonly string[]
    aboutId?: string | null
    /** The question the last reply asked, which this message may answer. */
    askedQuestionId?: string | null
    /** Questions asked before that. They are not brought up again. */
    askedBefore?: readonly string[]
  },
): Promise<Briefing> {
  const today = todayIsoDate(context.timezone, input.now)
  const [due, recent, portrait, life, touched, question] = await Promise.all([
    dueLines(context, today),
    recentNotes(context, input.now, input.seenSourceIds ?? []),
    portraitLines(context.db),
    ownLife(context),
    touchedBy(context, provider, input.about, input.aboutId ?? null),
    input.askedQuestionId
      ? openQuestion(context, { id: input.askedQuestionId })
      : openQuestion(context, { except: input.askedBefore ?? [] }),
  ])
  const shown = new Set([...(input.seenSourceIds ?? []), ...recent.map((note) => note.id)])
  const [passages, there, money] = await Promise.all([
    passagesFor(context, provider, input.about, shown),
    alsoThere(context, touched),
    moneyBetween(context, touched),
  ])
  const sections = [
    `NOW\n${formatNow(input.now, context.timezone)}`,
    section(
      'WHAT YOU UNDERSTAND ABOUT THEM',
      portrait.map((line) => `- ${line.text}`),
    ),
    section('THEIR WORK, STUDY, HOMES AND FAMILY, PAST AND PRESENT', life),
    section(
      `DUE: everything overdue or due by ${formatDay(addDays(today, HORIZON_DAYS))}, complete`,
      due.dated,
      'Nothing.',
    ),
    section('OPEN, WITH NO DATE', due.undated),
    section(
      'WHAT THEY WROTE LATELY',
      recent.map((note) => formatNote(note, RECENT_CHARACTERS, context.timezone)),
    ),
    section(
      'WHO AND WHAT THIS MAY BE ABOUT',
      touched.map((profile) =>
        [profileLine(context, profile, money), there.lines.get(profile.id)]
          .filter(Boolean)
          .join('\n'),
      ),
    ),
    section(
      'EARLIER NOTES THAT MAY BEAR ON IT',
      passages.map((note) => formatNote(note, PASSAGE_CHARACTERS, context.timezone)),
    ),
    question
      ? `${input.askedQuestionId ? 'YOU HAVE JUST ASKED THEM THIS: take their answer if they give one, and do not ask it again' : 'ONE THING YOU ARE NOT SURE OF'}\n- question ${question.id}: ${question.question}${
          question.candidates.length ? ` (${question.candidates.join(' / ')})` : ''
        }\n  It came from this note: “${truncate(question.note, 200)}”`
      : '',
  ]
  return {
    text: sections.filter(Boolean).join('\n\n'),
    objectIds: [
      ...due.objectIds,
      ...recent.map((note) => note.id),
      ...passages.map((note) => note.id),
      ...there.objectIds,
      ...touched.flatMap((profile) => [
        profile.id,
        ...profile.connections.flatMap((connection) =>
          connection.participants.flatMap((participant) => participant.id ?? []),
        ),
      ]),
    ],
    question,
  }
}

const section = (title: string, lines: readonly string[], empty = ''): string =>
  lines.length ? `${title}\n${lines.join('\n')}` : empty ? `${title}\n${empty}` : ''

export function formatNow(now: Date, timezone: string): string {
  return `${new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(now)} (${timezone})`
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

/** A date said the way people say it, with the weekday, so the model never works one out. */
function formatDay(date: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(`${date.slice(0, 10)}T00:00:00Z`))
}

/** How far a date is from today, in words. */
export function distance(date: string, today: string): string {
  const days = Math.round(
    (Date.parse(`${date.slice(0, 10)}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000,
  )
  if (days === 0) return 'today'
  if (days === 1) return 'tomorrow'
  if (days === -1) return 'yesterday'
  return days > 0 ? `in ${days} days` : `${-days} days ago`
}

interface Due {
  dated: string[]
  undated: string[]
  objectIds: string[]
}

/** Tasks, promises and money, each line saying outright who owes what to whom. */
export async function dueLines(
  context: ServiceContext,
  today: string,
  range: { from?: string; until?: string } = {},
): Promise<Due> {
  const [tasks, commitments, finance] = await Promise.all([
    tasksSummary(context),
    commitmentsSummary(context),
    financialSummary(context),
  ])
  const you = context.ownerEntityId
  const items: Array<{ id: string; date: string | null; text: string; ids: string[] }> = []
  const party = (side: { id?: string; label: string }) =>
    side.id ? `${side.label} [[${side.id}]]` : side.label
  for (const task of tasks.rows) {
    if (task.status !== 'open') continue
    items.push({
      id: task.taskId,
      date: task.dueDate,
      text: `their task: ${task.action ?? task.label} [[${task.taskId}]]`,
      ids: [task.taskId],
    })
  }
  for (const row of commitments.rows) {
    if (row.status !== 'open') continue
    const what = row.action ?? row.label
    const byOwner = row.committer.id === you
    items.push({
      id: row.commitmentId,
      date: row.dueDate,
      text: byOwner
        ? `they promised ${party(row.beneficiary)}: ${what}`
        : `${party(row.committer)} promised ${row.beneficiary.id === you ? 'them' : party(row.beneficiary)}: ${what}`,
      ids: [row.committer.id, row.beneficiary.id].flatMap((id) => (id && id !== you ? [id] : [])),
    })
  }
  const described = await obligationNotes(
    context,
    finance.rows.map((row) => row.obligationId),
  )
  for (const row of finance.rows) {
    if (!['open', 'incomplete', 'conflict'].includes(row.status)) continue
    const amount =
      row.balance !== null
        ? formatMoneyExact(row.balance, row.currency)
        : row.principal !== null
          ? formatMoneyExact(row.principal, row.currency)
          : `an amount in ${row.currency} nobody has said`
    const what = described.get(row.obligationId)
    items.push({
      id: row.obligationId,
      date: row.dueDate,
      text: `${
        row.debtor.id === you
          ? `they must PAY ${party(row.creditor)}`
          : row.creditor.id === you
            ? `they will RECEIVE from ${party(row.debtor)}`
            : `${party(row.debtor)} must pay ${party(row.creditor)}`
      }: ${amount}${what ? ` (${what})` : ''}`,
      ids: [row.debtor.id, row.creditor.id].flatMap((id) => (id && id !== you ? [id] : [])),
    })
  }
  const until = range.until ?? addDays(today, HORIZON_DAYS)
  const dated = items
    .filter((item): item is typeof item & { date: string } => item.date !== null)
    .filter((item) => item.date <= until && (!range.from || dueBy(item.date) >= range.from))
    .sort((a, b) => dueBy(a.date).localeCompare(dueBy(b.date)))
    .slice(0, 40)
  const undated = items.filter((item) => item.date === null).slice(0, 10)
  return {
    dated: dated.map(
      (item) =>
        `- ${dueBy(item.date) < today ? 'OVERDUE, ' : ''}${
          item.date.length === 10
            ? `${formatDay(item.date)} (${distance(item.date, today)})`
            : `some time in ${item.date}, no day said`
        }: ${item.text}`,
    ),
    undated: undated.map((item) => `- ${item.text}`),
    objectIds: [...dated, ...undated].flatMap((item) => item.ids),
  }
}

/** What an amount is for, when it was said: "December rent". */
async function obligationNotes(
  context: ServiceContext,
  ids: readonly string[],
): Promise<Map<string, string>> {
  if (!ids.length) return new Map()
  const rows = await sql<{ subject_id: string; text_value: string }>`
    SELECT DISTINCT ON (p.subject_id) p.subject_id, v.text_value
      FROM propositions p
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN definitions d ON d.id = p.definition_id
      JOIN "values" v ON v.id = p.value_id
     WHERE p.kind = 'property' AND d.key = 'core.description' AND v.text_value IS NOT NULL
       AND ar.status = 'accepted' AND ar.polarity = 'positive'
       AND p.subject_id = ANY(${sql`${[...ids]}::uuid[]`})
     ORDER BY p.subject_id, ar.created_at DESC
  `.execute(context.db)
  return new Map(rows.rows.map((row) => [row.subject_id, truncate(row.text_value, 120)]))
}

interface NoteExcerpt {
  id: string
  at: Date
  text: string
}

function formatNote(note: NoteExcerpt, limit: number, timezone: string): string {
  const day = formatDay(todayIsoDate(timezone, note.at))
  return `- ${day} [[${note.id}]]: “${truncate(note.text.replace(/\s+/g, ' ').trim(), limit)}”`
}

/** When a note was written: an imported or dated note says so itself. */
const WRITTEN_AT = sql<Date>`COALESCE((sr.metadata->>'recordedAt')::timestamptz, s.created_at)`

async function recentNotes(
  context: ServiceContext,
  now: Date,
  seen: readonly string[],
): Promise<NoteExcerpt[]> {
  const rows = await sql<{ id: string; at: Date; content_text: string | null }>`
    SELECT s.id, ${WRITTEN_AT} AS at, sr.content_text
      FROM sources s
      JOIN source_revisions sr ON sr.source_id = s.id AND sr.revision = s.current_revision
     WHERE s.kind IN ('capture', 'observation')
       AND ${WRITTEN_AT} BETWEEN ${new Date(now.getTime() - RECENT_DAYS * 86_400_000)} AND ${now}
       AND NOT (s.id = ANY(${sql`${[...seen]}::uuid[]`}))
     ORDER BY 2 DESC
     LIMIT ${RECENT_NOTES}
  `.execute(context.db)
  return rows.rows.flatMap((row) =>
    row.content_text ? [{ id: row.id, at: new Date(row.at), text: row.content_text }] : [],
  )
}

/** The passages of older notes closest to what was said, by words and by meaning. */
async function passagesFor(
  context: ServiceContext,
  provider: AiProvider | null,
  about: string,
  shown: ReadonlySet<string>,
): Promise<NoteExcerpt[]> {
  const query = significant(about)
  if (!query.length) return []
  const result = await hybridSearch(context, provider, {
    query: truncate(about, 600),
    anyOf: query.slice(-ANY_OF),
    kinds: ['source'],
    limit: PASSAGES + shown.size,
  }).catch(() => null)
  const ids = (result?.hits ?? [])
    .map((hit) => hit.id)
    .filter((id) => !shown.has(id))
    .slice(0, PASSAGES)
  if (!ids.length) return []
  const rows = await sql<{ id: string; at: Date; content_text: string | null }>`
    SELECT s.id, ${WRITTEN_AT} AS at, sr.content_text
      FROM sources s
      JOIN source_revisions sr ON sr.source_id = s.id AND sr.revision = s.current_revision
     WHERE s.id = ANY(${sql`${ids}::uuid[]`})
  `.execute(context.db)
  const byId = new Map(rows.rows.map((row) => [row.id, row]))
  return ids.flatMap((id) => {
    const row = byId.get(id)
    return row?.content_text
      ? [{ id, at: new Date(row.at), text: closestPassage(row.content_text, query) }]
      : []
  })
}

function significant(text: string): string[] {
  return [...wordsOf(text)].filter((word) => word.length >= 4 && !LABEL_STOPWORDS.has(word))
}

/** The stretch of a long note that shares most words with what was said. */
export function closestPassage(text: string, words: readonly string[]): string {
  if (text.length <= PASSAGE_CHARACTERS) return text
  const sentences = text.match(/[^.!?\n]+[.!?]*\s*/g) ?? [text]
  const wanted = new Set(words)
  const scores = sentences.map(
    (sentence) => [...wordsOf(sentence)].filter((word) => wanted.has(word)).length,
  )
  let best = { start: 0, score: -1 }
  for (let start = 0; start < sentences.length; start += 1) {
    let length = 0
    let score = 0
    for (let index = start; index < sentences.length; index += 1) {
      length += sentences[index]?.length ?? 0
      if (length > PASSAGE_CHARACTERS && index > start) break
      score += scores[index] ?? 0
    }
    if (score > best.score) best = { start, score }
  }
  const passage = sentences.slice(best.start).join('').slice(0, PASSAGE_CHARACTERS).trim()
  return `${best.start > 0 ? '…' : ''}${passage}…`
}

async function touchedBy(
  context: ServiceContext,
  provider: AiProvider | null,
  about: string,
  aboutId: string | null,
): Promise<EntityProfile[]> {
  const candidates = await findCandidates(context, provider, about)
  const ids = [
    ...new Set([...(aboutId ? [aboutId] : []), ...candidates.map((item) => item.id)]),
  ].slice(0, PROFILES)
  const profiles = await loadProfiles(context.db, ids, { connections: PROFILE_CONNECTIONS })
  return ids.flatMap((id) => profiles.get(id) ?? [])
}

/** Every stint of the owner's own life, so "before that" and "back then" need no looking up. */
async function ownLife(context: ServiceContext): Promise<string[]> {
  const profiles = await loadProfiles(context.db, [context.ownerEntityId], {
    connections: LIFE_LINES,
    types: LIFE,
  })
  const connections = (profiles.get(context.ownerEntityId)?.connections ?? []).toSorted((a, b) =>
    (a.from ?? a.to ?? '').localeCompare(b.from ?? b.to ?? ''),
  )
  return connectionLines(context, connections).map((line) => `- ${line}`)
}

/**
 * For someone known only by a description ("Mira's brother"), who else belongs to the same places
 * and groups. Whether one of them fits is for the reply to judge, and to say as a guess.
 */
async function alsoThere(
  context: ServiceContext,
  touched: readonly EntityProfile[],
): Promise<{ lines: Map<string, string>; objectIds: string[] }> {
  const placesOf = (profile: EntityProfile) =>
    profile.connections
      .filter((connection) => BELONGING.includes(connection.type))
      .flatMap((connection) => connection.participants.flatMap((item) => item.id ?? []))
      .filter((id) => id !== profile.id && id !== context.ownerEntityId)
  const nameless = touched.filter(
    (profile) => profile.described && profile.typeKeys.includes('core.person'),
  )
  const places = await loadProfiles(context.db, [...new Set(nameless.flatMap(placesOf))], {
    connections: PEOPLE_THERE,
    types: BELONGING,
  })
  const lines = new Map<string, string>()
  const objectIds: string[] = []
  for (const profile of nameless) {
    const known = new Set([profile.id, context.ownerEntityId])
    const others: string[] = []
    for (const place of placesOf(profile)) {
      for (const connection of places.get(place)?.connections ?? []) {
        const person = connection.participants.find((item) => item.id && item.id !== place)
        if (!person?.id || known.has(person.id)) continue
        known.add(person.id)
        objectIds.push(person.id)
        others.push(...connectionLines(context, [connection]))
      }
    }
    if (others.length) lines.set(profile.id, `  · others there: ${others.join('; ')}`)
  }
  return { lines, objectIds }
}

/** One identity as someone who knows them would sum them up. */
function profileLine(context: ServiceContext, profile: EntityProfile, money: Money): string {
  const others = profile.names.filter((name) => name !== profile.label)
  const kind = profile.typeKeys.map((key) => key.replace(/^[^.]+\./, '').replaceAll('_', ' '))
  const lines = [
    `- ${profile.label} [[${profile.id}]]${kind.length ? `, ${kind.join(', ')}` : ''}${
      others.length ? `, also ${others.join(', ')}` : ''
    }${profile.happened ? `, on ${profile.happened.slice(0, 10)}` : ''}${
      profile.described ? ', no name known' : ''
    }${profile.description ? `: ${truncate(profile.description.replace(/\s+/g, ' '), 240)}` : ''}`,
  ]
  const connections = profile.connections.filter(
    (connection) => !MONEY.includes(connection.type) || money.apart.has(connection.relationId),
  )
  for (const line of [
    ...(money.lines.get(profile.id) ?? []),
    ...connectionLines(context, connections),
  ]) {
    lines.push(`  · ${line}`)
  }
  return lines.join('\n')
}

/**
 * The connections in words, one line for each thing that holds. Two stints at the same place stay
 * two facts, but they are told together, for otherwise a reader takes one for the other.
 */
function connectionLines(
  context: ServiceContext,
  connections: readonly ProfileConnection[],
): string[] {
  const told = new Map<string, { rest: string; periods: ProfileConnection[] }>()
  for (const connection of connections) {
    const { what, standing } = connectionWords(context, connection)
    const key = `${what}|${standing}`
    const line = told.get(key) ?? { rest: standing, periods: [] }
    line.periods.push(connection)
    told.set(key, line)
  }
  return [...told].map(([key, { rest, periods }]) => {
    const what = key.slice(0, key.length - rest.length - 1)
    const when = periods
      .toSorted((a, b) => (a.from ?? a.to ?? '').localeCompare(b.from ?? b.to ?? ''))
      .flatMap((period) => periodWords(period) ?? [])
    const over = periods.every((period) => period.to !== null)
    return `${what}${when.length ? ` (${when.join(', and again ')}${over ? '; OVER' : ''})` : ''}${rest}`
  })
}

function periodWords({ from, to }: ProfileConnection): string | null {
  if (from && to) return `from ${from} to ${to}`
  if (to) return `until ${to}`
  return from ? `since ${from}` : null
}

function connectionWords(
  context: ServiceContext,
  connection: ProfileConnection,
): { what: string; standing: string } {
  const who = connection.participants
    .map(
      (participant) =>
        `${participant.role.replaceAll('_', ' ')} ${
          participant.id === context.ownerEntityId
            ? 'the owner'
            : `${participant.label}${participant.id ? ` [[${participant.id}]]` : ''}`
        }`,
    )
    .join(', ')
  const standing = [
    connection.polarity === 'negative' ? 'NOT TRUE' : null,
    connection.modality === 'actual' ? null : connection.modality,
    connection.basis === 'reported' ? 'only what someone said' : null,
    connection.basis === 'inferred' || connection.basis === 'assumed' ? 'a guess' : null,
  ].filter(Boolean)
  return {
    what: `${connection.type.replace(/^[^.]+\./, '').replaceAll('_', ' ')}: ${who}${
      connection.title ? ` as “${connection.title}”` : ''
    }`,
    standing: standing.length ? ` [${standing.join(', ')}]` : '',
  }
}

/** Every debt between the owner and these people, with who lent, how much, and what is left. */
async function moneyBetween(
  context: ServiceContext,
  touched: readonly EntityProfile[],
): Promise<Money> {
  const lines = new Map<string, string[]>()
  if (!touched.some((profile) => profile.connections.some((item) => MONEY.includes(item.type)))) {
    return { lines, apart: new Set() }
  }
  const { rows, unallocatedPayments } = await financialSummary(context)
  const what = await obligationNotes(
    context,
    rows.map((row) => row.obligationId),
  )
  const you = context.ownerEntityId
  const party = (side: { id?: string; label: string }) =>
    side.id === you ? 'the owner' : side.label
  for (const row of rows) {
    const note = what.get(row.obligationId)
    const amount = row.principal ? formatMoneyExact(row.principal, row.currency) : 'an amount'
    const debt = `${party(row.debtor)} came to owe ${party(row.creditor)} ${amount}${note ? ` (${note})` : ''}`
    const now =
      row.status === 'paid' || row.status === 'reported_settled'
        ? 'paid back in full, NOTHING LEFT'
        : row.balance === null
          ? 'what is left is not known'
          : `${formatMoneyExact(row.balance, row.currency)} still to pay`
    for (const profile of touched) {
      if (profile.id !== row.debtor.id && profile.id !== row.creditor.id) continue
      lines.set(profile.id, [...(lines.get(profile.id) ?? []), `money: ${debt}: ${now}`])
    }
  }
  return { lines, apart: new Set(unallocatedPayments.map((payment) => payment.paymentId)) }
}

export interface OpenQuestion {
  id: string
  question: string
  candidates: string[]
  note: string
}

/** The latest question a note left open. One at most: Datum is not a form. */
export async function openQuestion(
  context: ServiceContext,
  which: { id: string } | { except: readonly string[] },
): Promise<OpenQuestion | null> {
  const row = (
    await sql<{ id: string; question: string; candidates: unknown; content_text: string | null }>`
      SELECT c.id, c.question, c.candidates, sr.content_text
        FROM clarifications c
        JOIN source_revisions sr ON sr.id = c.source_revision_id
       WHERE c.status = 'open' ${
         'id' in which
           ? sql`AND c.id = ${which.id}`
           : sql`AND c.ingestion_run_id IS NULL AND NOT (c.id = ANY(${sql`${[...which.except]}::uuid[]`}))`
       }
       ORDER BY c.created_at DESC
       LIMIT 1
    `.execute(context.db)
  ).rows[0]
  if (!row) return null
  const candidates: unknown =
    typeof row.candidates === 'string' ? JSON.parse(row.candidates) : row.candidates
  return {
    id: row.id,
    question: row.question,
    candidates: Array.isArray(candidates)
      ? candidates.filter((item): item is string => typeof item === 'string')
      : [],
    note: (row.content_text ?? '').replace(/\s+/g, ' ').trim(),
  }
}

export async function ownerName(context: ServiceContext): Promise<string | null> {
  return (
    (await objectLabels(context.db, [context.ownerEntityId])).get(context.ownerEntityId) ?? null
  )
}
