import type { Executor } from '@datum/application'
import type { ExtractionResult } from '@datum/contracts'
import { LABEL_STOPWORDS, labelTokens, locateQuote, wordsOf } from '@datum/kernel'
import { sql } from 'kysely'
import { type EntityProfile, loadProfiles } from './profiles'

/**
 * Whether the note itself shows that a mention is an established identity:
 *
 * - `confirmed`: the note uses one of its names, or quotes something that matches what is known
 *   about it ("the buoys" for a project described as cheap buoys), and nothing in the note fits
 *   another identity just as well;
 * - `ambiguous`: another identity fits the same words (two people called Daniel, and the note
 *   says only "Daniel"), so the owner chooses;
 * - `unconfirmed`: nothing in the note points at it; the link is the reader's guess.
 * - `renamed`: the note calls the person by a name they are not known by ("Daniel Kaya" for a
 *   Daniel known only by his first name) and nothing else supports the link. The name could be
 *   theirs or someone else's, so the owner is asked: a wrong guess costs a duplicate, offered for
 *   merging later, and never two people silently made one.
 * - `introduced`: the note says who someone is to the owner ("my neighbour Daniel") and the Daniel
 *   who is known is nothing to the owner as far as anyone has said. A shared first name is not
 *   evidence, so the owner is asked.
 *
 * The reader's choice proposes the link and the note's words decide it, so a link is never
 * applied on the strength of the model's say-so alone.
 */
export type LinkDecision =
  | { kind: 'confirmed'; evidence: string[] }
  | { kind: 'ambiguous'; rivals: string[] }
  | { kind: 'unconfirmed' }
  | { kind: 'renamed'; names: string[] }
  | { kind: 'introduced'; as: string }

export interface LinkAssessment {
  /** Decisions for extracted entities that name an existing identity, by temp id. */
  byTempId: Map<string, LinkDecision>
  /** Identities a confirmed entity stands for: direct references to them are grounded too. */
  confirmed: Set<string>
  profiles: Map<string, EntityProfile>
}

/** Words that carry meaning: no function words, nothing so short it matches by accident. */
export function contentWords(text: string): Set<string> {
  return new Set(contentWordForms(text).keys())
}

/** Each content word by its stem, with the form the text first used, for showing to the owner. */
export function contentWordForms(text: string): Map<string, string> {
  const words = new Map<string, string>()
  for (const word of wordsOf(text)) {
    if (word.length < 4 || LABEL_STOPWORDS.has(word)) continue
    const stemmed = stem(word)
    if (!words.has(stemmed)) words.set(stemmed, word)
  }
  return words
}

/** A plural and its singular are the same word for this purpose ("buoys", "buoy"). */
function stem(word: string): string {
  return word.length > 4 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word
}

/**
 * Words of a mention's label that the note writes as a name (capitalised) and the identity is not
 * known by. Only people: a first name is shared by many, an organisation's short name rarely.
 */
