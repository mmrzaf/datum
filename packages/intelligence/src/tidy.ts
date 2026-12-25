import type { ExtractedRelation, ExtractionRef, ExtractionResult } from '@datum/contracts'
import { partialDateRange } from '@datum/contracts'
import type { CatalogSnapshot } from '@datum/database'
import { isSubtypeOf, wordsOf } from '@datum/kernel'
import { nameTokens } from './resolve/decide'
import type { EntityProfile } from './resolve/profiles'

const GUESSED = new Set(['inferred', 'assumed'])
/** Connections that say little more than that two things were mentioned together. */
const LOOSE = new Set(['core.knows', 'core.related_to'])
const PASSING = new Set(['core.about', 'core.related_to'])

/**
 * Puts a reading in order before anyone looks at it: whose word it is, which connections the note
 * really makes, and which things are worth keeping. Nothing is lost by leaving something out, for
 * the note itself is always kept.
 */
export function tidyExtraction(extraction: ExtractionResult, ownerId: string): ExtractionResult {
  const spoken = {
    ...extraction,
    relations: extraction.relations.map((item) => inOwnersVoice(item, ownerId)),
    claims: extraction.claims.map((item) => inOwnersVoice(item, ownerId)),
    updates: extraction.updates.map((item) => inOwnersVoice(item, ownerId)),
  }
  const exact = new Set(
    spoken.relations.filter((relation) => !LOOSE.has(relation.type)).map(participants),
  )
  const relations = spoken.relations.filter(
    (relation) =>
      !LOOSE.has(relation.type) ||
      !(GUESSED.has(relation.basis) || onlySeen(relation) || exact.has(participants(relation))),
  )
  return withoutPassingMentions({ ...spoken, relations })
}

/** What the owner is said to have reported is simply what the owner says. */
function inOwnersVoice<T extends { basis: string; assertedBy?: ExtractionRef | undefined }>(
  item: T,
  ownerId: string,
): T {
  const by = item.assertedBy
  if (by?.kind !== 'me' && !(by?.kind === 'existing' && by.id === ownerId)) return item
  return {
    ...item,
    assertedBy: { kind: 'me' },
    basis: item.basis === 'reported' ? 'stated' : item.basis,
  }
}

/** Seeing someone is taking part in something together, not getting to know them. */
function onlySeen(relation: ExtractedRelation): boolean {
  return (
    relation.type === 'core.knows' &&
    relation.basis === 'observed' &&
    !(relation.validity?.kind === 'interval' && relation.validity.from)
  )
}

function participants(relation: ExtractedRelation): string {
  return Object.values(relation.roles)
    .map((term) => ('value' in term ? JSON.stringify(term.value) : refKey(term)))
    .sort((a, b) => a.localeCompare(b))
    .join('|')
}

function refKey(ref: ExtractionRef): string {
  return ref.kind === 'me' ? 'me' : ref.id
}

/**
 * A new subject that has no name of its own, only a phrase from the note, and that nothing is said
 * of except that something is about it, is a passing mention and not something to come back to.
 */
function withoutPassingMentions(extraction: ExtractionResult): ExtractionResult {
  const uses = (id: string, relation: ExtractedRelation): boolean =>
    Object.values(relation.roles).some((term) =>
      'value' in term ? isTemp(term.value, id) : isTemp(term, id),
    ) || relation.properties.some((property) => isTemp(property.value, id))
  const passing = extraction.entities.filter(
    (entity) =>
      !entity.existingId &&
      entity.labelKind === 'description' &&
      entity.types.every((type) => type === 'core.concept') &&
      !extraction.claims.some(
        (claim) =>
          isTemp(claim.subject, entity.tempId) ||
          isTemp(claim.value, entity.tempId) ||
          isTemp(claim.context, entity.tempId),
      ) &&
      extraction.relations.every(
        (relation) =>
          (PASSING.has(relation.type) || !uses(entity.tempId, relation)) &&
          !isTemp(relation.context, entity.tempId),
      ),
  )
  if (!passing.length) return extraction
  const left = new Set(passing.map((entity) => entity.tempId))
  return {
    ...extraction,
    entities: extraction.entities.filter((entity) => !left.has(entity.tempId)),
    relations: extraction.relations.filter(
      (relation) => !passing.some((entity) => uses(entity.tempId, relation)),
    ),
  }
}

function isTemp(value: object | undefined, id: string): boolean {
  if (!value || !('kind' in value) || !('id' in value)) return false
  return (value.kind === 'temp' || value.kind === 'tempReference') && value.id === id
}

