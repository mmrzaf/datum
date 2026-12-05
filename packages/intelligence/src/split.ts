import type {
  ExtractedClaim,
  ExtractedEntity,
  ExtractedRelation,
  ExtractionDiagnostic,
  ExtractionRef,
  ExtractionResult,
  ExtractionValue,
} from '@datum/contracts'

export interface SafeSplit {
  safe: ExtractionResult
  review: ExtractionResult
}

function diagnosticItems(diagnostics: readonly ExtractionDiagnostic[]): Set<string> {
  const items = new Set<string>()
  for (const diagnostic of diagnostics) if (diagnostic.item) items.add(diagnostic.item)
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
 * the owner's own positive, actual observations/statements with evidence and no
 * diagnostic are eligible. Reported, inferred, assumed, non-actual, negative or
 * low-confidence information stays for review, as do unresolved mentions,
 * suggested definitions and warnings.
 */
export function splitSafeExtraction(
  extraction: ExtractionResult,
  diagnostics: readonly ExtractionDiagnostic[],
  confidenceThreshold: number,
): SafeSplit | null {
  const items = diagnosticItems(diagnostics)
  const entitities = new Map(extraction.entities.map((entity) => [entity.tempId, entity]))
  const validEntities = new Set<string>()
  for (const entity of extraction.entities) {
    if (items.has(`entity:${entity.tempId}`)) continue
    if ((entity.confidence ?? 1) < confidenceThreshold) continue
    validEntities.add(entity.tempId)
  }

  const safeClaims: ExtractedClaim[] = []
  const reviewClaims: ExtractedClaim[] = []
  for (const [index, claim] of extraction.claims.entries()) {
    const eligible =
      !items.has(`claim:${index}`) &&
      (claim.basis === 'observed' || claim.basis === 'stated') &&
      claim.modality === 'actual' &&
      claim.polarity === 'positive' &&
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
      (relation.basis === 'observed' || relation.basis === 'stated') &&
      relation.modality === 'actual' &&
      relation.polarity === 'positive' &&
      (relation.confidence ?? 1) >= confidenceThreshold &&
      relation.evidence.length > 0 &&
      relationRefs(relation).every((ref) => safeRef(ref, validEntities)) &&
      relationValues(relation).every((value) => safeValue(value, validEntities))
    if (eligible) safeRelations.push(relation)
    else reviewRelations.push(relation)
  }

  if (safeClaims.length === 0 && safeRelations.length === 0) return null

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
    const entity = entitities.get(id)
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
    unresolved: extraction.unresolved,
    suggestedDefinitions: extraction.suggestedDefinitions,
    clarifications: extraction.clarifications,
    warnings: extraction.warnings,
  }
  return { safe, review }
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
  return { ...review, entities, claims, relations }
}

export function hasReviewableContent(extraction: ExtractionResult): boolean {
  return (
    extraction.entities.some((entity) => !entity.existingId || entity.types.length > 0) ||
    extraction.relations.length > 0 ||
    extraction.claims.length > 0 ||
    extraction.unresolved.length > 0 ||
    extraction.suggestedDefinitions.length > 0 ||
    extraction.clarifications.length > 0 ||
    extraction.warnings.length > 0
  )
}
