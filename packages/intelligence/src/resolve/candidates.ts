import type { ServiceContext } from '@datum/application'
import { foldLabel, LABEL_STOPWORDS, labelTokens, mentionCandidates, wordsOf } from '@datum/kernel'
import { sql } from 'kysely'
import { semanticSearch } from '../embeddings'
import type { AiProvider } from '../provider'

/** Identities shown by name: enough for a busy note, few enough to read. */
const NAME_LIMIT = 14
/** Identities found by meaning rather than name: a description of something already known. */
const SEMANTIC_LIMIT = 6
/**
 * Cosine similarity below which a note and an identity share vocabulary, not a subject. The
 * floor only trims the tail: the reader still decides whether a shown identity is meant.
 */
const SEMANTIC_FLOOR = 0.3

export interface Candidate {
  id: string
  /** How it was found: by one of its names, or by what the note is about. */
  found: 'name' | 'meaning'
  score: number
}

/**
 * The established identities a note may be about. A name counts when it appears whole, or when
 * one of its words does (a first name, a surname), weighted by how rare that word is among all
 * names: "Daniel" is weak evidence when two people are called Daniel. Matching is on whole
 * words, so "same" never finds Sam. Identities the note describes without naming come from the
 * semantic index over identity profiles.
 */
export async function findCandidates(
  context: ServiceContext,
  provider: AiProvider | null,
  text: string,
): Promise<Candidate[]> {
  const rows = await sql<{ entity_id: string; label: string; created_at: Date }>`
    SELECT a.entity_id, a.label, o.created_at
      FROM identity_aliases a
      JOIN objects o ON o.id = a.entity_id
     WHERE a.entity_id <> ${context.ownerEntityId}
       AND NOT EXISTS (
         SELECT 1 FROM identity_mappings m
          WHERE m.from_entity_id = a.entity_id AND m.reverted_at IS NULL
       )
     ORDER BY a.label, o.created_at
  `.execute(context.db)
  const words = wordsOf(text)
  const tokensByAlias = rows.rows.map((row) => ({
    ...row,
    tokens: labelTokens(row.label).filter((token) => !LABEL_STOPWORDS.has(token)),
  }))
  const frequency = new Map<string, number>()
  for (const alias of tokensByAlias) {
    for (const token of new Set(alias.tokens)) frequency.set(token, (frequency.get(token) ?? 0) + 1)
  }
  const total = Math.max(tokensByAlias.length, 1)
  const byName = new Map<string, { score: number; label: string; created: number }>()
  for (const alias of tokensByAlias) {
    let score = 0
    if (foldLabel(alias.label).length >= 2 && mentionCandidates(text, alias.label)) {
      score = 10 + alias.tokens.length
    } else {
      for (const token of alias.tokens) {
        if (token.length < 3 || !words.has(token)) continue
        score += Math.log(1 + total / (frequency.get(token) ?? 1))
      }
    }
    if (score > (byName.get(alias.entity_id)?.score ?? 0)) {
      byName.set(alias.entity_id, {
        score,
        label: alias.label,
        created: new Date(alias.created_at).getTime(),
      })
    }
  }
  // Ties break on the name, then on which was known first, never the id: ids differ between
  // installations, and the reader must see the same candidates in the same order for the same
  // knowledge. Two identities can share a name (two climbing sessions at one gym).
  const candidates: Candidate[] = [...byName.entries()]
    .sort(
      ([, a], [, b]) =>
        b.score - a.score || a.label.localeCompare(b.label) || a.created - b.created,
    )
    .slice(0, NAME_LIMIT)
    .map(([id, { score }]) => ({ id, found: 'name' as const, score }))
  const semantic = await semanticSearch(context, provider, text, {
    limit: SEMANTIC_LIMIT + candidates.length,
    kinds: ['entity'],
  })
  const known = new Set(candidates.map((candidate) => candidate.id))
  const active = new Set(rows.rows.map((row) => row.entity_id))
  let added = 0
  for (const hit of semantic.hits) {
    if (added >= SEMANTIC_LIMIT) break
    if (hit.semanticScore < SEMANTIC_FLOOR) break
    if (known.has(hit.id) || !active.has(hit.id)) continue
    candidates.push({ id: hit.id, found: 'meaning', score: hit.semanticScore })
    known.add(hit.id)
    added += 1
  }
  return candidates
}
