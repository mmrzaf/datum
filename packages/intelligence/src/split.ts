import type {
  ExtractedClaim,
  ExtractedEntity,
  ExtractedRelation,
  ExtractedUpdate,
  ExtractionDiagnostic,
  ExtractionRef,
  ExtractionResult,
  ExtractionValue,
} from '@datum/contracts'
import { isAdvisoryDiagnostic } from '@datum/contracts'

export interface SafeSplit {
  safe: ExtractionResult
  review: ExtractionResult
}

/**
 * The owner's own positive statement or observation, either as something that
 * is so or as something they intend. An intention ("I promised to send it by
 * Monday", "pay the bill before the 15th") is recorded with its `intended`
 * modality, so it never reads as a fact about the world. Reported, inferred,
 * assumed, possible, desired, hypothetical, normative, counterfactual and
 * negative material is not the owner's plain statement and stays for judgment.
 */
export function isRecordableStatement(item: {
  basis: string
  modality: string
  polarity: string
}): boolean {
  return (
    (item.basis === 'observed' || item.basis === 'stated') &&
    (item.modality === 'actual' || item.modality === 'intended') &&
    item.polarity === 'positive'
  )
}

function diagnosticItems(diagnostics: readonly ExtractionDiagnostic[]): Set<string> {
  const items = new Set<string>()
  for (const diagnostic of diagnostics) {
    if (diagnostic.item && !isAdvisoryDiagnostic(diagnostic.code)) items.add(diagnostic.item)
  }
  return items
}

function safeRef(ref: ExtractionRef | undefined, validEntities: Set<string>): boolean {
  if (!ref) return true
  if (ref.kind === 'me' || ref.kind === 'existing') return true
  return validEntities.has(ref.id)
}

function safeValue(value: ExtractionValue, validEntities: Set<string>): boolean {
  if (value.kind !== 'tempReference') return true
  return validEntities.has(value.id)
}

function refsOf(item: ExtractedClaim | ExtractedRelation): ExtractionRef[] {
  const refs: ExtractionRef[] = []
  if (item.assertedBy) refs.push(item.assertedBy)
  if (item.context) refs.push(item.context)
  return refs
}

function relationRefs(relation: ExtractedRelation): ExtractionRef[] {
  const refs = refsOf(relation)
  for (const term of Object.values(relation.roles)) {
    if (!('value' in term)) refs.push(term)
  }
  return refs
}

function relationValues(relation: ExtractedRelation): ExtractionValue[] {
  const values = relation.properties.map((property) => property.value)
  for (const term of Object.values(relation.roles)) {
    if ('value' in term) values.push(term.value)
  }
  return values
}

/**
 * Separate claims that are safe to commit without asking the owner from the
 * remainder that deserves review. The split is deliberately conservative: only
 * the owner's own positive actual or intended statements and observations (see
 * `isRecordableStatement`) with evidence and no diagnostic are eligible.
 * Reported, inferred, assumed, possible, desired, hypothetical, negative or
 * low-confidence information stays for review, as do unresolved mentions and
 * suggested definitions. Model warnings are notes, not decisions.
 */
