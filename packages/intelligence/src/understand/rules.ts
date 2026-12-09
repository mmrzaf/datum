import type { Executor } from '@datum/application'
import { type DateValue, partialDateRange } from '@datum/contracts'
import { sql } from 'kysely'
import { connectedPairs, heldConnections, pairKey } from './premises'
import type { Derived } from './types'

/**
 * Exact rules: what follows from connections the owner holds, with no judgement involved. Each
 * conclusion is a connection type the catalog has, so confirming it records an ordinary claim.
 */
export interface Rule {
  key: string
  version: number
  derive(db: Executor, ownerId: string): Promise<Derived[]>
}

/** Ways two people are already known to be connected; a rule never offers what is recorded. */
export const PERSONAL_TYPES = [
  'core.knows',
  'core.family',
  'core.friendship',
  'core.partnership',
  'core.colleague',
  'core.classmate',
  'core.manager_of',
] as const

interface SharedPeriodSpec {
  key: string
  source: string
  member: string
  hub: string
  conclusion: string
  roles: { first: string; second: string; hub: string }
  explain: (pair: string, hub: string, period: string) => string
}

interface Stint {
  member: string
  hub: string
  revision: string
  from: DateValue | null
  to: DateValue | null
}

/** The earliest and latest a partial date can mean; an unknown bound is open. */
function bounds(date: DateValue | null): { earliest: string; latest: string } | null {
  if (!date) return null
  const range = partialDateRange(date.value)
  return { earliest: range.start, latest: range.end }
}

/**
 * Whether two periods overlap: `certain` when they overlap however their dates are read (both are
 * bounded, and the latest either can have started is before the earliest either can have ended),
 * `possible` when some reading makes them overlap. A period with no start counts only from its
 * end. A missing end may mean "still" or "not known" (the two are not told apart yet), so it
 * never makes an overlap certain.
 */
function overlap(a: Stint, b: Stint): 'certain' | 'possible' | null {
  const [aFrom, aTo, bFrom, bTo] = [bounds(a.from), bounds(a.to), bounds(b.from), bounds(b.to)]
  const startA = aFrom?.earliest ?? aTo?.earliest
  const startB = bFrom?.earliest ?? bTo?.earliest
  if (!startA || !startB) return null
  const possible =
    laterDate(startA, startB) <= earlierDate(aTo?.latest ?? OPEN_END, bTo?.latest ?? OPEN_END)
  if (!possible) return null
  if (!aFrom || !aTo || !bFrom || !bTo) return 'possible'
  return laterDate(aFrom.latest, bFrom.latest) <= earlierDate(aTo.earliest, bTo.earliest)
    ? 'certain'
    : 'possible'
}

const OPEN_END = '9999-12-31'

/** ISO dates compare as strings. */
function laterDate(a: string, b: string): string {
  return a > b ? a : b
}

function earlierDate(a: string, b: string): string {
  return a < b ? a : b
}

/** The shared period as far as both dates show it: the later start and the earlier end. */
function sharedSpan(a: Stint, b: Stint): { from: DateValue | null; to: DateValue | null } {
  const later = (x: DateValue | null, y: DateValue | null) =>
    x && y ? (partialDateRange(x.value).start >= partialDateRange(y.value).start ? x : y) : null
  const earlier = (x: DateValue | null, y: DateValue | null) =>
    x && y ? (partialDateRange(x.value).end <= partialDateRange(y.value).end ? x : y) : (x ?? y)
  return { from: later(a.from, b.from), to: earlier(a.to, b.to) }
}

/**
 * Two people held the same kind of place (a job at one organization, study at one institution)
 * at the same time. A certain overlap follows; one that only may have happened is plausible.
 */
function sharedPeriod(spec: SharedPeriodSpec): Rule {
  return {
    key: spec.key,
    version: 1,
    async derive(db, ownerId) {
      const rows = await sql<Stint>`
        WITH ${heldConnections(ownerId, [spec.source])}
        SELECT m.object_id::text AS member, h.object_id::text AS hub, m.revision_id::text AS revision,
               m.valid_from AS "from", m.valid_to AS "to"
          FROM held m
          JOIN held h ON h.relation_id = m.relation_id AND h.role_key = ${spec.hub}
         WHERE m.role_key = ${spec.member} AND m.validity_kind = 'interval'
           -- The owner knows who they worked or studied with; that is nothing to find.
           AND m.object_id <> ${ownerId}
           AND (m.valid_from IS NOT NULL OR m.valid_to IS NOT NULL)
         ORDER BY h.object_id, m.object_id, m.revision_id
      `.execute(db)
      const byHub = new Map<string, Stint[]>()
      for (const stint of rows.rows) byHub.set(stint.hub, [...(byHub.get(stint.hub) ?? []), stint])
      const found: Array<{ a: Stint; b: Stint; certainty: 'certain' | 'possible' }> = []
      for (const stints of byHub.values()) {
        for (const a of stints) {
          for (const b of stints) {
            if (a.member >= b.member) continue
            const certainty = overlap(a, b)
            if (certainty) found.push({ a, b, certainty })
          }
        }
      }
      if (!found.length) return []
      const known = await connectedPairs(db, PERSONAL_TYPES)
      const labels = await labelsOf(
        db,
        found.flatMap(({ a, b }) => [a.member, b.member, a.hub]),
        ownerId,
      )
      // One conclusion per pair and place: a certain overlap wins, then the earliest.
      const best = new Map<string, (typeof found)[number]>()
      for (const item of found) {
        if (known.has(pairKey(item.a.member, item.b.member))) continue
        const key = `${pairKey(item.a.member, item.b.member)} ${item.a.hub}`
        const current = best.get(key)
        if (!current || (current.certainty === 'possible' && item.certainty === 'certain')) {
          best.set(key, item)
        }
      }
      return [...best.values()].map(({ a, b, certainty }) => {
        const span = sharedSpan(a, b)
        const follows = certainty === 'certain'
        return {
          kind: 'rule' as const,
          ruleKey: spec.key,
          ruleVersion: 2,
          label: follows ? ('follows' as const) : ('plausible' as const),
          conclusion: {
            type: spec.conclusion,
            roles: {
              [spec.roles.first]: a.member,
              [spec.roles.second]: b.member,
              [spec.roles.hub]: a.hub,
            },
            ...(span.from ? { from: span.from } : {}),
            ...(span.to ? { to: span.to } : {}),
          },
          premises: [a.revision, b.revision],
          explanation: spec.explain(
            namePair(labels.get(a.member) ?? 'Someone', labels.get(b.member) ?? 'someone'),
            labels.get(a.hub) ?? 'the same place',
            describePeriod(span.from?.value ?? null, span.to?.value ?? null, follows),
          ),
          score: follows ? 1 : 0.5,
        }
      })
    },
  }
}

