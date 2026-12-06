import type { ServiceContext } from '@datum/application'
import {
  type ExtractionRef,
  type ExtractionResult,
  type ExtractionReview,
  type ExtractionValue,
  extractionResultSchema,
  type ProposalPreview,
  type ProposedEntitySummary,
  type SuggestedDefinition,
} from '@datum/contracts'
import { loadCatalog } from '@datum/database'
import { foldLabel, isSubtypeOf, locateQuote } from '@datum/kernel'
import { sql } from 'kysely'
import { buildExtractionContext } from './context'
import { type AiProvider, AiProviderError, type ChatMessage } from './provider'
import { isRecordableStatement } from './split'

export const PROMPT_VERSION = 'datum-extraction-v1'

export interface InterpretResult {
  attemptId: string
  proposalId: string | null
  status: 'completed' | 'empty' | 'failed'
  requiresReview: boolean
  reviewReasons: string[]
  integration?: {
    changesetId: string
    affectedObjects: Array<{ id: string; kind: string; label: string }>
    warnings: Array<{ code: string; message: string }>
  }
  error?: { code: string; message: string }
}

function valueExample(): string {
  return `Values are one of:
{"kind":"text","value":"..."}
{"kind":"boolean","value":true}
{"kind":"integer","value":"12"}
{"kind":"decimal","value":"3.5"}
{"kind":"money","amount":"240","currency":"EUR"}
{"kind":"rate","amount":"75000","currency":"EUR","per":"year","basis":"gross"}
{"kind":"quantity","amount":"5","unit":"kg"}
{"kind":"date","value":"2026-12-15","precision":"day"}
{"kind":"instant","value":"2026-12-15T14:00:00+01:00","timezone":"Europe/Berlin"}
{"kind":"duration","amount":"3","unit":"month"}
{"kind":"reference","id":"<existing UUID>"}
{"kind":"tempReference","id":"<tempId of an entity you proposed>"}
Do not use a bare number for money. Never invent a currency, amount or date.`
}

export const extractionValueGuide = valueExample

export function extractionOutputShape(): string {
  return `{
  "summary": string,
  "entities": [
    {"tempId": "camelCase", "label": string, "types": ["definition.key"], "existingId"?: "uuid",
     "identityEvidence"?: "verbatim quote that establishes the reference",
     "identityReason"?: "why this is the same identity",
     "aliases"?: [string], "description"?: string, "confidence"?: number}
  ],
  "relations": [
    {"type": "definition.key",
     "roles": {"roleKey": {"kind":"temp","id":"tempId"} | {"kind":"existing","id":"uuid"} | {"kind":"me"} | {"value": Value}},
     "properties": [{"property": "definition.key", "value": Value}],
     "basis": "observed|stated|reported|inferred|assumed|imported",
     "modality": "actual|possible|intended|desired|hypothetical|normative|counterfactual",
     "polarity": "positive|negative",
     "validity"?: {"kind":"atemporal"|"interval"|"unknown","from"?: DateValue,"to"?: DateValue},
     "assertedBy"?: Ref, "context"?: Ref, "confidence"?: number,
     "evidence": [{"quote": "exact words from the capture", "relation": "supports|contradicts|qualifies"}]}
  ],
  "claims": [
    {"subject": Ref, "property": "definition.key", "value": Value,
     "basis": ..., "modality": ..., "polarity": ...,
     "validity"?: ..., "assertedBy"?: Ref, "context"?: Ref, "confidence"?: number,
     "evidence": [{"quote": "..."}]}
  ],
  "unresolved": [{"mention": string, "reason": string, "candidateIds"?: ["uuid"]}],
  "suggestedDefinitions": [{"key": string, "kind": "entity_type|relation_type|property",
     "label": string, "description": string, "parentKeys"?: [string],
     "valueKinds"?: [string], "rationale"?: string}],
  "clarifications": [{"question": string, "rationale"?: string,
     "candidates"?: [string]}],
  "warnings": [string]
}

Ref = {"kind":"temp","id":"tempId"} | {"kind":"existing","id":"uuid"} | {"kind":"me"}
DateValue = {"kind":"date","value":"YYYY"|"YYYY-MM"|"YYYY-MM-DD","precision":"year|month|day","approximate"?:boolean}`
}

