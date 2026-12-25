import {
  isOpenItemChange,
  type OpenItem,
  type OpenItemChange,
  objectLabels,
  openItemProblem,
  openItems,
  type ServiceContext,
} from '@datum/application'
import type {
  ExtractedUpdate,
  ExtractionRef,
  ExtractionResult,
  ExtractionReview,
  ExtractionValue,
  ProposalPreview,
  ProposedEntitySummary,
  SuggestedDefinition,
} from '@datum/contracts'
import { isAdvisoryDiagnostic, partialDateRange, todayIsoDate } from '@datum/contracts'
import { loadCatalog } from '@datum/database'
import {
  compareDecimalStrings,
  foldLabel,
  isSubtypeOf,
  labelGroundedIn,
  locateQuote,
  namesMentioned,
  wordsOf,
} from '@datum/kernel'
import { sql } from 'kysely'
import { assessLinks, partakers } from './resolve/decide'
import { loadProfiles } from './resolve/profiles'
import { isRecordableStatement } from './split'

export function diagnostic(
  diagnostics: ExtractionReview['diagnostics'],
  code: string,
  message: string,
  item?: string,
): void {
  diagnostics.push({ code, message, ...(item ? { item } : {}) })
}

/** The names and numbers in a text: what a paraphrase cannot add by itself. */
export function specificsOf(text: string): string[] {
  return [...text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’.,-]*/gu)].flatMap((match) => {
    const word = match[0].replace(/[.,'’-]+$|['’]s$/gu, '')
    if (/\p{N}/u.test(word)) return [word]
    const before = text.slice(0, match.index).trimEnd()
    const opensSentence = !before || /[.!?:;“"(]$/u.test(before)
    return /^\p{Lu}/u.test(word) && word.length > 1 && !opensSentence ? [word] : []
  })
}

/** Current, unretracted connections by id: their type, who takes part, and when they started. */
export async function currentConnections(
  context: ServiceContext,
  ids: readonly string[],
): Promise<Map<string, { type: string; who: string | null; from: string | null }>> {
  if (!ids.length) return new Map()
  const rows = await sql<{
    id: string
    type: string
    who: string | null
    valid_from: { value?: string } | null
  }>`
    SELECT r.id, d.key AS type, ar.valid_from,
           (SELECT string_agg(ol.label, ' and ' ORDER BY rp.role_key, rp.ordinal)
              FROM relation_participants rp
              JOIN v_object_label ol ON ol.id = rp.object_id
             WHERE rp.relation_revision_id = rr.id) AS who
      FROM relations r
      JOIN definitions d ON d.id = r.definition_id
      JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
      JOIN propositions p ON p.relation_revision_id = rr.id AND p.kind = 'relation'
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
     WHERE r.id IN (${sql.join(
       ids.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
       AND ar.status <> 'retracted'
  `.execute(context.db)
  return new Map(
    rows.rows.map((row) => [
      row.id,
      { type: row.type, who: row.who, from: row.valid_from?.value ?? null },
    ]),
  )
}

/**
 * What a change says of an open item, or null when it is about an ordinary connection. A promise
 * or a debt has no dates of its own to correct but the day it is due, and a debt that has ended is
 * a debt paid.
 */
export function openItemChange(
  update: ExtractedUpdate,
  item: OpenItem | undefined,
): OpenItemChange | null {
  if (isOpenItemChange(update.change)) return update.change
  if (!item || update.change === 'started') return null
  if (update.change === 'corrected') return 'moved'
  return item.kind === 'obligation' ? 'paid' : null
}

/** Every established object the model referenced directly, wherever it appears. */
export function existingReferenceIds(extraction: ExtractionResult): Set<string> {
  const ids = new Set<string>()
  const add = (ref: ExtractionRef | undefined) => {
    if (ref?.kind === 'existing') ids.add(ref.id)
  }
  const addValue = (value: ExtractionValue) => {
    if (value.kind === 'reference') ids.add(value.id)
  }
  for (const relation of extraction.relations) {
    for (const term of Object.values(relation.roles)) {
      if ('value' in term) addValue(term.value)
      else add(term)
    }
    for (const property of relation.properties) addValue(property.value)
    add(relation.assertedBy)
    add(relation.context)
  }
  for (const claim of extraction.claims) {
    add(claim.subject)
    add(claim.assertedBy)
    add(claim.context)
    addValue(claim.value)
  }
  for (const update of extraction.updates) add(update.assertedBy)
  return ids
}

function refKey(ref: ExtractionResult['relations'][number]['roles'][string]): string {
  if ('value' in ref) return `value:${JSON.stringify(ref.value)}`
  if (ref.kind === 'me') return 'me'
  return `${ref.kind}:${ref.id}`
}

function relationSignature(relation: ExtractionResult['relations'][number]): string {
  const pairs = Object.entries(relation.roles)
    .map(([role, target]) => [role, refKey(target)] as const)
    .sort((a, b) => a[0].localeCompare(b[0]))
  const symmetric =
    relation.type === 'core.friendship' ||
    relation.type === 'core.classmate' ||
    relation.type === 'core.colleague' ||
    relation.type === 'core.partnership' ||
    relation.type === 'core.related_to'
  const normalized = symmetric
    ? pairs.map(([, value]) => value).sort((a, b) => a.localeCompare(b))
    : pairs
  return JSON.stringify([
    relation.type,
    normalized,
    relation.validity ? JSON.stringify(relation.validity) : 'unknown',
  ])
}