function unknownNames(label: string, sourceText: string, known: ReadonlySet<string>): string[] {
  const written = new Map<string, string>()
  for (const word of sourceText.match(/\p{Lu}[\p{L}'’-]*/gu) ?? []) {
    for (const token of labelTokens(word)) if (!written.has(token)) written.set(token, word)
  }
  return labelTokens(label)
    .filter((token) => !LABEL_STOPWORDS.has(token) && !known.has(token))
    .flatMap((token) => written.get(token) ?? [])
}

export function nameTokens(profile: EntityProfile): Set<string> {
  return new Set(
    profile.names.flatMap((name) =>
      labelTokens(name).filter((token) => !LABEL_STOPWORDS.has(token)),
    ),
  )
}

/** For an event, the names of those who took part, by which it is spoken of. */
export function partakers(profile: EntityProfile): string[] {
  if (!profile.typeKeys.includes('core.event')) return []
  return profile.connections
    .filter((connection) => connection.type === 'core.participation')
    .flatMap((connection) => connection.participants)
    .filter((participant) => participant.id !== profile.id)
    .flatMap((participant) => labelTokens(participant.label))
    .filter((token) => !LABEL_STOPWORDS.has(token))
}

/** What is known about an identity in words: its names, description and connections. */
function vocabulary(profile: EntityProfile): Set<string> {
  return contentWords(
    [
      ...profile.names,
      profile.description ?? '',
      ...profile.connections.flatMap((connection) =>
        connection.participants
          .filter((participant) => participant.id !== profile.id)
          .map((participant) => participant.label),
      ),
    ].join('\n'),
  )
}

/**
 * How the note introduces someone by first name ("my neighbour Daniel"), when nothing known about
 * the person bears it out: not a word of it, and no connection to the owner at all.
 */
function introducedAs(
  sourceText: string,
  profile: EntityProfile,
  names: readonly string[],
  ownerId: string,
): string | null {
  const [name] = names
  if (names.length !== 1 || !name || !profile.typeKeys.includes('core.person')) return null
  const ties = profile.connections.flatMap((connection) =>
    connection.participants.map((participant) => participant.id),
  )
  if (ties.includes(ownerId)) return null
  const known = vocabulary(profile)
  for (const match of sourceText.matchAll(
    /(?<!\p{L})(?:[Mm]y|[Oo]ur)\s+((?:\p{Ll}[\p{L}'’-]*\s+){1,3})(\p{Lu}[\p{L}'’-]*)/gu,
  )) {
    const [, as = '', called = ''] = match
    if (!labelTokens(called).includes(name)) continue
    if (!intersect(contentWords(as), known).length) return as.trim()
  }
  return null
}

/**
 * Asked about someone by the name they are known by, the owner begins with their fuller name:
 * "What's Oda's surname?" "Lind." Further on in the answer a new name may well be someone else.
 */
function answersWho(
  options: { asked?: string; sourceText: string },
  profile: EntityProfile,
  names: readonly string[],
): boolean {
  const asked = wordsOf(options.asked ?? '')
  if (![...nameTokens(profile)].some((token) => asked.has(token))) return false
  const opening = wordsOf(options.sourceText.split(/\s+/).slice(0, 5).join(' '))
  return names.every((name) => labelTokens(name).every((token) => opening.has(token)))
}

export function intersect<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): T[] {
  return [...a].filter((value) => b.has(value))
}

export function typesCompatible(a: EntityProfile, b: EntityProfile): boolean {
  if (!a.typeKeys.length || !b.typeKeys.length) return true
  return a.typeKeys.some((key) => b.typeKeys.includes(key))
}

/** Identities that share a name token with the note: the ones a bare name could also mean. */
async function namesakes(db: Executor, tokens: ReadonlySet<string>): Promise<string[]> {
  if (!tokens.size) return []
  const rows = await sql<{ entity_id: string; label: string }>`
    SELECT a.entity_id, a.label
      FROM identity_aliases a
     WHERE NOT EXISTS (
       SELECT 1 FROM identity_mappings m
        WHERE m.from_entity_id = a.entity_id AND m.reverted_at IS NULL
     )
  `.execute(db)
  const ids = new Set<string>()
  for (const row of rows.rows) {
    if (labelTokens(row.label).some((token) => tokens.has(token))) ids.add(row.entity_id)
  }
  return [...ids]
}

export async function assessLinks(
  db: Executor,
  options: {
    ownerId: string
    sourceText: string
    /** Earlier captures in the thread: a name used there may be continued here. */
    threadText?: string
    /** What Datum had said right before the note, which tells who "she" is. */
    answering?: string
    /** What was asked right before the note, when it answers a question. */
    asked?: string
    /** Objects the owner had open while writing; a note may refer to them without naming. */
    contextObjectIds?: readonly string[]
    extraction: ExtractionResult
  },
): Promise<LinkAssessment> {
  const linked = options.extraction.entities.filter(
    (entity) => entity.existingId && entity.existingId !== options.ownerId,
  )
  const result: LinkAssessment = { byTempId: new Map(), confirmed: new Set(), profiles: new Map() }
  if (!linked.length) return result
  const noteWords = wordsOf(
    [options.sourceText, options.threadText ?? '', options.answering ?? ''].join('\n'),
  )
  const linkedIds = [...new Set(linked.map((entity) => entity.existingId as string))]
  const first = await loadProfiles(db, linkedIds)
  const mentionedTokens = [...first.values()].flatMap((profile) =>
    [...nameTokens(profile)].filter((token) => noteWords.has(token)),
  )
  const rivalIds = (await namesakes(db, new Set(mentionedTokens))).filter(
    (id) => !first.has(id) && id !== options.ownerId,
  )
  const profiles = new Map([...first, ...(await loadProfiles(db, rivalIds))])
  result.profiles = profiles
  const contextObjects = new Set(options.contextObjectIds ?? [])

  const signals = (profile: EntityProfile, quoteWords: ReadonlySet<string>) => ({
    names: [...nameTokens(profile)].filter((token) => noteWords.has(token)),
    descriptors: [
      ...new Set([
        ...intersect(quoteWords, vocabulary(profile)),
        ...partakers(profile).filter((token) => noteWords.has(token)),
      ]),
    ],
  })

  for (const entity of linked) {
    const profile = profiles.get(entity.existingId as string)
    if (!profile) continue
    const quote = entity.identityEvidence?.trim()
    const quoteWords =
      quote && locateQuote(options.sourceText, quote) ? contentWords(quote) : new Set<string>()
    const own = signals(profile, quoteWords)
    if (!own.names.length && !own.descriptors.length && !contextObjects.has(profile.id)) {
      result.byTempId.set(entity.tempId, { kind: 'unconfirmed' })
      continue
    }
    const newNames = profile.typeKeys.includes('core.person')
      ? unknownNames(entity.label, options.sourceText, nameTokens(profile))
      : []
    // Support beyond the name the note uses: anything else known about them, said in the note.
    const mention = new Set([...labelTokens(entity.label), ...contentWords(entity.label)])
    const supported = [...own.names, ...own.descriptors].some((word) => !mention.has(word))
    if (
      newNames.length &&
      !supported &&
      !contextObjects.has(profile.id) &&
      !answersWho(options, profile, newNames)
    ) {
      result.byTempId.set(entity.tempId, { kind: 'renamed', names: newNames })
      continue
    }
    const as = introducedAs(options.sourceText, profile, own.names, options.ownerId)
    if (as && !contextObjects.has(profile.id)) {
      result.byTempId.set(entity.tempId, { kind: 'introduced', as })
      continue
    }
    // Another identity fits whenever everything that points here points there as well.
    const rivals = [...profiles.values()].filter((other) => {
      if (other.id === profile.id || !typesCompatible(profile, other)) return false
      const theirs = signals(other, quoteWords)
      const shared = new Set([...theirs.names, ...theirs.descriptors.map((word) => `~${word}`)])
      return [...own.names, ...own.descriptors.map((word) => `~${word}`)].every((signal) =>
        shared.has(signal),
      )
    })
    if (rivals.length && !contextObjects.has(profile.id)) {
      result.byTempId.set(entity.tempId, {
        kind: 'ambiguous',
        rivals: rivals.map((rival) => rival.label),
      })
      continue
    }
    result.byTempId.set(entity.tempId, {
      kind: 'confirmed',
      evidence: [...own.names, ...own.descriptors],
    })
    result.confirmed.add(profile.id)
  }
  return result
}