export function splitSafeExtraction(
  extraction: ExtractionResult,
  diagnostics: readonly ExtractionDiagnostic[],
  confidenceThreshold: number,
  blockedEntities: ReadonlySet<string> = new Set(),
): SafeSplit | null {
  const items = diagnosticItems(diagnostics)
  const entitiesByName = new Map(extraction.entities.map((entity) => [entity.tempId, entity]))
  const validEntities = new Set<string>()
  for (const entity of extraction.entities) {
    if (blockedEntities.has(entity.tempId)) continue
    if (items.has(`entity:${entity.tempId}`)) continue
    if ((entity.confidence ?? 1) < confidenceThreshold) continue
    validEntities.add(entity.tempId)
  }

  const safeClaims: ExtractedClaim[] = []
  const reviewClaims: ExtractedClaim[] = []
  for (const [index, claim] of extraction.claims.entries()) {
    const eligible =
      !items.has(`claim:${index}`) &&
      isRecordableStatement(claim) &&
      (claim.confidence ?? 1) >= confidenceThreshold &&
      claim.evidence.length > 0 &&
      safeRef(claim.subject, validEntities) &&
      refsOf(claim).every((ref) => safeRef(ref, validEntities)) &&
      safeValue(claim.value, validEntities)
    if (eligible) safeClaims.push(claim)
    else reviewClaims.push(claim)
  }

  const safeRelations: ExtractedRelation[] = []
  const reviewRelations: ExtractedRelation[] = []
  for (const [index, relation] of extraction.relations.entries()) {
    const eligible =
      !items.has(`relation:${index}`) &&
      isRecordableStatement(relation) &&
      (relation.confidence ?? 1) >= confidenceThreshold &&
      relation.evidence.length > 0 &&
      relationRefs(relation).every((ref) => safeRef(ref, validEntities)) &&
      relationValues(relation).every((value) => safeValue(value, validEntities))
    if (eligible) safeRelations.push(relation)
    else reviewRelations.push(relation)
  }

  // The owner saying that something stopped, was done or paid, or is due another day is their own
  // word on their own record, and so is a correction. Asking them to confirm it would only make
  // them say it twice; the earlier revision stays in the history.
  const safeUpdates: ExtractedUpdate[] = []
  const reviewUpdates: ExtractedUpdate[] = []
  for (const [index, update] of extraction.updates.entries()) {
    const eligible =
      !items.has(`update:${index}`) &&
      (update.basis === 'observed' || update.basis === 'stated') &&
      (!update.assertedBy || update.assertedBy.kind === 'me') &&
      (update.confidence ?? 1) >= confidenceThreshold &&
      update.evidence.length > 0
    if (eligible) safeUpdates.push(update)
    else reviewUpdates.push(update)
  }

  if (safeClaims.length === 0 && safeRelations.length === 0 && safeUpdates.length === 0) {
    return null
  }

  const referenced = new Set<string>()
  const collectRef = (ref: ExtractionRef | undefined) => {
    if (ref?.kind === 'temp') referenced.add(ref.id)
  }
  const collectValue = (value: ExtractionValue) => {
    if (value.kind === 'tempReference') referenced.add(value.id)
  }
  for (const claim of safeClaims) {
    collectRef(claim.subject)
    for (const ref of refsOf(claim)) collectRef(ref)
    collectValue(claim.value)
  }
  for (const relation of safeRelations) {
    for (const ref of relationRefs(relation)) collectRef(ref)
    for (const value of relationValues(relation)) collectValue(value)
  }
  const safeEntities: ExtractedEntity[] = []
  for (const id of referenced) {
    const entity = entitiesByName.get(id)
    if (entity && validEntities.has(id)) safeEntities.push(entity)
  }

  const reviewReferenced = new Set<string>()
  const collectReviewRef = (ref: ExtractionRef | undefined) => {
    if (ref?.kind === 'temp') reviewReferenced.add(ref.id)
  }
  const collectReviewValue = (value: ExtractionValue) => {
    if (value.kind === 'tempReference') reviewReferenced.add(value.id)
  }
  for (const claim of reviewClaims) {
    collectReviewRef(claim.subject)
    for (const ref of refsOf(claim)) collectReviewRef(ref)
    collectReviewValue(claim.value)
  }
  for (const relation of reviewRelations) {
    for (const ref of relationRefs(relation)) collectReviewRef(ref)
    for (const value of relationValues(relation)) collectReviewValue(value)
  }
  const reviewEntities = extraction.entities.filter(
    (entity) => reviewReferenced.has(entity.tempId) || items.has(`entity:${entity.tempId}`),
  )

  const safe: ExtractionResult = {
    summary: extraction.summary,
    entities: safeEntities,
    relations: safeRelations,
    claims: safeClaims,
    updates: safeUpdates,
    unresolved: [],
    suggestedDefinitions: [],
    clarifications: [],
    warnings: [],
  }
  const review: ExtractionResult = {
    summary: extraction.summary,
    entities: reviewEntities,
    relations: reviewRelations,
    claims: reviewClaims,
    updates: reviewUpdates,
    unresolved: extraction.unresolved,
    suggestedDefinitions: extraction.suggestedDefinitions,
    clarifications: extraction.clarifications,
    warnings: extraction.warnings,
  }
  return { safe, review }
}

/**
 * A note said in conversation never becomes paperwork. What it states plainly is recorded. What
 * waits only for the answer to a question it raised waits for that answer. Everything else, such as
 * a guess, a maybe, what someone else thinks or a type that is missing, stays where it already is:
 * in the owner's own words, where it is searched and talked about.
 */