function relationRefs(relation: ExtractionResult['relations'][number]): string[] {
  return Object.values(relation.roles).map(refKey)
}

function typeKeysOf(
  ref: ExtractionResult['relations'][number]['roles'][string],
  entityTypes: Map<string, string[]>,
  existingTypes: Map<string, { kind: string; typeKeys: string[] }>,
): string[] {
  if ('value' in ref) return []
  if (ref.kind === 'me') return ['core.person']
  if (ref.kind === 'temp') return entityTypes.get(ref.id) ?? []
  return existingTypes.get(ref.id)?.typeKeys ?? []
}

function specificRelationSuggestion(left: string[], right: string[]): string | null {
  const has = (types: string[], key: string) => types.some((type) => type === key)
  const person = (types: string[]) => has(types, 'core.person')
  const organization = (types: string[]) =>
    has(types, 'core.organization') || has(types, 'core.group')
  const project = (types: string[]) => has(types, 'core.project') || has(types, 'core.idea')
  if (person(left) && person(right)) {
    return 'family, friendship, classmate, colleague, manager_of, partnership, or knows'
  }
  if ((person(left) && organization(right)) || (person(right) && organization(left))) {
    return 'employment, founder_of, ownership, membership, or contribution'
  }
  if ((project(left) && organization(right)) || (project(right) && organization(left))) {
    return 'part_of, produced, depends_on, or involvement'
  }
  if (organization(left) && organization(right)) return 'part_of, ownership, or partnership'
  if (
    (organization(left) || project(left)) &&
    (right.includes('core.concept') || right.includes('core.skill'))
  ) {
    return 'operates_in, about, or interest'
  }
  return null
}

const RELATION_CUE =
  /\b(is|was|are|were|works?|worked|studied|studies|owns?|owned|founded|started|met|married|manager|classmates?|friends?|colleagues?|father|mother|sister|brother|partners?|members?|cto|ceo|employees?|employers?|attended|graduated|helped|built|created|leads?|runs?)\b/i

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function coverageDiagnostics(
  extraction: ExtractionResult,
  sourceText: string,
  entityTypes: Map<string, string[]>,
  existingTypes: Map<string, { kind: string; typeKeys: string[] }>,
  existingLabels: Map<string, string[]>,
  existingConnected: Set<string>,
  existingPairs: Set<string>,
): {
  diagnostics: ExtractionReview['diagnostics']
  missing: number
  generic: number
  duplicates: number
} {
  const diagnostics: ExtractionReview['diagnostics'] = []
  const connectedRefs = new Set<string>()
  const connectedPairs = new Set<string>()
  for (const relation of extraction.relations) {
    const refs = relationRefs(relation).filter((ref) => ref !== 'me')
    for (const ref of refs) connectedRefs.add(ref)
    if (refs.length === 2) {
      connectedPairs.add([...refs].sort((a, b) => a.localeCompare(b)).join('|'))
    }
  }
  const refLabel = (ref: string): string => {
    if (ref.startsWith('temp:')) {
      const id = ref.slice('temp:'.length)
      return extraction.entities.find((entity) => entity.tempId === id)?.label ?? id
    }
    if (ref.startsWith('existing:')) {
      const id = ref.slice('existing:'.length)
      return existingLabels.get(id)?.[0] ?? id.slice(0, 8)
    }
    return 'owner'
  }
  const relationItems = new Set<string>()
  for (const relation of extraction.relations) {
    const items = relationRefs(relation)
    if (items.length === 2)
      relationItems.add([...items].sort((a, b) => a.localeCompare(b)).join('|'))
  }

  let missing = 0
  for (const entity of extraction.entities) {
    if (entity.existingId && existingConnected.has(entity.existingId)) continue
    const types = entity.types
    if (
      !types.some(
        (type) => type === 'core.person' || type === 'core.organization' || type === 'core.project',
      )
    ) {
      continue
    }
    const key = entity.existingId ? `existing:${entity.existingId}` : `temp:${entity.tempId}`
    if (connectedRefs.has(key)) continue
    missing += 1
    diagnostics.push({
      code: 'MISSING_CONNECTION',
      message: `${entity.label} has no connection in this capture. Check whether the source states one.`,
      item: `entity:${entity.tempId}`,
    })
  }

  const mentions = extraction.entities
    .map((entity) => ({
      key: entity.existingId ? `existing:${entity.existingId}` : `temp:${entity.tempId}`,
      labels: [
        entity.label,
        ...(entity.aliases ?? []),
        ...(entity.existingId ? (existingLabels.get(entity.existingId) ?? []) : []),
      ],
      types: entity.types,
    }))
    .filter((mention) =>
      mention.types.some(
        (type) => type === 'core.person' || type === 'core.organization' || type === 'core.project',
      ),
    )
  const seenPairs = new Set<string>()
  const sentences = sourceText.split(/(?<=[.!?])\s+|\n+/).filter((sentence) => sentence.length > 20)
  let unlinked = 0
  for (const sentence of sentences) {
    if (!RELATION_CUE.test(sentence)) continue
    const present = mentions.filter((mention) =>
      mention.labels.some((label) => {
        if (label.length < 3) return false
        return new RegExp(`(^|\\W)${escapeRegex(label)}(\\W|$)`, 'i').test(sentence)
      }),
    )
    for (let left = 0; left < present.length; left += 1) {
      for (let right = left + 1; right < present.length; right += 1) {
        const first = present[left]
        const second = present[right]
        if (!first || !second) continue
        const pair = [first.key, second.key].sort((a, b) => a.localeCompare(b)).join('|')
        if (seenPairs.has(pair) || connectedPairs.has(pair) || existingPairs.has(pair)) continue
        seenPairs.add(pair)
        unlinked += 1
        diagnostics.push({
          code: 'UNLINKED_MENTION',
          message: `${first.key === 'me' ? 'You' : refLabel(first.key)} and ${refLabel(second.key)} appear in a connection sentence but have no relation. “${sentence.trim().slice(0, 220)}”`,
          item: `entity:${first.key.startsWith('temp:') ? first.key.slice(5) : first.key.slice(9)}`,
        })
        if (unlinked >= 6) break
      }
      if (unlinked >= 6) break
    }
    if (unlinked >= 6) break
  }

  let generic = 0
  let duplicates = 0
  const signatures = new Map<string, number>()
  for (const [index, relation] of extraction.relations.entries()) {
    const signature = relationSignature(relation)
    const previous = signatures.get(signature)
    if (previous !== undefined) {
      duplicates += 1
      diagnostics.push({
        code: 'DUPLICATE_RELATION',
        message: `This ${relation.type} relation repeats relation ${previous + 1} with the same participants and validity.`,
        item: `relation:${index}`,
      })
    } else {
      signatures.set(signature, index)
    }
    if (relation.type !== 'core.related_to') continue
    generic += 1
    const refs = Object.values(relation.roles)
    const left = refs[0]
    const right = refs[1]
    if (!left || !right) continue
    const suggestion = specificRelationSuggestion(
      typeKeysOf(left, entityTypes, existingTypes),
      typeKeysOf(right, entityTypes, existingTypes),
    )
    diagnostics.push({
      code: 'GENERIC_RELATION',
      message: suggestion
        ? `Related to is vague here. If the source states it, use ${suggestion}.`
        : 'Related to is vague here. Use a specific relation if the source states one.',
      item: `relation:${index}`,
    })
  }
  return { diagnostics, missing, generic, duplicates }
}