/**
 * An event that is over cannot happen again: when a note dates a known one after the day it took
 * place, it tells of another one like it. A date still ahead can simply have been moved.
 */
export function apartFromPastEvents(
  extraction: ExtractionResult,
  profiles: ReadonlyMap<string, Pick<EntityProfile, 'happened'>>,
  written: string,
): ExtractionResult {
  const again = new Set(
    extraction.entities.flatMap((entity) => {
      const before = entity.existingId ? profiles.get(entity.existingId)?.happened : null
      const now = extraction.claims.find(
        (claim) =>
          claim.property === 'core.occurred_at' &&
          !claim.corrects &&
          (isTemp(claim.subject, entity.tempId) ||
            (claim.subject.kind === 'existing' && claim.subject.id === entity.existingId)),
      )?.value
      if (!before || (now?.kind !== 'date' && now?.kind !== 'instant')) return []
      const last = lastDay(before)
      return last < written && last < firstDay(now.value) ? [entity.tempId] : []
    }),
  )
  if (!again.size) return extraction
  const fresh = new Map(
    extraction.entities.flatMap((entity) =>
      again.has(entity.tempId) && entity.existingId ? [[entity.existingId, entity.tempId]] : [],
    ),
  )
  const point = <T extends object>(ref: T): T => {
    const id = 'kind' in ref && ref.kind === 'existing' && 'id' in ref ? String(ref.id) : null
    const tempId = id ? fresh.get(id) : undefined
    return tempId ? ({ kind: 'temp', id: tempId } as unknown as T) : ref
  }
  return {
    ...extraction,
    entities: extraction.entities.map((entity) => {
      if (!again.has(entity.tempId)) return entity
      const { existingId: _known, identityEvidence: _why, identityReason: _reason, ...own } = entity
      return own
    }),
    relations: extraction.relations.map((relation) => ({
      ...relation,
      roles: Object.fromEntries(
        Object.entries(relation.roles).map(([role, term]) => [role, point(term)]),
      ),
    })),
    claims: extraction.claims.map((claim) => ({ ...claim, subject: point(claim.subject) })),
  }
}

function firstDay(date: string): string {
  return /^\d{4}(-\d{2}){0,2}$/.test(date) ? partialDateRange(date).start : date.slice(0, 10)
}

function lastDay(date: string): string {
  return /^\d{4}(-\d{2}){0,2}$/.test(date) ? partialDateRange(date).end : date.slice(0, 10)
}

/** Types that say only that something was thought of, not what it is. */
const THOUGHT_OF = new Set(['core.idea', 'core.concept'])

/**
 * What a thing is used as says what it has become: someone works at an employer, so a company first
 * noted as an idea is an organization by now. Only where the connection leaves no choice of type.
 */
export function typedByUse(
  extraction: ExtractionResult,
  profiles: ReadonlyMap<string, Pick<EntityProfile, 'label' | 'typeKeys'>>,
  catalog: Pick<CatalogSnapshot, 'rolesFor' | 'kernel'>,
): ExtractionResult {
  const entities = new Map(extraction.entities.map((entity) => [entity.tempId, entity]))
  for (const relation of extraction.relations) {
    if (relation.polarity !== 'positive') continue
    const roles = catalog.rolesFor(relation.type)
    for (const [role, term] of Object.entries(relation.roles)) {
      if ('value' in term || term.kind === 'me') continue
      const accepts = roles.get(role)?.accepts ?? []
      const [needed] = accepts
      if (accepts.length !== 1 || !needed) continue
      const read = [...entities.values()].find((entity) =>
        term.kind === 'temp' ? entity.tempId === term.id : entity.existingId === term.id,
      )
      const known = profiles.get(term.kind === 'existing' ? term.id : (read?.existingId ?? ''))
      const types = [...(read?.types ?? []), ...(known?.typeKeys ?? [])]
      if (!types.length || !types.every((type) => THOUGHT_OF.has(type))) continue
      if (types.some((type) => type === needed || isSubtypeOf(type, needed, catalog.kernel)))
        continue
      if (read) {
        // Something new is only the one thing; something known keeps what it was called before.
        const own = read.existingId ? read.types : []
        entities.set(read.tempId, { ...read, types: [...own, needed] })
      } else if (known) {
        const tempId = `known_${term.id}`
        entities.set(tempId, {
          tempId,
          label: known.label,
          types: [needed],
          existingId: term.id,
          confidence: relation.confidence,
        })
      }
    }
  }
  return { ...extraction, entities: [...entities.values()] }
}