const PART_OF_DEPTH = 4

/** Something is part of a whole that is itself part of a larger one. */
const partOfChain: Rule = {
  key: 'part_of.chain',
  version: 1,
  async derive(db, ownerId) {
    const rows = await sql<{ part: string; whole: string; revisions: string[] }>`
      WITH RECURSIVE ${heldConnections(ownerId, ['core.part_of'])},
      edge AS (
        SELECT p.object_id AS part, w.object_id AS whole, p.revision_id
          FROM held p
          JOIN held w ON w.relation_id = p.relation_id AND w.role_key = 'whole'
         WHERE p.role_key = 'part'
      ),
      chain AS (
        SELECT part, whole, ARRAY[revision_id] AS revisions, ARRAY[part, whole] AS path, 1 AS depth
          FROM edge
        UNION ALL
        SELECT c.part, e.whole, c.revisions || e.revision_id, c.path || e.whole, c.depth + 1
          FROM chain c
          JOIN edge e ON e.part = c.whole
         WHERE c.depth < ${PART_OF_DEPTH} AND NOT e.whole = ANY(c.path)
      )
      SELECT DISTINCT ON (part, whole) part::text, whole::text, revisions::text[] AS revisions
        FROM chain
       WHERE depth >= 2
         AND NOT EXISTS (SELECT 1 FROM edge direct WHERE direct.part = chain.part AND direct.whole = chain.whole)
       ORDER BY part, whole, depth
    `.execute(db)
    if (!rows.rows.length) return []
    const known = await connectedPairs(db, ['core.part_of'])
    const labels = await labelsOf(
      db,
      rows.rows.flatMap((row) => [row.part, row.whole]),
      ownerId,
    )
    return rows.rows
      .filter((row) => !known.has(pairKey(row.part, row.whole)))
      .map((row) => ({
        kind: 'rule' as const,
        ruleKey: 'part_of.chain',
        ruleVersion: 1,
        label: 'follows' as const,
        conclusion: {
          type: 'core.part_of',
          roles: { part: row.part, whole: row.whole },
        },
        premises: row.revisions,
        explanation: `${labels.get(row.part) ?? 'It'} is part of something that is part of ${labels.get(row.whole) ?? 'a larger whole'}.`,
        score: 1,
      }))
  },
}

export const RULES: readonly Rule[] = [
  sharedPeriod({
    key: 'colleague.shared_employer',
    source: 'core.employment',
    member: 'employee',
    hub: 'employer',
    conclusion: 'core.colleague',
    roles: { first: 'person', second: 'colleague', hub: 'organization' },
    explain: (pair, hub, period) => `${pair} both worked at ${hub}${period}.`,
  }),
  sharedPeriod({
    key: 'classmate.shared_institution',
    source: 'core.education',
    member: 'student',
    hub: 'institution',
    conclusion: 'core.classmate',
    roles: { first: 'person', second: 'classmate', hub: 'institution' },
    explain: (pair, hub, period) => `${pair} both studied at ${hub}${period}.`,
  }),
  partOfChain,
]

function describePeriod(from: string | null, to: string | null, certain: boolean): string {
  const year = (date: string) => date.slice(0, 4)
  if (!certain) {
    const known = from ?? to
    const around =
      from && to && year(from) !== year(to)
        ? `${year(from)}–${year(to)}`
        : known
          ? year(known)
          : null
    return `, perhaps at the same time${around ? ` (around ${around})` : ''}`
  }
  if (from && to) {
    return year(from) === year(to) ? ` in ${year(from)}` : ` between ${year(from)} and ${year(to)}`
  }
  return ' at the same time'
}

/** Two names in alphabetical order, so a pair always reads the same way. */
export function namePair(first: string, second: string): string {
  const [a, b] = second.localeCompare(first) < 0 ? [second, first] : [first, second]
  return `${a} and ${b}`
}

/** Labels for explanations; the owner reads as "You". */
export async function labelsOf(
  db: Executor,
  ids: readonly string[],
  ownerId: string,
): Promise<Map<string, string>> {
  const unique = [...new Set(ids)]
  if (!unique.length) return new Map()
  const rows = await sql<{ id: string; label: string }>`
    SELECT id::text, label FROM v_object_label
     WHERE id IN (${sql.join(unique.map((id) => sql`${id}::uuid`))})
  `.execute(db)
  const labels = new Map(rows.rows.map((row) => [row.id, row.label]))
  labels.set(ownerId, 'You')
  return labels
}
