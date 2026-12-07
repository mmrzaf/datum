import type { ServiceContext } from '@datum/application'
import type {
  ExtractionRef,
  ExtractionResult,
  ExtractionReview,
  ExtractionValue,
  ProposalPreview,
  ProposedEntitySummary,
  SuggestedDefinition,
} from '@datum/contracts'
import { loadCatalog } from '@datum/database'
import { foldLabel, isSubtypeOf, locateQuote } from '@datum/kernel'
import { sql } from 'kysely'
import { isRecordableStatement } from './split'

export function diagnostic(
  diagnostics: ExtractionReview['diagnostics'],
  code: string,
  message: string,
  item?: string,
): void {
  diagnostics.push({ code, message, ...(item ? { item } : {}) })
}

export const LABEL_STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'as',
  'at',
  'by',
  'for',
  'from',
  'her',
  'his',
  'in',
  'its',
  'my',
  'of',
  'on',
  'or',
  'our',
  'the',
  'their',
  'to',
  'with',
  'your',
])

export const CJK_LABEL = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

/**
 * A label is grounded when the capture contains it as a whole, or when every
 * significant word of it appears as a word in the capture ("Pay Stadtwerke
 * bill" for "pay the Stadtwerke electricity bill"). Substrings do not count:
 * "Mark" is not grounded by "market". A word the capture never used means the
 * model named something itself.
 */
export function labelGroundedIn(foldedSource: string, label: string): boolean {
  const folded = foldLabel(label)
  // Scripts without word spaces cannot be split reliably; for those, an exact
  // substring of the source is the best available check.
  if (CJK_LABEL.test(folded) && foldedSource.includes(folded)) return true
  const sourceWords = new Set(
    foldedSource.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 0),
  )
  const words = folded
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1 && !LABEL_STOPWORDS.has(word))
  return words.length > 0 && words.every((word) => sourceWords.has(word))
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
  return ids
}

export async function reviewExtraction(
  context: ServiceContext,
  sourceText: string,
  extraction: ExtractionResult,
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
  const foldedSource = foldLabel(sourceText)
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
        const known = new Set(
          (existingLabels.get(entity.existingId) ?? []).map((label) => foldLabel(label)),
        )
        const offered = [entity.label, ...(entity.aliases ?? [])].map((label) => foldLabel(label))
        if (known.size > 0 && !offered.some((label) => known.has(label))) {
          reasons.push(
            `Existing identity ${entity.label} is referenced by UUID but its label does not match any established name; confirm the link.`,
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
    if (entity.label.length >= 3 && !labelGroundedIn(foldedSource, entity.label)) {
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
    if (value.kind === 'reference' && !existingTypes.has(value.id)) {
      diagnostic(
        diagnostics,
        'UNKNOWN_REFERENCE',
        `Referenced object ${value.id} in ${label} does not exist`,
        item,
      )
    }
  }
  const contentTypeKeys = (ref: { kind: string; id?: string }): string[] => {
    if (ref.kind === 'me') return ['core.person']
    if (ref.kind === 'existing' && ref.id) return existingTypes.get(ref.id)?.typeKeys ?? []
    if (ref.kind === 'temp' && ref.id) return entityTypes.get(ref.id) ?? []
    return []
  }
  const supportCheck = (
    item: string,
    evidence: Array<{ quote: string }>,
    requiredTokens: string[],
  ) => {
    if (!evidence.length) return
    const quotes = foldLabel(evidence.map((entry) => entry.quote).join(' '))
    const missing = requiredTokens.filter(
      (token) => token.length >= 3 && !quotes.includes(foldLabel(token)),
    )
    if (missing.length) {
      diagnostic(
        diagnostics,
        'EVIDENCE_WEAK',
        `The quoted evidence does not contain ${missing.join(', ')}; confirm the interpretation rather than relying on the quote alone.`,
        item,
      )
    }
  }
  const tokensOf = (value: string): string[] =>
    value
      .split(/\s+/)
      .map((token) => token.replace(/[^\p{L}\p{N}'+#.-]/gu, ''))
      .filter((token) => token.length >= 3)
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
      supportCheck(
        relationItem,
        relation.evidence,
        relation.properties.flatMap((property) =>
          property.value.kind === 'text' ? tokensOf(property.value.value) : [],
        ),
      )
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
      supportCheck(
        claimItem,
        claim.evidence,
        claim.value.kind === 'text' ? tokensOf(claim.value.value) : [],
      )
    }
    if (!isRecordableStatement(claim)) {
      reasons.push(`The ${claim.property} claim is reported, inferred, non-actual or negative`)
    }
    if ((claim.confidence ?? 1) < context.confidenceThreshold) {
      reasons.push(`Low confidence for ${claim.property}`)
    }
  }
  if (extraction.unresolved.length) {
    reasons.push(`${extraction.unresolved.length} unresolved mention(s) require a decision`)
  }
  if (extraction.suggestedDefinitions.length) {
    reasons.push('The proposal suggests new ontology definitions')
  }
  // Warnings are notes attached to the interpretation, not decisions. They
  // remain visible with the stored proposal without keeping it pending.
  if (diagnostics.length) {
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
      requiresReview: reasons.length > 0 || diagnostics.length > 0,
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
