import type { ServiceContext } from '@datum/application'
import { loadCatalog } from '@datum/database'
import { normalizeLabel } from '@datum/kernel'
import { sql } from 'kysely'

export interface MentionCandidate {
  id: string
  label: string
  /** True when the model actually looked this item up while answering. */
  retrieved: boolean
}

export interface Mention {
  id: string
  start: number
  end: number
}

const MIN_LENGTH = 3
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Finds the items an answer talks about. A name that could mean two different items is
 * linked only when exactly one of them was looked up for this answer; otherwise it stays
 * plain text, because guessing which "Priya" was meant is worse than not linking.
 * The longest name wins where names overlap, and each item is linked once, at its first
 * mention.
 */
export function findMentions(text: string, candidates: readonly MentionCandidate[]): Mention[] {
  const byLabel = new Map<string, Map<string, MentionCandidate>>()
  for (const candidate of candidates) {
    const label = candidate.label.trim()
    if (label.length < MIN_LENGTH) continue
    const key = label.toLowerCase()
    const group = byLabel.get(key) ?? new Map<string, MentionCandidate>()
    const known = group.get(candidate.id)
    group.set(
      candidate.id,
      known
        ? { ...known, retrieved: known.retrieved || candidate.retrieved }
        : { ...candidate, label },
    )
    byLabel.set(key, group)
  }
  const usable: Array<{ id: string; label: string }> = []
  for (const group of byLabel.values()) {
    const all = [...group.values()]
    const chosen =
      all.length === 1
        ? all[0]
        : all.filter((item) => item.retrieved).length === 1
          ? all.find((item) => item.retrieved)
          : undefined
    if (chosen) usable.push({ id: chosen.id, label: chosen.label })
  }
  usable.sort((a, b) => b.label.length - a.label.length)
  const taken: Mention[] = []
  const linked = new Set<string>()
  for (const item of usable) {
    if (linked.has(item.id)) continue
    const pattern = new RegExp(
      `(?<![\\p{L}\\p{N}])${escapeRegExp(item.label)}(?![\\p{L}\\p{N}])`,
      'giu',
    )
    for (const match of text.matchAll(pattern)) {
      const start = match.index ?? 0
      const end = start + match[0].length
      if (taken.some((other) => start < other.end && end > other.start)) continue
      taken.push({ id: item.id, start, end })
      linked.add(item.id)
      break
    }
  }
  return taken.sort((a, b) => a.start - b.start)
}

/** Capitalised runs of one to four words, which is where names live in a sentence. */
function phrasesIn(text: string): string[] {
  const words = [...text.matchAll(/[\p{Lu}][\p{L}\p{N}'’-]*/gu)]
  const phrases = new Set<string>()
  for (let i = 0; i < words.length; i += 1) {
    let phrase = ''
    let previousEnd = -1
    for (let n = 0; n < 4 && i + n < words.length; n += 1) {
      const word = words[i + n]
      if (!word || word.index === undefined) break
      if (previousEnd >= 0 && text.slice(previousEnd, word.index).trim() !== '') break
      phrase = previousEnd >= 0 ? `${phrase} ${word[0]}` : word[0]
      previousEnd = word.index + word[0].length
      phrases.add(phrase)
    }
  }
  return [...phrases].slice(0, 80)
}

/** Looks the names in an answer up in the record and returns the links to show. */
export async function mentionsFor(
  context: ServiceContext,
  text: string,
  retrievedIds: ReadonlySet<string>,
): Promise<Mention[]> {
  const candidates: MentionCandidate[] = []
  const retrieved = [...retrievedIds]
  const merged = sql`NOT EXISTS (
    SELECT 1 FROM identity_mappings m
     WHERE m.from_entity_id = a.entity_id AND m.reverted_at IS NULL)`
  if (retrieved.length) {
    const rows = await sql<{ entity_id: string; label: string; type_keys: string[] }>`
      SELECT a.entity_id, a.label,
             ARRAY(SELECT DISTINCT d.key
                     FROM propositions p
                     JOIN assertions ass ON ass.current_proposition_id = p.id
                     JOIN assertion_revisions ar
                       ON ar.assertion_id = ass.id AND ar.revision = ass.current_revision
                     JOIN definitions d ON d.id = p.definition_id
                    WHERE p.kind = 'classification' AND p.subject_id = a.entity_id
                      AND ar.status <> 'retracted' AND ar.polarity = 'positive') AS type_keys
        FROM identity_aliases a
       WHERE a.entity_id = ANY(${sql`${retrieved}::uuid[]`}) AND ${merged}
    `.execute(context.db)
    const catalog = await loadCatalog(context.db)
    const firstNames: Array<{ id: string; label: string; normalized: string }> = []
    for (const row of rows.rows) {
      candidates.push({ id: row.entity_id, label: row.label, retrieved: true })
      const [first, ...rest] = row.label.trim().split(/\s+/)
      const person = row.type_keys.some(
        (key) => catalog.byKey.has(key) && catalog.typeKeysIncluding(key).includes('core.person'),
      )
      if (person && first && rest.length && first.length >= MIN_LENGTH) {
        firstNames.push({ id: row.entity_id, label: first, normalized: normalizeLabel(first) })
      }
    }
    // A first name stands for the person only when nobody else in the record shares it.
    const shared = firstNames.length
      ? await sql<{ first: string; n: number }>`
          SELECT split_part(a.normalized, ' ', 1) AS first, count(DISTINCT a.entity_id)::int AS n
            FROM identity_aliases a
           WHERE split_part(a.normalized, ' ', 1)
                 = ANY(${sql`${firstNames.map((name) => name.normalized)}::text[]`})
             AND ${merged}
           GROUP BY 1
        `.execute(context.db)
      : { rows: [] }
    const holders = new Map(shared.rows.map((row) => [row.first, row.n]))
    for (const name of firstNames) {
      if (holders.get(name.normalized) === 1) {
        candidates.push({ id: name.id, label: name.label, retrieved: true })
      }
    }
  }
  const phrases = phrasesIn(text)
  if (phrases.length) {
    const rows = await sql<{ entity_id: string; label: string }>`
      SELECT a.entity_id, a.label FROM identity_aliases a
       WHERE a.normalized IN (${sql.join(
         phrases.map((phrase) => sql`${normalizeLabel(phrase)}`),
         sql`, `,
       )})
         AND ${merged}
       LIMIT 60
    `.execute(context.db)
    for (const row of rows.rows) {
      candidates.push({
        id: row.entity_id,
        label: row.label,
        retrieved: retrievedIds.has(row.entity_id),
      })
    }
  }
  return findMentions(text, candidates)
}