/**
 * What an ordinary capture may legitimately refer to without naming it: the earlier captures in
 * its thread and the objects the owner had open while writing.
 */
/**
 * Everything a description may take a name or a number from: the note and what was said before it,
 * what it is linked to, the names in the reading, and the dates in it, which are checked as dates.
 */
function groundsOf(
  extraction: ExtractionResult,
  known: { sourceText: string; threadText?: string | undefined; labels: readonly string[] },
): string {
  const dates = JSON.stringify([extraction.claims, extraction.relations, extraction.updates]).match(
    /\d{4}-\d{2}-\d{2}|(?<=")\d{4}(?:-\d{2})?(?=")/g,
  )
  return foldLabel(
    [
      known.sourceText,
      known.threadText ?? '',
      ...known.labels,
      ...extraction.entities.flatMap((entity) =>
        entity.labelKind === 'description' ? [] : [entity.label],
      ),
      ...(dates ?? []).map(dateInWords),
    ].join('\n'),
  )
}

function dateInWords(date: string): string {
  const [year = '', month, day] = date.split('-')
  if (!month) return year
  const name = new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'UTC' }).format(
    new Date(`${year}-${month}-01T00:00:00Z`),
  )
  return `${date} ${day ? Number(day) : ''} ${name} ${name.slice(0, 3)} ${year}`
}

const ungrounded = (text: string, grounds: string): string[] =>
  specificsOf(text).filter((word) => !grounds.includes(foldLabel(word)))

const GLOSSES = new Set(['core.description', 'core.note'])

/**
 * A description a reading adds to a connection is a gloss on it. When it brings in a name or a
 * number of its own, it goes and the connection stays: a debt is not in doubt because the reader
 * worked out which week it is due.
 */
export function withoutLooseGlosses(
  extraction: ExtractionResult,
  known: { sourceText: string; threadText?: string | undefined; labels: readonly string[] },
): ExtractionResult {
  const grounds = groundsOf(
    { ...extraction, relations: withoutGlosses(extraction.relations) },
    known,
  )
  return {
    ...extraction,
    relations: extraction.relations.map((relation) => ({
      ...relation,
      properties: relation.properties.filter(
        ({ property, value }) =>
          !GLOSSES.has(property) ||
          value.kind !== 'text' ||
          !ungrounded(value.value, grounds).length,
      ),
    })),
  }
}

/** The connections alone, so that a gloss is no ground for itself. */
const withoutGlosses = (relations: ExtractionResult['relations']) =>
  relations.map((relation) => ({
    ...relation,
    properties: relation.properties.filter(({ property }) => !GLOSSES.has(property)),
  }))

export interface ReferenceGrounding {
  threadText: string
  /** What Datum had said right before: it tells who "she" is, and nothing else. */
  answering?: string
  /** What was asked right before, when the note was said in conversation. */
  asked?: string
  contextObjectIds: readonly string[]
}

