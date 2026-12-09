import type { Executor } from '@datum/application'
import type { PossibleDuplicate } from '@datum/contracts'
import { foldLabel, LABEL_STOPWORDS, labelTokens, nameCorrespondence } from '@datum/kernel'
import { sql } from 'kysely'
import { contentWordForms, contentWords, intersect, typesCompatible } from './decide'
import { type EntityProfile, loadProfiles } from './profiles'

/**
 * A name token shared by more identities than this says little about any pair of them ("van",
 * a common first name); pairs are then found through their other names.
 */
const TOKEN_BLOCK_LIMIT = 40

type NameMatch = { kind: 'same'; name: string } | { kind: 'part'; short: string; full: string }

function bestNameMatch(a: EntityProfile, b: EntityProfile): NameMatch | null {
  let part: NameMatch | null = null
  for (const first of a.names) {
    for (const second of b.names) {
      if (foldLabel(first) === foldLabel(second)) return { kind: 'same', name: first }
      if (part) continue
      if (nameCorrespondence(first, second) === 'part')
        part = { kind: 'part', short: first, full: second }
      else if (nameCorrespondence(second, first) === 'part') {
        part = { kind: 'part', short: second, full: first }
      }
    }
  }
  return part
}

function neighbours(profile: EntityProfile, ownerId: string): Map<string, string> {
  const found = new Map<string, string>()
  for (const connection of profile.connections) {
    for (const participant of connection.participants) {
      if (!participant.id || participant.id === profile.id || participant.id === ownerId) continue
      found.set(participant.id, participant.label)
    }
  }
  return found
}

function nameTokens(name: string): string[] {
  return labelTokens(name).filter((token) => !LABEL_STOPWORDS.has(token))
}

/**
 * Identities that could be one person, place or thing, for the owner to decide. A pair needs
 * evidence from its names: the same name, or one a whole-word part of the other. A part alone
 * ("Daniel" and "Daniel Weber") counts only when no other identity has a fuller name it fits, or
 * when the two share a connection or words in what is known about them. Identities connected to
 * each other are different by that connection, and a pair the owner called different stays so.
 */
export async function findPossibleDuplicates(
  db: Executor,
  ownerId: string,
): Promise<PossibleDuplicate[]> {
  const names = await sql<{ entity_id: string; label: string }>`
    SELECT a.entity_id, a.label
      FROM identity_aliases a
     WHERE a.entity_id <> ${ownerId}
       AND NOT EXISTS (
         SELECT 1 FROM identity_mappings m
          WHERE m.from_entity_id = a.entity_id AND m.reverted_at IS NULL
       )
  `.execute(db)
  const byToken = new Map<string, Set<string>>()
  for (const row of names.rows) {
    for (const token of nameTokens(row.label)) {
      const ids = byToken.get(token) ?? new Set<string>()
      ids.add(row.entity_id)
      byToken.set(token, ids)
    }
  }
  const pairs = new Set<string>()
  for (const ids of byToken.values()) {
    if (ids.size < 2 || ids.size > TOKEN_BLOCK_LIMIT) continue
    const list = [...ids].sort()
    for (const [index, first] of list.entries()) {
      for (const second of list.slice(index + 1)) pairs.add(`${first} ${second}`)
    }
  }
  if (!pairs.size) return []

  const distinct = await distinctPairs(db)
  const ids = [...new Set([...pairs].flatMap((pair) => pair.split(' ')))]
  const profiles = await loadProfiles(db, ids)
  const namesOf = new Map<string, string[]>()
  for (const row of names.rows) {
    namesOf.set(row.entity_id, [...(namesOf.get(row.entity_id) ?? []), row.label])
  }

  /** Identities, other than `except`, with a name that `short` is the same as or a part of. */
  const fitting = (short: string, except: string, like: EntityProfile): string[] => {
    const tokens = nameTokens(short)
    const pool = byToken.get(tokens[0] ?? '') ?? new Set<string>()
    return [...pool].filter((id) => {
      if (id === except) return false
      const profile = profiles.get(id)
      if (profile && !typesCompatible(profile, like)) return false
      return (namesOf.get(id) ?? []).some((name) => nameCorrespondence(short, name) !== null)
    })
  }

  const found: Array<PossibleDuplicate & { rank: number }> = []
  for (const pair of pairs) {
    if (distinct.has(pair)) continue
    const [firstId, secondId] = pair.split(' ') as [string, string]
    const first = profiles.get(firstId)
    const second = profiles.get(secondId)
    if (!first || !second || !typesCompatible(first, second)) continue
    const connected = first.connections.some((connection) =>
      connection.participants.some((participant) => participant.id === secondId),
    )
    if (connected) continue
    const match = bestNameMatch(first, second)
    if (!match) continue

    const firstNeighbours = neighbours(first, ownerId)
    const sharedNeighbours = intersect(
      new Set(firstNeighbours.keys()),
      new Set(neighbours(second, ownerId).keys()),
    ).map((id) => firstNeighbours.get(id) ?? id)
    const firstWords = contentWordForms(first.description ?? '')
    const sharedWords = intersect(
      new Set(firstWords.keys()),
      contentWords(second.description ?? ''),
    ).map((stem) => firstWords.get(stem) ?? stem)
    const reasons: string[] = []
    if (match.kind === 'same') {
      reasons.push(`Both are called “${match.name}”`)
    } else {
      const shortHolder = (first.names.includes(match.short) ? first : second).id
      const others = fitting(match.short, shortHolder, first)
      if (others.length > 1 && !sharedNeighbours.length && !sharedWords.length) continue
      reasons.push(`“${match.short}” could be short for “${match.full}”`)
    }
    if (sharedNeighbours.length) reasons.push(`Both connected to ${sharedNeighbours.join(', ')}`)
    if (sharedWords.length)
      reasons.push(`Both described with ${sharedWords.slice(0, 4).join(', ')}`)

    const fuller = (profile: EntityProfile) =>
      [labelTokens(profile.label).length, profile.connections.length] as const
    const [a, b] = [fuller(first), fuller(second)]
    const keepFirst = a[0] !== b[0] ? a[0] > b[0] : a[1] >= b[1]
    const [keep, merge] = keepFirst ? [first, second] : [second, first]
    found.push({
      keep: { id: keep.id, label: keep.label },
      merge: { id: merge.id, label: merge.label },
      reasons,
      rank: (match.kind === 'same' ? 10 : 0) + sharedNeighbours.length + sharedWords.length,
    })
  }
  return found
    .sort((a, b) => b.rank - a.rank || a.keep.label.localeCompare(b.keep.label))
    .map(({ rank: _rank, ...duplicate }) => duplicate)
}

/**
 * Pairs the owner called different, followed through merges to the identities they are now, so
 * merging one of them never brings the question back. One step is enough: a merge into an
 * identity that others were merged into is refused, so merges never chain.
 */
export async function distinctPairs(db: Executor): Promise<Set<string>> {
  const rows = await sql<{ first: string; second: string }>`
    SELECT COALESCE(mf.to_entity_id, d.first_entity_id)::text AS first,
           COALESCE(ms.to_entity_id, d.second_entity_id)::text AS second
      FROM identity_distinctions d
      LEFT JOIN identity_mappings mf ON mf.from_entity_id = d.first_entity_id AND mf.reverted_at IS NULL
      LEFT JOIN identity_mappings ms ON ms.from_entity_id = d.second_entity_id AND ms.reverted_at IS NULL
  `.execute(db)
  return new Set(rows.rows.map((row) => [row.first, row.second].sort().join(' ')))
}