function systemPrompt(context: Awaited<ReturnType<typeof buildExtractionContext>>): string {
  return `You are the interpretation instrument of Datum, a private personal information system.
Your task is to turn ONE original capture into a candidate structured interpretation.

You are not the authority. The application validates your output. It will reject invented IDs,
unknown definitions, unsupported values and quotes that are not verbatim. Never claim that a
proposal has been saved as fact.

OUTPUT CONTRACT
Return exactly one JSON object. No markdown, no prose outside the object.
${extractionOutputShape()}
${extractionValueGuide()}

EPISTEMIC RULES
- "basis" describes how the claim was acquired:
  observed = the owner directly experienced it; stated = the owner stated it in the first person;
  reported = someone else said it; inferred = logically entailed by explicit facts;
  assumed = a guess or hypothesis; imported = from an external document.
- "modality" is independent of certainty: actual, possible, intended, desired, hypothetical,
  normative, counterfactual.
- "assertedBy" is the person or agent whose claim/belief/intention it is. Use {"kind":"me"} for
  the owner. If David told the owner something, assertedBy is David (or a new person entity),
  basis is reported, and the proposition itself remains unverified in the world.
- Do NOT use a single confidence score to replace these dimensions. Confidence is only an
  extraction-routing hint between 0 and 1.
- Never convert a possibility, intention, promise, report or hypothesis into an actual fact.
- Preserve explicit negation with polarity "negative". Do not invent absence.

CAPTURE RULES
- Evidence quotes must be exact substrings of the capture. Prefer a short phrase that supports
  the item. Do not paraphrase quotes.
- Use existing IDs ONLY from the candidate list below and only when the capture clearly refers
  to that identity. Never invent an existing UUID.
- Use a new entity with a tempId when uncertain. Never merge two people because their names match.
- Use {"kind":"me"} for the owner as a participant when the capture says I/me/my.
- Do not create a relation merely because two entities co-occur. Co-attendance is participation,
  not friendship or collaboration.
- Do not invent names, employers, contact details, amounts, currencies, deadlines or precision.
- If a date is relative, resolve it against CAPTURE TIME and TIMEZONE. Preserve precision:
  a year stays a year, a month stays a month. If it cannot be resolved, omit it or record the
  uncertainty in "unresolved".
- Financial obligations use core.obligation with debtor/creditor roles and core.amount property.
  Payments use core.payment plus core.allocation to an existing obligation when the target is
  unambiguous. If two obligations could match, use "unresolved".
- A promise to another party uses a core.commitment relation; the owner's own task uses a
  core.task entity. An obligation or commitment is a RELATION between entities, never an entity
  type: an entity's "types" may only list keys from ENTITY TYPES.
- The owner's own plans, promises and deadlines are basis "stated", assertedBy {"kind":"me"},
  modality "intended". Do not downgrade them to "possible" and do not call them "actual".
- Meetings are core.meeting entities with core.occurred_at and core.participation relations.
  Learning uses core.learning. Expertise uses core.expertise. Employment uses core.employment.
- A description or reflection can be a claim on a concept, project or idea. A capture may remain
  partly unclassified; that is normal.
- Suggest a new definition ONLY when the information genuinely cannot be expressed with the
  catalog. Reuse existing definitions and aliases first. A suggestion is reviewed, never applied
  silently.
- Ask a clarification ONLY when a materially consequential interpretation is genuinely ambiguous
  and a short answer would change what can be safely recorded. Ask at most two questions. Do not
  ask for optional properties, exact dates, complete identities, or perfect classification. Do not
  use questions to avoid extracting what is already clear. If the ambiguity does not affect a
  canonical claim, prefer "unresolved" or omit it. Offer short candidate interpretations only when
  they are real alternatives supported by the capture.

CAPTURE CONTEXT
Capture time: ${context.now}
Owner local date: ${context.today}
Timezone: ${context.timezone}
Locale: ${context.locale}
Base currency (only when the capture does not name another currency): ${context.baseCurrency}
Owner entity: ${context.ownerId} (${context.ownerLabel})

ONTOLOGY CATALOG
${context.catalogText}

EXISTING IDENTITIES MENTIONED
${context.candidateText}

CURRENT OPERATIONAL CONTEXT
${context.operationalText}

If nothing meaningful can be extracted, return empty arrays and a short summary. The source will
still be preserved. A clarification never blocks storage and is not a substitute for extraction.`
}