/**
 * "Tomas's sister runs the bakery" may well be the Ada who runs it, but the note does not say so.
 * Kinship with someone the note never names was worked out, however plainly the note puts it.
 */
export function kinWithoutName(
  extraction: ExtractionResult,
  profiles: ReadonlyMap<string, EntityProfile>,
  text: string,
  ownerId: string,
): ExtractionResult {
  const words = wordsOf(text)
  const idOf = (ref: ExtractionRef): string | undefined => {
    if (ref.kind === 'me') return ownerId
    if (ref.kind === 'existing') return ref.id
    return extraction.entities.find((entity) => entity.tempId === ref.id)?.existingId
  }
  /** Known, not named in the note, and not known to be kin of these. */
  const workedOut = (id: string, kin: readonly string[]): boolean => {
    const profile = profiles.get(id)
    if (!profile || [...nameTokens(profile)].some((token) => words.has(token))) return false
    return !profile.connections.some(
      (connection) =>
        connection.type === 'core.family' &&
        connection.participants.some((item) => item.id && item.id !== id && kin.includes(item.id)),
    )
  }
  return {
    ...extraction,
    relations: extraction.relations.map((relation) => {
      if (relation.type !== 'core.family' || GUESSED.has(relation.basis)) return relation
      const ids = Object.values(relation.roles).flatMap((term) =>
        'value' in term ? [] : (idOf(term) ?? []),
      )
      return ids.some((id) => id !== ownerId && workedOut(id, ids))
        ? { ...relation, basis: 'inferred' as const }
        : relation
    }),
  }
}

/**
 * "It was Monday, not Tuesday" means the Monday next to the day on record, however long after it is
 * said. A reader easily takes the one before the message instead. With a date in the note, that
 * date counts.
 */
export function nearestToCorrected(
  extraction: ExtractionResult,
  profiles: ReadonlyMap<string, Pick<EntityProfile, 'happened'>>,
  text: string,
): ExtractionResult {
  if (/\d/.test(text)) return extraction
  return {
    ...extraction,
    claims: extraction.claims.map((claim) => {
      if (!claim.corrects || claim.value.kind !== 'date' || claim.value.precision !== 'day') {
        return claim
      }
      const subject = claim.subject
      const id =
        subject.kind === 'existing'
          ? subject.id
          : subject.kind === 'temp'
            ? extraction.entities.find((entity) => entity.tempId === subject.id)?.existingId
            : undefined
      const recorded = (id && profiles.get(id)?.happened?.slice(0, 10)) || ''
      if (recorded.length !== 10) return claim
      const days = (Date.parse(claim.value.value) - Date.parse(recorded)) / 86_400_000
      if (!Number.isInteger(days) || Math.abs(days) <= 3) return claim
      // The same weekday, at most three days from the recorded one.
      const off = ((((days + 3) % 7) + 7) % 7) - 3
      const value = new Date(Date.parse(recorded) + off * 86_400_000).toISOString().slice(0, 10)
      return { ...claim, value: { ...claim.value, value } }
    }),
  }
}

/**
 * A reader sometimes names a kind of connection the catalog does not have ("invested in"). That
 * the two are connected, and how, is still what the note says, so it is kept as a plain connection
 * with those words. One it proposes as a new type is left for the owner to decide.
 */
export function inKnownWords(
  extraction: ExtractionResult,
  catalog: Pick<CatalogSnapshot, 'byKey'>,
): ExtractionResult {
  const proposed = new Set(extraction.suggestedDefinitions.map((definition) => definition.key))
  return {
    ...extraction,
    relations: extraction.relations.map((relation) => {
      if (catalog.byKey.get(relation.type)?.kind === 'relation_type') return relation
      const [subject, object, ...more] = Object.values(relation.roles)
      if (proposed.has(relation.type) || !subject || !object || more.length) return relation
      if ('value' in subject || 'value' in object) return relation
      const described = relation.properties.filter(
        ({ property }) => property === 'core.description',
      )
      const words = relation.type.replace(/^[^.]+\./, '').replaceAll('_', ' ')
      return {
        ...relation,
        type: 'core.related_to',
        roles: { subject, object },
        properties: described.length
          ? described
          : [{ property: 'core.description', value: { kind: 'text', value: words } }],
      }
    }),
  }
}