export async function reviewExtraction(
  context: ServiceContext,
  sourceText: string,
  extraction: ExtractionResult,
  grounding?: ReferenceGrounding,
): Promise<{ review: ExtractionReview; preview: ProposalPreview }> {
  const catalog = await loadCatalog(context.db)
  const diagnostics: ExtractionReview['diagnostics'] = []
  const reasons: string[] = []
  const tempIds = new Set<string>()
  const existingIds = new Set<string>()
  const entityTypes = new Map<string, string[]>()
  for (const entity of extraction.entities) {
    if (entity.existingId) existingIds.add(entity.existingId)
    entityTypes.set(entity.tempId, entity.types)
  }
  for (const id of existingReferenceIds(extraction)) existingIds.add(id)
  const existingTypes = new Map<string, { kind: string; typeKeys: string[] }>()
  const existingLabels = new Map<string, string[]>()
  if (existingIds.size) {
    const rows = await sql<{
      id: string
      kind: string
      type_keys: string[] | null
      labels: string[] | null
    }>`
      SELECT o.id, o.kind, COALESCE((
        SELECT array_agg(d.key ORDER BY d.key)
          FROM propositions p
          JOIN assertions a ON a.current_proposition_id = p.id
          JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
          JOIN definitions d ON d.id = p.definition_id
         WHERE p.kind = 'classification' AND p.subject_id = o.id
           AND ar.status = 'accepted' AND ar.polarity = 'positive'
      ), ARRAY[]::text[]) AS type_keys,
      ARRAY(
        SELECT DISTINCT a.label FROM identity_aliases a
         WHERE a.entity_id = o.id ORDER BY a.label
      ) AS labels
        FROM objects o
       WHERE o.id IN (${sql.join(
         [...existingIds].map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
    `.execute(context.db)
    for (const row of rows.rows) {
      existingTypes.set(row.id, { kind: row.kind, typeKeys: row.type_keys ?? [] })
      existingLabels.set(row.id, row.labels ?? [])
    }
  }
  // A link to an established identity has to be recognisable from what the owner wrote (see
  // `assessLinks`); the model's choice alone is a guess and stays out of automatic integration.
  const links = await assessLinks(context.db, {
    ownerId: context.ownerEntityId,
    sourceText,
    extraction,
    ...(grounding
      ? {
          threadText: grounding.threadText,
          contextObjectIds: grounding.contextObjectIds,
          ...(grounding.asked ? { asked: grounding.asked } : {}),
          ...(grounding.answering ? { answering: grounding.answering } : {}),
        }
      : {}),
  })
  // A direct reference must name the identity in the note or its thread, or stand for an entity
  // whose link the note confirms, or be an object the owner had open.
  const groundingWords = grounding
    ? wordsOf([sourceText, grounding.threadText, grounding.answering ?? ''].join('\n'))
    : null
  // An event is known by a description, and is spoken of by who was in it: "she fell on Monday".
  const events = await loadProfiles(
    context.db,
    [...existingIds].filter((id) => existingTypes.get(id)?.typeKeys.includes('core.event')),
  )
  const contextObjects = new Set(grounding?.contextObjectIds ?? [])
  const flaggedReferences = new Set<string>()
  const checkReferenceGrounded = (id: string, item: string) => {
    if (!groundingWords || id === context.ownerEntityId || contextObjects.has(id)) return
    if (existingTypes.get(id)?.kind !== 'entity' || links.confirmed.has(id)) return
    const names = existingLabels.get(id) ?? []
    const key = `${item}|${id}`
    const event = events.get(id)
    if (
      flaggedReferences.has(key) ||
      namesMentioned(groundingWords, names) ||
      (event && partakers(event).some((token) => groundingWords.has(token)))
    ) {
      return
    }
    flaggedReferences.add(key)
    diagnostic(
      diagnostics,
      'IDENTITY_LINK_UNCONFIRMED',
      `${names[0] ?? 'An established identity'} is referenced, but none of its names appear in the note or its thread; confirm the link.`,
      item,
    )
  }
  const existingConnected = new Set<string>()
  const existingPairs = new Set<string>()
  if (existingIds.size) {
    const rows = await sql<{ relation_id: string; object_id: string }>`
      WITH current_relations AS (
        SELECT r.id, rr.id AS revision_id
          FROM relations r
          JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
          JOIN propositions p ON p.relation_revision_id = rr.id AND p.kind = 'relation'
          JOIN assertions a ON a.current_proposition_id = p.id
          JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
         WHERE ar.status <> 'retracted' AND ar.polarity = 'positive'
      )
      SELECT cr.id AS relation_id, rp.object_id
        FROM current_relations cr
        JOIN relation_participants rp ON rp.relation_revision_id = cr.revision_id
       WHERE rp.object_id IN (${sql.join(
         [...existingIds].map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
    `.execute(context.db)
    const byRelation = new Map<string, string[]>()
    for (const row of rows.rows) {
      existingConnected.add(row.object_id)
      const list = byRelation.get(row.relation_id) ?? []
      list.push(row.object_id)
      byRelation.set(row.relation_id, list)
    }
    for (const participants of byRelation.values()) {
      if (participants.length === 2) {
        existingPairs.add(
          participants
            .map((id) => `existing:${id}`)
            .sort((a, b) => a.localeCompare(b))
            .join('|'),
        )
      }
    }
  }
  const foldedSource = foldLabel(sourceText)
  const ownerLabel =
    (await objectLabels(context.db, [context.ownerEntityId])).get(context.ownerEntityId) ?? ''
  const grounds = groundsOf(extraction, {
    sourceText,
    threadText: grounding?.threadText,
    labels: [ownerLabel, ...[...existingLabels.values()].flat()],
  })
  for (const entity of extraction.entities) {
    const entityItem = `entity:${entity.tempId}`
    if (tempIds.has(entity.tempId)) {
      diagnostic(
        diagnostics,
        'DUPLICATE_TEMP_ID',
        `Duplicate temporary entity ${entity.tempId}`,
        entityItem,
      )
    }
    tempIds.add(entity.tempId)
    if (entity.existingId) {
      const object = existingTypes.get(entity.existingId)
      if (object?.kind !== 'entity') {
        diagnostic(
          diagnostics,
          'UNKNOWN_EXISTING_ENTITY',
          `Existing entity ${entity.existingId} does not exist`,
          entityItem,
        )
      } else {
        const known = existingLabels.get(entity.existingId)?.[0] ?? 'an established identity'
        const decision = links.byTempId.get(entity.tempId)
        if (decision?.kind === 'unconfirmed') {
          diagnostic(
            diagnostics,
            'IDENTITY_LINK_UNCONFIRMED',
            `"${entity.label}" was linked to ${known}, but nothing in the note points to it; confirm they are the same.`,
            entityItem,
          )
        } else if (decision?.kind === 'renamed') {
          diagnostic(
            diagnostics,
            'IDENTITY_LINK_UNCONFIRMED',
            `"${entity.label}" was linked to ${known}, who is not known as ${decision.names.map((name) => `“${name}”`).join(' or ')}; confirm they are the same.`,
            entityItem,
          )
        } else if (decision?.kind === 'introduced') {
          diagnostic(
            diagnostics,
            'IDENTITY_LINK_UNCONFIRMED',
            `"${entity.label}" was linked to ${known}, but nothing known about them says they are your ${decision.as}; confirm they are the same.`,
            entityItem,
          )
        } else if (decision?.kind === 'ambiguous') {
          diagnostic(
            diagnostics,
            'IDENTITY_LINK_AMBIGUOUS',
            `"${entity.label}" was linked to ${known}, but the note fits ${decision.rivals.join(' or ')} just as well; choose who is meant.`,
            entityItem,
          )
        }
      }
    }
    for (const typeKey of entity.types) {
      const definition = catalog.byKey.get(typeKey)
      if (definition?.kind !== 'entity_type') {
        diagnostic(diagnostics, 'UNKNOWN_ENTITY_TYPE', `Unknown entity type ${typeKey}`, entityItem)
      }
    }
    // A linked entity carries its established name; only a new identity must be named in the note.
    // A name has to be in the note. A description only says in other words what is in it.
    const grounded =
      entity.labelKind === 'description'
        ? !ungrounded(entity.label, grounds).length
        : labelGroundedIn(foldedSource, entity.label)
    if (!entity.existingId && entity.label.length >= 3 && !grounded) {
      diagnostic(
        diagnostics,
        'ENTITY_LABEL_NOT_IN_SOURCE',
        `The entity label "${entity.label}" does not appear in the capture; confirm it is a normalized name and not an invention.`,
        entityItem,
      )
    }
    if ((entity.confidence ?? 1) < context.confidenceThreshold) {
      reasons.push(`Low confidence for entity ${entity.label}`)
    }
  }
  const checkRef = (
    ref: { kind: string; id?: string } | undefined,
    label: string,
    item: string,
  ) => {
    if (!ref) return
    if (ref.kind === 'me') return
    if (ref.kind === 'existing') {
      if (!ref.id) {
        diagnostic(diagnostics, 'UNKNOWN_REFERENCE', `Missing existing id for ${label}`, item)
      } else if (!existingTypes.has(ref.id)) {
        diagnostic(
          diagnostics,
          'UNKNOWN_REFERENCE',
          `Existing object ${ref.id} for ${label} does not exist`,
          item,
        )
      } else {
        checkReferenceGrounded(ref.id, item)
      }
      return
    }
    if (ref.kind === 'temp' && ref.id && !tempIds.has(ref.id)) {
      diagnostic(
        diagnostics,
        'UNRESOLVED_REFERENCE',
        `Unknown temporary entity ${ref.id} in ${label}`,
        item,
      )
    }
  }
  const checkValue = (value: ExtractionValue, label: string, item: string) => {
    if (value.kind === 'tempReference') {
      if (!tempIds.has(value.id)) {
        diagnostic(
          diagnostics,
          'UNRESOLVED_REFERENCE',
          `Unknown tempReference ${value.id} in ${label}`,
          item,
        )
      }
      return
    }
    if (value.kind === 'reference') {
      if (!existingTypes.has(value.id)) {
        diagnostic(
          diagnostics,
          'UNKNOWN_REFERENCE',
          `Referenced object ${value.id} in ${label} does not exist`,
          item,
        )
      } else {
        checkReferenceGrounded(value.id, item)
      }
    }
  }
  // A note may say what something known has become, such as an idea that is now a company.
  const learnedTypes = new Map(
    extraction.entities.flatMap((entity) =>
      entity.existingId ? [[entity.existingId, entity.types] as const] : [],
    ),
  )
  const contentTypeKeys = (ref: { kind: string; id?: string }): string[] => {
    if (ref.kind === 'me') return ['core.person']
    if (ref.kind === 'existing' && ref.id) {
      return [...(existingTypes.get(ref.id)?.typeKeys ?? []), ...(learnedTypes.get(ref.id) ?? [])]
    }
    if (ref.kind === 'temp' && ref.id) {
      // Someone known is what they are known to be, whether or not the reading repeats it.
      const known = extraction.entities.find((entity) => entity.tempId === ref.id)?.existingId
      return [
        ...(entityTypes.get(ref.id) ?? []),
        ...((known && existingTypes.get(known)?.typeKeys) || []),
      ]
    }
    return []
  }
  const checkWording = (item: string, text: string) => {
    const added = ungrounded(text, grounds)
    if (!added.length) return
    diagnostic(
      diagnostics,
      'EVIDENCE_WEAK',
      `The note does not say ${added.map((word) => `“${word}”`).join(', ')}; confirm that it is right.`,
      item,
    )
  }
  for (const [relationIndex, relation] of extraction.relations.entries()) {
    const relationItem = `relation:${relationIndex}`
    const definition = catalog.byKey.get(relation.type)
    if (definition?.kind !== 'relation_type') {
      diagnostic(
        diagnostics,
        'UNKNOWN_RELATION_TYPE',
        `Unknown relation type ${relation.type}`,
        relationItem,
      )
      continue
    }
    const roles = catalog.rolesFor(relation.type)
    for (const [roleKey, term] of Object.entries(relation.roles)) {
      const role = roles.get(roleKey)
      if (!role) {
        diagnostic(
          diagnostics,
          'UNKNOWN_ROLE',
          `${relation.type} has no role ${roleKey}`,
          relationItem,
        )
        continue
      }
      if ('value' in term) {
        const value = term.value
        if (value.kind === 'tempReference' && !tempIds.has(value.id)) {
          diagnostic(
            diagnostics,
            'UNRESOLVED_REFERENCE',
            `Unknown tempReference ${value.id}`,
            relationItem,
          )
        }
        if (role.acceptsValueKinds?.length) {
          const kind = value.kind === 'tempReference' ? 'reference' : value.kind
          if (!role.acceptsValueKinds.includes(kind as never)) {
            diagnostic(
              diagnostics,
              'INVALID_ROLE_VALUE',
              `${relation.type}.${roleKey} accepts ${role.acceptsValueKinds.join(', ')}, not ${kind}`,
              relationItem,
            )
          }
        } else {
          checkValue(value, `${relation.type}.${roleKey}`, relationItem)
          if (value.kind !== 'tempReference') {
            diagnostic(
              diagnostics,
              'INVALID_ROLE_PARTICIPANT',
              `${relation.type}.${roleKey} accepts object participants, not a literal value`,
              relationItem,
            )
          }
        }
      } else {
        checkRef(term, `${relation.type}.${roleKey}`, relationItem)
        if (role.acceptsValueKinds?.length) {
          diagnostic(
            diagnostics,
            'INVALID_ROLE_PARTICIPANT',
            `${relation.type}.${roleKey} requires a literal value`,
            relationItem,
          )
        }
        if (role.accepts?.length && term.kind !== 'me') {
          const accepted = role.accepts.some((key) =>
            contentTypeKeys(term).some(
              (type) => type === key || isSubtypeOf(type, key, catalog.kernel),
            ),
          )
          if (!accepted) {
            diagnostic(
              diagnostics,
              'ROLE_TYPE_MISMATCH',
              `${relation.type}.${roleKey} expects ${role.accepts.join(', ')}, but the participant is ${contentTypeKeys(term).join(', ') || 'unclassified'}`,
              relationItem,
            )
          }
        }
        if (role.acceptsKinds?.length) {
          // A temporary entity, or the owner, becomes an entity object. An existing
          // reference keeps whatever kind the stored object has.
          const objectKind =
            term.kind === 'existing' && term.id
              ? existingTypes.get(term.id)?.kind
              : term.kind === 'temp' || term.kind === 'me'
                ? 'entity'
                : undefined
          if (objectKind && !role.acceptsKinds.includes(objectKind as never)) {
            diagnostic(
              diagnostics,
              'ROLE_TYPE_MISMATCH',
              `${relation.type}.${roleKey} expects a ${role.acceptsKinds.join('/')} object`,
              relationItem,
            )
          }
        }
      }
    }
    for (const [roleKey, role] of roles) {
      if (
        !(roleKey in relation.roles) &&
        (role.cardinality === 'one' || role.cardinality === 'many')
      ) {
        diagnostic(
          diagnostics,
          'MISSING_ROLE',
          `${relation.type} is missing its ${role.label} role`,
          relationItem,
        )
      }
    }
    for (const property of relation.properties) {
      const propertyDefinition = catalog.byKey.get(property.property)
      if (propertyDefinition?.kind !== 'property') {
        diagnostic(
          diagnostics,
          'UNKNOWN_PROPERTY',
          `Unknown property ${property.property}`,
          relationItem,
        )
      } else {
        const body = catalog.propertyDefinitionBody(property.property)
        const kind = property.value.kind === 'tempReference' ? 'reference' : property.value.kind
        if (!body.valueKinds.includes(kind as never)) {
          diagnostic(
            diagnostics,
            'INVALID_VALUE_KIND',
            `${property.property} accepts ${body.valueKinds.join(', ')}, not ${kind}`,
            relationItem,
          )
        }
        if (body.allowedValues?.length) {
          const candidate =
            property.value.kind === 'text'
              ? property.value.value
              : property.value.kind === 'integer' || property.value.kind === 'decimal'
                ? property.value.value
                : null
          if (candidate !== null && !body.allowedValues.includes(candidate)) {
            diagnostic(
              diagnostics,
              'INVALID_VALUE',
              `${property.property} only accepts: ${body.allowedValues.join(', ')}`,
              relationItem,
            )
          }
        }
      }
      checkValue(property.value, property.property, relationItem)
    }
    checkRef(relation.assertedBy, 'assertedBy', relationItem)
    checkRef(relation.context, 'context', relationItem)
    if (relation.evidence.length === 0) {
      reasons.push(`No evidence quote for ${relation.type} relation`)
    } else {
      for (const evidence of relation.evidence) {
        if (!locateQuote(sourceText, evidence.quote)) {
          diagnostic(
            diagnostics,
            'EVIDENCE_NOT_FOUND',
            `Evidence quote not found: ${evidence.quote.slice(0, 120)}`,
            relationItem,
          )
        }
      }
      for (const property of relation.properties) {
        if (property.value.kind === 'text') checkWording(relationItem, property.value.value)
      }
    }
    if (!isRecordableStatement(relation)) {
      reasons.push(`The ${relation.type} relation is reported, inferred, non-actual or negative`)
    }
    if ((relation.confidence ?? 1) < context.confidenceThreshold) {
      reasons.push(`Low confidence for ${relation.type} relation`)
    }
  }
  for (const [claimIndex, claim] of extraction.claims.entries()) {
    const claimItem = `claim:${claimIndex}`
    checkRef(claim.subject, claim.property, claimItem)
    checkRef(claim.assertedBy, 'assertedBy', claimItem)
    checkRef(claim.context, 'context', claimItem)
    checkValue(claim.value, claim.property, claimItem)
    const definition = catalog.byKey.get(claim.property)
    if (definition?.kind !== 'property') {
      diagnostic(diagnostics, 'UNKNOWN_PROPERTY', `Unknown property ${claim.property}`, claimItem)
    } else {
      const body = catalog.propertyDefinitionBody(claim.property)
      const kind = claim.value.kind === 'tempReference' ? 'reference' : claim.value.kind
      if (!body.valueKinds.includes(kind as never)) {
        diagnostic(
          diagnostics,
          'INVALID_VALUE_KIND',
          `${claim.property} accepts ${body.valueKinds.join(', ')}, not ${kind}`,
          claimItem,
        )
      }
      if (body.allowedValues?.length) {
        const candidate =
          claim.value.kind === 'text'
            ? claim.value.value
            : claim.value.kind === 'integer' || claim.value.kind === 'decimal'
              ? claim.value.value
              : null
        if (candidate !== null && !body.allowedValues.includes(candidate)) {
          diagnostic(
            diagnostics,
            'INVALID_VALUE',
            `${claim.property} only accepts: ${body.allowedValues.join(', ')}`,
            claimItem,
          )
        }
      }
    }
    if (claim.evidence.length === 0) {
      reasons.push(`No evidence quote for ${claim.property}`)
    } else {
      for (const evidence of claim.evidence) {
        if (!locateQuote(sourceText, evidence.quote)) {
          diagnostic(
            diagnostics,
            'EVIDENCE_NOT_FOUND',
            `Evidence quote not found: ${evidence.quote.slice(0, 120)}`,
            claimItem,
          )
        }
      }
      if (claim.value.kind === 'text') checkWording(claimItem, claim.value.value)
    }
    if (!isRecordableStatement(claim)) {
      reasons.push(`The ${claim.property} claim is reported, inferred, non-actual or negative`)
    }
    if ((claim.confidence ?? 1) < context.confidenceThreshold) {
      reasons.push(`Low confidence for ${claim.property}`)
    }
  }
  const [current, items] = extraction.updates.length
    ? await Promise.all([
        currentConnections(
          context,
          extraction.updates.map((update) => update.relation),
        ),
        openItems(context),
      ])
    : [new Map() as Awaited<ReturnType<typeof currentConnections>>, new Map<string, OpenItem>()]
  const today = todayIsoDate(context.timezone)
  for (const [index, update] of extraction.updates.entries()) {
    const item = `update:${index}`
    if (update.evidence.length === 0) reasons.push('No evidence quote for a change')
    for (const evidence of update.evidence) {
      if (!locateQuote(sourceText, evidence.quote)) {
        diagnostic(
          diagnostics,
          'EVIDENCE_NOT_FOUND',
          `Evidence quote not found: ${evidence.quote.slice(0, 120)}`,
          item,
        )
      }
    }
    checkRef(update.assertedBy, 'assertedBy', item)
    const own = update.basis === 'observed' || update.basis === 'stated'
    const open = items.get(update.relation)
    const change = openItemChange(update, open)
    if (change) {
      if (!open) {
        diagnostic(
          diagnostics,
          'UNKNOWN_OPEN_ITEM',
          `Item ${update.relation} does not exist or is no longer open`,
          item,
        )
        continue
      }
      const problem =
        openItemProblem(open, change, { due: update.to?.value, amount: update.amount }) ??
        (change !== 'moved' && update.to && partialDateRange(update.to.value).start > today
          ? `“${open.label}” cannot be ${change} on ${update.to.value}, which is still to come`
          : null)
      if (problem) diagnostic(diagnostics, 'INVALID_UPDATE', problem, item)
      else if (update.amount && !open.balance) {
        diagnostic(
          diagnostics,
          'UNUSUAL_AMOUNT',
          `How much is left of “${open.label}” is not known; confirm that this settles it`,
          item,
        )
      } else if (
        update.amount &&
        open.balance &&
        compareDecimalStrings(update.amount.amount, open.balance.amount) > 0
      ) {
        diagnostic(
          diagnostics,
          'UNUSUAL_AMOUNT',
          `${update.amount.amount} ${update.amount.currency} is more than what is left of “${open.label}”`,
          item,
        )
      }
      if (!own) reasons.push(`“${open.label}” is ${change} only by someone else's word`)
      if ((update.confidence ?? 1) < context.confidenceThreshold) {
        reasons.push(`Low confidence that “${open.label}” is ${change}`)
      }
      continue
    }
    if (open && update.change === 'started') {
      diagnostic(
        diagnostics,
        'INVALID_UPDATE',
        `“${open.label}” is still to be done, which is not something that starts`,
        item,
      )
      continue
    }
    const found = current.get(update.relation)
    if (!found) {
      diagnostic(
        diagnostics,
        'UNKNOWN_CONNECTION',
        `Connection ${update.relation} does not exist or was retracted`,
        item,
      )
      continue
    }
    const connection = {
      ...found,
      label: `the ${(catalog.byKey.get(found.type)?.label ?? found.type).toLowerCase()}${
        found.who ? ` of ${found.who}` : ''
      }`,
    }
    if (update.change === 'corrected' && !update.from && !update.to) {
      diagnostic(
        diagnostics,
        'INVALID_UPDATE',
        `The correction to ${connection.label} does not say what the dates should be`,
        item,
      )
    }
    if (
      update.change === 'started' &&
      update.from &&
      partialDateRange(update.from.value).start > today
    ) {
      diagnostic(
        diagnostics,
        'INVALID_UPDATE',
        `${connection.label} would have started on ${update.from.value}, which is still to come`,
        item,
      )
    }
    const from = update.from?.value ?? connection.from
    if (from && update.to && partialDateRange(update.to.value).end < partialDateRange(from).start) {
      diagnostic(
        diagnostics,
        'INVALID_UPDATE',
        `${connection.label} would end on ${update.to.value}, before it started on ${from}`,
        item,
      )
    }
    if (!own) {
      reasons.push(`The change to ${connection.label} is reported, not the owner's own statement`)
    }
    if ((update.confidence ?? 1) < context.confidenceThreshold) {
      reasons.push(`Low confidence for the change to ${connection.label}`)
    }
  }
  const coverage = coverageDiagnostics(
    extraction,
    sourceText,
    entityTypes,
    existingTypes,
    existingLabels,
    existingConnected,
    existingPairs,
  )
  diagnostics.push(...coverage.diagnostics)
  if (extraction.unresolved.length) {
    reasons.push(`${extraction.unresolved.length} unresolved mention(s) require a decision`)
  }
  if (extraction.suggestedDefinitions.length) {
    reasons.push('The proposal suggests new ontology definitions')
  }
  // Warnings are notes attached to the interpretation, not decisions. They
  // remain visible with the stored proposal without keeping it pending.
  const hasReviewDiagnostics = diagnostics.some((item) => !isAdvisoryDiagnostic(item.code))
  if (hasReviewDiagnostics) {
    reasons.push('The proposal has validation diagnostics')
  }

  const typeLabels = new Map([...catalog.byKey.entries()].map(([key, entry]) => [key, entry.label]))
  const entities: ProposedEntitySummary[] = extraction.entities.map((entity) => ({
    tempId: entity.tempId,
    label: entity.label,
    typeLabels: entity.types.map((key) => typeLabels.get(key) ?? key),
    ...(entity.existingId ? { existingId: entity.existingId } : {}),
    isNew: !entity.existingId,
  }))
  const preview: ProposalPreview = {
    summary: extraction.summary,
    entities,
    relationCount: extraction.relations.length,
    claimCount: extraction.claims.length,
    unresolved: extraction.unresolved.length,
    warnings: extraction.warnings,
    suggestedDefinitions: extraction.suggestedDefinitions as SuggestedDefinition[],
    review: {
      requiresReview: reasons.length > 0 || hasReviewDiagnostics,
      reasons: [...new Set(reasons)],
      diagnostics,
    },
  }
  return { review: preview.review, preview }
}