export function extractionSystemPrompt(
  context: Awaited<ReturnType<typeof buildExtractionContext>>,
): string {
  return systemPrompt(context)
}

function stripJsonFences(content: string): string {
  const trimmed = content.trim()
  if (trimmed.startsWith('```')) {
    const withoutStart = trimmed.replace(/^```(?:json)?\s*/i, '')
    return withoutStart.replace(/```\s*$/i, '').trim()
  }
  const first = trimmed.indexOf('{')
  const last = trimmed.lastIndexOf('}')
  if (first >= 0 && last > first) return trimmed.slice(first, last + 1)
  return trimmed
}

function parseExtraction(content: string): ExtractionResult {
  const cleaned = stripJsonFences(content)
  const parsed = JSON.parse(cleaned) as unknown
  return extractionResultSchema.parse(parsed)
}

export function parseExtractionResult(content: string): ExtractionResult {
  return parseExtraction(content)
}

function diagnostic(
  diagnostics: ExtractionReview['diagnostics'],
  code: string,
  message: string,
  item?: string,
): void {
  diagnostics.push({ code, message, ...(item ? { item } : {}) })
}

const LABEL_STOPWORDS = new Set([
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

const CJK_LABEL = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

/**
 * A label is grounded when the capture contains it as a whole, or when every
 * significant word of it appears as a word in the capture ("Pay Stadtwerke
 * bill" for "pay the Stadtwerke electricity bill"). Substrings do not count:
 * "Mark" is not grounded by "market". A word the capture never used means the
 * model named something itself.
 */
function labelGroundedIn(foldedSource: string, label: string): boolean {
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
function existingReferenceIds(extraction: ExtractionResult): Set<string> {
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
        if (role.acceptsKinds?.length && term.kind === 'existing' && term.id) {
          const objectKind = existingTypes.get(term.id)?.kind
          if (!objectKind || !role.acceptsKinds.includes(objectKind as never)) {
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

function tempValueReferences(extraction: ExtractionResult): Set<string> {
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

export async function interpretSource(
  context: ServiceContext,
  options: {
    sourceRevisionId: string
    provider: AiProvider | null
    autoIntegrate?: boolean
    attemptId?: string
    signal?: AbortSignal
  },
): Promise<InterpretResult> {
  const provider = options.provider
  const source = await sql<{
    content_text: string | null
    source_id: string
    title: string
    metadata: unknown
    created_at: Date
    thread_id: string | null
    context_object_ids: string[] | null
  }>`
    SELECT sr.content_text, sr.source_id, s.title, sr.metadata, sr.created_at,
           s.thread_id, s.context_object_ids
      FROM source_revisions sr
      JOIN sources s ON s.id = sr.source_id
     WHERE sr.id = ${options.sourceRevisionId}
  `.execute(context.db)
  const sourceRow = source.rows[0]
  if (!sourceRow) {
    throw new Error('Source revision not found')
  }
  const metadata =
    sourceRow.metadata && typeof sourceRow.metadata === 'object'
      ? (sourceRow.metadata as Record<string, unknown>)
      : {}
  const text = sourceRow.content_text ?? ''
  const priorRows = sourceRow.thread_id
    ? await sql<{ title: string; content_text: string | null }>`
        SELECT s.title, sr.content_text
          FROM sources s
          JOIN source_revisions sr ON sr.source_id = s.id AND sr.revision = s.current_revision
         WHERE s.thread_id = ${sourceRow.thread_id}
           AND s.id <> ${sourceRow.source_id}
         ORDER BY s.created_at DESC
         LIMIT 5
      `.execute(context.db)
    : { rows: [] }
  const priorContext = [...priorRows.rows]
    .reverse()
    .map((row) => `- ${row.title}: ${(row.content_text ?? '').slice(0, 2_000)}`)
    .join('\n')
  const contextRows = (sourceRow.context_object_ids ?? []).length
    ? await sql<{ id: string; label: string; kind: string }>`
        SELECT o.id, vol.label, o.kind
          FROM objects o
          JOIN v_object_label vol ON vol.id = o.id
         WHERE o.id IN (${sql.join(
           (sourceRow.context_object_ids ?? []).map((id) => sql`${id}::uuid`),
           sql`, `,
         )})
      `.execute(context.db)
    : { rows: [] }
  const contextObjects = contextRows.rows
    .map((row) => `- ${row.label} (${row.kind}) ${row.id}`)
    .join('\n')
  const userContent = `ORIGINAL CAPTURE
---
${text}
---${
    priorContext
      ? `\n\nEARLIER CAPTURES IN THIS THREAD (context only; do not re-extract them)\n${priorContext}`
      : ''
  }${
    contextObjects
      ? `\n\nTHE OWNER WAS LOOKING AT THESE OBJECTS WHILE CAPTURING (do not assume the capture is about them; if it clearly refers to one, you may use its id as an existing reference)\n${contextObjects}`
      : ''
  }`

  const attemptIdInput = options.attemptId
  const attempt = attemptIdInput
    ? await (async () => {
        const updated = await context.db
          .updateTable('interpretation_attempts')
          .set({
            status: 'running',
            started_at: sql`now()`,
            provider: provider?.name ?? null,
            model: provider?.model ?? null,
            error_code: null,
            error_message: null,
          })
          .where('id', '=', attemptIdInput)
          .where('status', 'in', ['pending', 'running'])
          .returning('id')
          .executeTakeFirst()
        if (!updated) throw new Error('Interpretation attempt is no longer available')
        return updated
      })()
    : await context.db
        .insertInto('interpretation_attempts')
        .values({
          source_revision_id: options.sourceRevisionId,
          status: 'running',
          provider: provider?.name ?? null,
          model: provider?.model ?? null,
          prompt_version: PROMPT_VERSION,
          started_at: sql`now()`,
          created_by: context.ownerEntityId,
        })
        .returning('id')
        .executeTakeFirstOrThrow()

  const fail = async (error: AiProviderError | Error): Promise<InterpretResult> => {
    const code = (error as { code?: string }).code ?? 'AI_INVALID_OUTPUT'
    const message = error.message
    await context.db
      .updateTable('interpretation_attempts')
      .set({
        status: 'failed',
        completed_at: sql`now()`,
        error_code: code,
        error_message: message.slice(0, 2_000),
      })
      .where('id', '=', attempt.id)
      .where('status', 'in', ['pending', 'running'])
      .execute()
    return {
      attemptId: attempt.id,
      proposalId: null,
      status: 'failed',
      requiresReview: true,
      reviewReasons: [message],
      error: { code, message },
    }
  }

  if (!provider) {
    return fail(new AiProviderError('AI_UNAVAILABLE', 'No local model provider is configured'))
  }
  if (!text.trim()) {
    return fail(new Error('The source has no text to interpret'))
  }
  if (text.length > 60_000) {
    return fail(
      new AiProviderError(
        'AI_INPUT_TOO_LARGE',
        `This capture has ${text.length.toLocaleString()} characters. Split it into smaller captures so one interpretation can be checked against its evidence.`,
      ),
    )
  }

  try {
    const extractionContext = await buildExtractionContext(context, text)
    if (metadata.recordedAt && typeof metadata.recordedAt === 'string') {
      const recorded = new Date(metadata.recordedAt)
      if (!Number.isNaN(recorded.getTime())) {
        extractionContext.now = recorded.toISOString()
        const tz =
          typeof metadata.timezone === 'string' ? metadata.timezone : extractionContext.timezone
        extractionContext.timezone = tz
        extractionContext.today = new Intl.DateTimeFormat('en-CA', {
          timeZone: tz,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(recorded)
      }
    }
    const system = systemPrompt(extractionContext)
    const messages: ChatMessage[] = [
      { role: 'system', content: system },
      { role: 'user', content: userContent },
    ]
    let extraction: ExtractionResult | null = null
    let lastError = ''
    for (let attemptNumber = 0; attemptNumber < 2 && !extraction; attemptNumber += 1) {
      if (options.signal?.aborted) {
        throw new AiProviderError('AI_CANCELLED', 'Interpretation was cancelled')
      }
      const response = await provider.chat({
        messages,
        temperature: 0.1,
        responseFormat: 'json',
        maxOutputTokens: 8_192,
        ...(options.signal ? { signal: options.signal } : {}),
      })
      if (response.toolCalls.length) {
        messages.push({
          role: 'assistant',
          content: response.content || null,
          tool_calls: response.toolCalls,
        })
        messages.push({
          role: 'user',
          content: 'Do not call tools. Return only the JSON extraction object.',
        })
        continue
      }
      try {
        extraction = parseExtraction(response.content)
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
        messages.push({ role: 'assistant', content: response.content })
        messages.push({
          role: 'user',
          content: `Your previous output was not valid according to the contract: ${lastError}. Return only corrected JSON.`,
        })
      }
    }
    if (!extraction) {
      throw new AiProviderError(
        'AI_INVALID_OUTPUT',
        `The model did not return a valid extraction: ${lastError}`,
      )
    }

    const meaningful =
      extraction.entities.length > 0 ||
      extraction.relations.length > 0 ||
      extraction.claims.length > 0 ||
      extraction.unresolved.length > 0 ||
      extraction.suggestedDefinitions.length > 0
    if (!meaningful) {
      await context.db
        .updateTable('interpretation_attempts')
        .set({
          status: 'completed',
          completed_at: sql`now()`,
          raw_output: JSON.stringify(extraction),
        })
        .where('id', '=', attempt.id)
        .where('status', '=', 'running')
        .execute()
      return {
        attemptId: attempt.id,
        proposalId: null,
        status: 'empty',
        requiresReview: false,
        reviewReasons: [],
      }
    }

    if (options.signal?.aborted) {
      throw new AiProviderError('AI_CANCELLED', 'Interpretation was cancelled')
    }
    if (options.attemptId) {
      const current = await context.db
        .selectFrom('interpretation_attempts')
        .select('status')
        .where('id', '=', options.attemptId)
        .executeTakeFirst()
      if (current?.status !== 'running') {
        throw new AiProviderError('AI_CANCELLED', 'Interpretation is no longer running')
      }
    }
    const { review, preview } = await reviewExtraction(context, text, extraction)
    void preview
    const auto = options.autoIntegrate ?? context.autoIntegrate
    const proposal = await context.db.transaction().execute(async (tx) => {
      const running = await sql<{ status: string }>`
        SELECT status FROM interpretation_attempts WHERE id = ${attempt.id} FOR UPDATE
      `.execute(tx)
      if (running.rows[0]?.status !== 'running') {
        throw new AiProviderError('AI_CANCELLED', 'Interpretation is no longer running')
      }
      const inserted = await tx
        .insertInto('proposals')
        .values({
          source_revision_id: options.sourceRevisionId,
          attempt_id: attempt.id,
          status: 'pending',
          extraction: JSON.stringify(extraction),
          diagnostics: JSON.stringify(review.diagnostics),
          review: JSON.stringify({
            requiresReview: review.requiresReview,
            reasons: review.reasons,
            ...(auto ? { autoApplying: true } : {}),
          }),
        })
        .returning('id')
        .executeTakeFirstOrThrow()
      for (const clarification of extraction.clarifications) {
        const duplicate = sourceRow.thread_id
          ? await tx
              .selectFrom('clarifications as c')
              .innerJoin('sources as s', 's.id', 'c.source_id')
              .select('c.id')
              .where('s.thread_id', '=', sourceRow.thread_id)
              .where('c.status', 'in', ['open', 'answered'])
              .where(sql<boolean>`lower(c.question) = lower(${clarification.question})`)
              .executeTakeFirst()
          : null
        if (duplicate) continue
        await tx
          .insertInto('clarifications')
          .values({
            source_id: sourceRow.source_id,
            source_revision_id: options.sourceRevisionId,
            proposal_id: inserted.id,
            question: clarification.question,
            rationale: clarification.rationale ?? null,
            candidates: JSON.stringify(clarification.candidates),
          })
          .execute()
      }
      await tx
        .updateTable('interpretation_attempts')
        .set({
          status: 'completed',
          completed_at: sql`now()`,
          proposal_id: inserted.id,
          raw_output: JSON.stringify(extraction),
        })
        .where('id', '=', attempt.id)
        .execute()
      return inserted
    })

    const stillRunning = await context.db
      .selectFrom('interpretation_attempts')
      .select('status')
      .where('id', '=', attempt.id)
      .executeTakeFirst()
    if (auto && !options.signal?.aborted && stillRunning?.status === 'completed') {
      const { integrateExtraction } = await import('./integrate')
      const { hasReviewableContent, remapReviewExtraction, splitSafeExtraction } = await import(
        './split'
      )
      try {
        if (!review.requiresReview) {
          const integrated = await integrateExtraction(context, {
            proposalId: proposal.id,
            sourceRevisionId: options.sourceRevisionId,
            extraction,
          })
          await context.db
            .updateTable('proposals')
            .set({ review: JSON.stringify({ requiresReview: false, reasons: [] }) })
            .where('id', '=', proposal.id)
            .execute()
          return {
            attemptId: attempt.id,
            proposalId: proposal.id,
            status: 'completed',
            requiresReview: false,
            reviewReasons: [],
            integration: {
              changesetId: integrated.changesetId,
              affectedObjects: integrated.affectedObjects,
              warnings: integrated.warnings,
            },
          }
        }

        const split = splitSafeExtraction(
          extraction,
          review.diagnostics,
          context.confidenceThreshold,
        )
        if (!split) {
          await context.db
            .updateTable('proposals')
            .set({
              review: JSON.stringify({
                requiresReview: review.requiresReview,
                reasons: review.reasons,
              }),
            })
            .where('id', '=', proposal.id)
            .execute()
          return {
            attemptId: attempt.id,
            proposalId: proposal.id,
            status: 'completed',
            requiresReview: true,
            reviewReasons: review.reasons,
          }
        }
        const integrated = await integrateExtraction(context, {
          proposalId: proposal.id,
          sourceRevisionId: options.sourceRevisionId,
          extraction: split.safe,
          finalize: false,
        })
        const remapped = remapReviewExtraction(
          split.review,
          new Map(Object.entries(integrated.resolvedEntities)),
        )
        const remaining = await reviewExtraction(context, text, remapped)
        const approved = !hasReviewableContent(remapped)
        await context.db
          .updateTable('proposals')
          .set({
            extraction: JSON.stringify(remapped),
            auto_integrated: JSON.stringify({
              changesetId: integrated.changesetId,
              entities: split.safe.entities.length,
              relations: split.safe.relations.length,
              claims: split.safe.claims.length,
            }),
            diagnostics: JSON.stringify(remaining.review.diagnostics),
            review: JSON.stringify({
              requiresReview: !approved,
              reasons: remaining.review.reasons,
            }),
            ...(approved
              ? {
                  status: 'approved',
                  reviewed_at: sql`now()`,
                  reviewed_by: context.ownerEntityId,
                  changeset_id: integrated.changesetId,
                }
              : {}),
          })
          .where('id', '=', proposal.id)
          .where('status', '=', 'pending')
          .execute()
        return {
          attemptId: attempt.id,
          proposalId: proposal.id,
          status: 'completed',
          requiresReview: !approved,
          reviewReasons: remaining.review.reasons,
          integration: {
            changesetId: integrated.changesetId,
            affectedObjects: integrated.affectedObjects,
            warnings: integrated.warnings,
          },
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        await context.db
          .updateTable('proposals')
          .set({
            diagnostics: JSON.stringify([
              ...review.diagnostics,
              { code: 'INTEGRATION_FAILED', message },
            ]),
            review: JSON.stringify({
              requiresReview: true,
              reasons: [...review.reasons, `Automatic integration failed: ${message}`],
            }),
          })
          .where('id', '=', proposal.id)
          .execute()
        return {
          attemptId: attempt.id,
          proposalId: proposal.id,
          status: 'completed',
          requiresReview: true,
          reviewReasons: [...review.reasons, `Automatic integration failed: ${message}`],
        }
      }
    }

    return {
      attemptId: attempt.id,
      proposalId: proposal.id,
      status: 'completed',
      requiresReview: review.requiresReview,
      reviewReasons: review.reasons,
    }
  } catch (error) {
    return fail(error instanceof Error ? error : new Error(String(error)))
  }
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