export function plainlySaid(
  extraction: ExtractionResult,
  diagnostics: readonly ExtractionDiagnostic[],
  confidenceThreshold: number,
): ExtractionResult {
  const items = diagnosticItems(diagnostics)
  const doubtful = new Set(
    diagnostics.flatMap((entry) =>
      entry.item && entry.code.startsWith('IDENTITY_LINK') ? [entry.item] : [],
    ),
  )
  const asked = extraction.clarifications.length > 0
  const sure = (item: { confidence?: number | undefined }) =>
    (item.confidence ?? 1) >= confidenceThreshold
  const clean = new Set<string>()
  const waiting = new Set<string>()
  for (const entity of extraction.entities) {
    const key = `entity:${entity.tempId}`
    if (!items.has(key) && sure(entity)) clean.add(entity.tempId)
    else if (asked && (doubtful.has(key) || !items.has(key))) waiting.add(entity.tempId)
  }
  const usable = new Set([...clean, ...waiting])
  const said = (key: string, item: ExtractedClaim | ExtractedRelation) =>
    (!items.has(key) || (asked && doubtful.has(key))) &&
    isRecordableStatement(item) &&
    sure(item) &&
    item.evidence.length > 0
  const claims = extraction.claims.filter(
    (claim, index) =>
      said(`claim:${index}`, claim) &&
      safeRef(claim.subject, usable) &&
      refsOf(claim).every((ref) => safeRef(ref, usable)) &&
      safeValue(claim.value, usable),
  )
  const relations = extraction.relations.filter(
    (relation, index) =>
      said(`relation:${index}`, relation) &&
      relationRefs(relation).every((ref) => safeRef(ref, usable)) &&
      relationValues(relation).every((value) => safeValue(value, usable)),
  )
  const updates = extraction.updates.filter(
    (update, index) =>
      !items.has(`update:${index}`) &&
      (update.basis === 'observed' || update.basis === 'stated') &&
      sure(update) &&
      update.evidence.length > 0,
  )
  const used = new Set(
    [
      ...claims.flatMap((claim) => [claim.subject, ...refsOf(claim)]),
      ...relations.flatMap(relationRefs),
      ...updates.flatMap((update) => update.assertedBy ?? []),
    ].flatMap((ref) => (ref.kind === 'temp' ? [ref.id] : [])),
  )
  for (const value of [
    ...claims.map((claim) => claim.value),
    ...relations.flatMap(relationValues),
  ]) {
    if (value.kind === 'tempReference') used.add(value.id)
  }
  const spokenOf = new Set(
    [
      ...extraction.claims.map((claim) => claim.subject),
      ...extraction.relations.flatMap(relationRefs),
    ].flatMap((ref) => (ref.kind === 'temp' ? [ref.id] : [])),
  )
  // Something new without a name, of which all that was said is a maybe, is a maybe itself.
  const hollow = (entity: ExtractionResult['entities'][number]) =>
    !entity.existingId &&
    entity.labelKind === 'description' &&
    !entity.description &&
    spokenOf.has(entity.tempId) &&
    !used.has(entity.tempId)
  return {
    ...extraction,
    entities: extraction.entities.filter(
      (entity) => (clean.has(entity.tempId) || used.has(entity.tempId)) && !hollow(entity),
    ),
    claims,
    relations,
    updates,
    unresolved: [],
    suggestedDefinitions: [],
  }
}

/** Rewrite review items to point at entities created by the safe subset. */
export function remapReviewExtraction(
  review: ExtractionResult,
  resolved: ReadonlyMap<string, string>,
): ExtractionResult {
  const remapRef = (ref: ExtractionRef | undefined): ExtractionRef | undefined => {
    if (ref?.kind !== 'temp') return ref
    const id = resolved.get(ref.id)
    return id ? { kind: 'existing', id } : ref
  }
  const remapValue = (value: ExtractionValue): ExtractionValue => {
    if (value.kind !== 'tempReference') return value
    const id = resolved.get(value.id)
    return id ? { kind: 'reference', id } : value
  }
  const entities = review.entities.map((entity) => {
    const id = resolved.get(entity.tempId)
    if (!id) return entity
    return { ...entity, existingId: id, types: [] }
  })
  const claims = review.claims.map((claim) => ({
    ...claim,
    subject: remapRef(claim.subject) ?? claim.subject,
    value: remapValue(claim.value),
    ...(claim.assertedBy ? { assertedBy: remapRef(claim.assertedBy) ?? claim.assertedBy } : {}),
    ...(claim.context ? { context: remapRef(claim.context) ?? claim.context } : {}),
  }))
  const relations = review.relations.map((relation) => ({
    ...relation,
    roles: Object.fromEntries(
      Object.entries(relation.roles).map(([role, term]) => [
        role,
        'value' in term ? { value: remapValue(term.value) } : (remapRef(term) ?? term),
      ]),
    ),
    properties: relation.properties.map((property) => ({
      ...property,
      value: remapValue(property.value),
    })),
    ...(relation.assertedBy
      ? { assertedBy: remapRef(relation.assertedBy) ?? relation.assertedBy }
      : {}),
    ...(relation.context ? { context: remapRef(relation.context) ?? relation.context } : {}),
  }))
  const updates = review.updates.map((update) => ({
    ...update,
    ...(update.assertedBy ? { assertedBy: remapRef(update.assertedBy) ?? update.assertedBy } : {}),
  }))
  return { ...review, entities, claims, relations, updates }
}

/**
 * Whether anything is left for the owner to decide. Model warnings are notes
 * kept with the stored interpretation; they are not a decision, so a proposal
 * whose every item was recorded does not wait in Decisions for their sake.
 */
/**
 * Whether a reading holds anything at all. A known thing alone is something too: the note may give
 * it its name.
 */
export function saysSomething(extraction: ExtractionResult): boolean {
  return (
    extraction.entities.length > 0 || hasReviewableContent({ ...extraction, clarifications: [] })
  )
}

export function hasReviewableContent(extraction: ExtractionResult): boolean {
  return (
    extraction.entities.some((entity) => !entity.existingId || entity.types.length > 0) ||
    extraction.relations.length > 0 ||
    extraction.claims.length > 0 ||
    extraction.updates.length > 0 ||
    extraction.unresolved.length > 0 ||
    extraction.suggestedDefinitions.length > 0 ||
    extraction.clarifications.length > 0
  )
}