export function tempValueReferences(extraction: ExtractionResult): Set<string> {
  const ids = new Set<string>()
  for (const relation of extraction.relations) {
    for (const term of Object.values(relation.roles)) {
      if ('value' in term && term.value.kind === 'tempReference') ids.add(term.value.id)
    }
    for (const property of relation.properties) {
      if (property.value.kind === 'tempReference') ids.add(property.value.id)
    }
  }
  for (const claim of extraction.claims) {
    if (claim.value.kind === 'tempReference') ids.add(claim.value.id)
  }
  return ids
}

export function previewFromExtraction(
  extraction: ExtractionResult,
  catalogLabels: Map<string, string>,
): ProposalPreview {
  const typeLabels = catalogLabels
  const entities: ProposedEntitySummary[] = extraction.entities.map((entity) => ({
    tempId: entity.tempId,
    label: entity.label,
    typeLabels: entity.types.map((key) => typeLabels.get(key) ?? key),
    ...(entity.existingId ? { existingId: entity.existingId } : {}),
    isNew: !entity.existingId,
  }))
  const tempRefs = tempValueReferences(extraction)
  return {
    summary: extraction.summary,
    entities,
    relationCount: extraction.relations.length,
    claimCount: extraction.claims.length,
    unresolved: extraction.unresolved.length,
    warnings: [
      ...extraction.warnings,
      ...[...tempRefs].map((id) => `Temporary value reference ${id}`),
    ],
    suggestedDefinitions: extraction.suggestedDefinitions as SuggestedDefinition[],
    review: { requiresReview: false, reasons: [], diagnostics: [] },
  }
}

export type { ExtractionValue }
