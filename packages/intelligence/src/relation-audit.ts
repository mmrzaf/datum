import type { ServiceContext } from '@datum/application'
import type { ExtractionRef, ExtractionResult } from '@datum/contracts'
import { loadCatalog } from '@datum/database'
import type { ExtractionContext } from './context'
import { BASIS_GUIDE, extractionValueGuide, parseExtraction } from './extraction-prompt'
import { type AiProvider, REPLY_TOKEN_LIMIT } from './provider'

/**
 * A relation-only second pass. The first extraction is entity-led: it records
 * what things are and often leaves the connections between them as a
 * description or a vague `related_to`. This pass reads the same source again
 * with the entities already fixed, asks only for stated connections, and keeps
 * an explicit audit trail when the catalog has no type for one.
 */
export async function auditRelations(
  _context: ServiceContext,
  provider: AiProvider,
  input: {
    sourceText: string
    extraction: ExtractionResult
    extractionContext: ExtractionContext
    signal?: AbortSignal
  },
): Promise<ExtractionResult> {
  const prompt = relationAuditPrompt(input.sourceText, input.extraction, input.extractionContext)
  const catalog = await loadCatalog(_context.db)
  const knownRelationTypes = new Set(
    catalog.entries
      .filter((entry) => entry.kind === 'relation_type' && entry.status !== 'retired')
      .map((entry) => entry.key),
  )
  try {
    const response = await provider.chat({
      messages: [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ],
      temperature: 0.1,
      responseFormat: 'json',
      maxOutputTokens: REPLY_TOKEN_LIMIT,
      ...(input.signal ? { signal: input.signal } : {}),
    })
    if (response.toolCalls.length) {
      return {
        ...input.extraction,
        warnings: [
          ...input.extraction.warnings,
          'The relation audit returned a tool call instead of relations; no extra connections were added.',
        ],
      }
    }
    const audited = parseExtraction(response.content)
    return mergeAuditedRelations(input.extraction, audited, knownRelationTypes)
  } catch (error) {
    if (input.signal?.aborted) throw error
    return {
      ...input.extraction,
      warnings: [
        ...input.extraction.warnings,
        `The relation audit failed; the original extraction was kept. ${
          error instanceof Error ? error.message : String(error)
        }`,
      ],
    }
  }
}

export function relationAuditPrompt(
  sourceText: string,
  extraction: ExtractionResult,
  context: ExtractionContext,
): { system: string; user: string } {
  const system = `You are the relation auditor of Datum, a private personal information system.
You receive the original source and a candidate extraction. Your only job is to find connections
that the source states but the extraction missed, or left as a vague "related_to".

Return exactly one JSON object. No markdown, no prose outside the object.
{
  "relations": [
    {"type": "definition.key",
     "roles": {"roleKey": {"kind":"temp","id":"tempId"} | {"kind":"existing","id":"uuid"} | {"kind":"me"} | {"value": Value}},
     "properties": [{"property": "definition.key", "value": Value}],
     "basis": "observed|stated|reported|inferred|assumed|imported",
     "modality": "actual|possible|intended|desired|hypothetical|normative|counterfactual",
     "polarity": "positive|negative",
     "validity"?: {"kind":"atemporal"|"interval"|"unknown","from"?: DateValue,"to"?: DateValue},
     "assertedBy"?: Ref, "context"?: Ref, "confidence"?: number,
     "evidence": [{"quote": "exact words from the source", "relation": "supports|contradicts|qualifies"}]}
  ],
  "suggestedDefinitions": [
    {"key": "custom.classmate", "kind": "relation_type", "label": "Classmate",
     "description": string,
     "roles": [{"key": lowerCamelCase, "label": string, "accepts": ["core.person"]}],
     "rationale": string}
  ],
  "warnings": [string]
}

VALUES
${extractionValueGuide()}

RULES
${BASIS_GUIDE}
- Use only entities already present in the candidate extraction. Refer to them by their exact
  tempId, existing UUID, or {"kind":"me"}. Never invent a new entity.
- Every relation must have at least one exact quote from the source. A connection without a quote
  is not returned.
- Prefer an existing relation type, including its aliases, over a new type. The catalog below is
  authoritative. If no type fits a clearly stated connection, use a namespaced key such as
  "core.classmate" and include its complete definition in suggestedDefinitions (kind
  "relation_type", roles, and accepts). Do not create bare keys.
- Use core.related_to only when the source states a connection without saying what it is; say why
  in warnings. Use core.knows only when the source says that two people met or know each other and
  nothing more exact fits, never because the owner mentions or sees someone.
- Do not infer a relationship from co-occurrence alone. "X and Y were in the same room" is
  participation, not friendship, classmate, employment or ownership.
- Include historical and past connections with validity and modality. A past friendship is not
  necessarily current.
- Person–person: core.family, core.friendship, core.classmate, core.colleague, core.manager_of,
  core.partnership, core.knows.
- Person–organization: core.employment (with core.role_title), core.founder_of, core.ownership,
  core.membership, core.contribution.
- Person–institution/place: core.education, core.residence.
- Organization–organization: core.part_of, core.ownership, core.partnership.
- Project–organization: core.part_of, core.produced, core.depends_on.
- Organization or project–industry: core.operates_in.
- Do not repeat a relation that is already in the extraction. Do not retype an existing relation;
  only add a missing connection. The owner can edit an existing type directly.
- If the source states a person's role at an organization, use core.employment with the
  core.role_title property (for example "Chief Technology Officer"), not core.knows.
- If the source names a classmate, use core.classmate and include the institution when stated.
- Keep the audit honest: when the source is vague, return no relation and put the ambiguity in
  warnings.

CATALOG
${context.catalogText}

OWNER
${context.ownerId} | ${context.ownerLabel}`

  const user = `CANDIDATE EXTRACTION
---
${JSON.stringify(extraction)}
---

SOURCE
---
${sourceText}
---

Return only missing or vague connections, using the candidate extraction's exact references.`
  return { system, user }
}

function refKey(ref: ExtractionRef): string {
  if (ref.kind === 'me') return 'me'
  return `${ref.kind}:${ref.id}`
}

function relationRefs(relation: ExtractionResult['relations'][number]): ExtractionRef[] {
  return Object.values(relation.roles).flatMap((target) => ('value' in target ? [] : [target]))
}

function relationSignature(relation: ExtractionResult['relations'][number]): string {
  const pairs = Object.entries(relation.roles)
    .map(
      ([role, target]) =>
        [role, 'value' in target ? JSON.stringify(target.value) : refKey(target)] as const,
    )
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

function participantSet(relation: ExtractionResult['relations'][number]): string {
  return relationRefs(relation)
    .map(refKey)
    .sort((a, b) => a.localeCompare(b))
    .join('|')
}

const BASIS_RANK: Record<string, number> = {
  observed: 6,
  stated: 5,
  imported: 4,
  reported: 3,
  inferred: 2,
  assumed: 1,
}

export function strongerRelation(
  next: ExtractionResult['relations'][number],
  current: ExtractionResult['relations'][number],
): boolean {
  const nextRank = BASIS_RANK[next.basis] ?? 0
  const currentRank = BASIS_RANK[current.basis] ?? 0
  if (nextRank !== currentRank) return nextRank > currentRank
  return false
}

function mergeEvidence(
  current: ExtractionResult['relations'][number],
  next: ExtractionResult['relations'][number],
): ExtractionResult['relations'][number] {
  const seen = new Set(current.evidence.map((item) => `${item.quote}|${item.relation}`))
  const evidence = [...current.evidence]
  for (const item of next.evidence) {
    const key = `${item.quote}|${item.relation}`
    if (!seen.has(key)) {
      seen.add(key)
      evidence.push(item)
    }
  }
  return {
    ...current,
    ...(strongerRelation(next, current)
      ? {
          basis: next.basis,
          modality: next.modality,
          polarity: next.polarity,
          ...(next.validity ? { validity: next.validity } : {}),
        }
      : {}),
    evidence,
  }
}

/**
 * Merge the audit back into the first extraction. The audit is allowed to add
 * relations and relation-type suggestions, never entities or claims. Exact
 * duplicates are merged; a generic `related_to` is replaced when the audit
 * gives the same participants a specific type.
 */
export function mergeAuditedRelations(
  extraction: ExtractionResult,
  audit: ExtractionResult,
  knownRelationTypes: ReadonlySet<string>,
): ExtractionResult {
  const tempIds = new Set(extraction.entities.map((entity) => entity.tempId))
  const suggestedRelationTypes = new Set(
    audit.suggestedDefinitions
      .filter((suggestion) => suggestion.kind === 'relation_type')
      .map((suggestion) => suggestion.key),
  )
  const warnings = [...extraction.warnings, ...audit.warnings]
  const relations = [...extraction.relations]
  let changed = false

  for (const candidate of audit.relations) {
    const refs = relationRefs(candidate)
    if (refs.some((ref) => ref.kind === 'temp' && !tempIds.has(ref.id))) {
      warnings.push(
        `Dropped an audited ${candidate.type} relation because it referred to an entity that was not in the extraction.`,
      )
      continue
    }
    if (!candidate.evidence.length) {
      warnings.push(`Dropped an audited ${candidate.type} relation without a source quote.`)
      continue
    }
    if (!knownRelationTypes.has(candidate.type) && !suggestedRelationTypes.has(candidate.type)) {
      warnings.push(
        `Dropped an audited connection with unknown relation type ${candidate.type} and no suggested definition.`,
      )
      continue
    }
    // A type outside the catalog is kept when the audit supplied its definition;
    // the review then offers to create it instead of silently dropping the connection.
    if (
      candidate.type === 'core.related_to' &&
      relations.some(
        (relation) =>
          relation.type !== 'core.related_to' &&
          participantSet(relation) === participantSet(candidate),
      )
    ) {
      continue
    }
    const duplicateIndex = relations.findIndex(
      (relation) => relationSignature(relation) === relationSignature(candidate),
    )
    if (duplicateIndex >= 0) {
      const current = relations[duplicateIndex]
      if (!current) continue
      relations[duplicateIndex] = mergeEvidence(current, candidate)
      changed = true
      continue
    }
    if (candidate.type !== 'core.related_to') {
      const genericIndex = relations.findIndex(
        (relation) =>
          relation.type === 'core.related_to' &&
          participantSet(relation) === participantSet(candidate),
      )
      if (genericIndex >= 0) {
        relations.splice(genericIndex, 1)
        warnings.push(
          `Replaced a generic related_to link with ${candidate.type} for the same participants.`,
        )
      }
    }
    relations.push(candidate)
    changed = true
  }

  const suggestions = new Map(
    extraction.suggestedDefinitions.map((suggestion) => [suggestion.key, suggestion]),
  )
  for (const suggestion of audit.suggestedDefinitions) {
    if (!suggestions.has(suggestion.key)) suggestions.set(suggestion.key, suggestion)
  }

  if (!changed && suggestions.size === extraction.suggestedDefinitions.length) {
    return { ...extraction, warnings: [...new Set(warnings)] }
  }
  return {
    ...extraction,
    relations,
    suggestedDefinitions: [...suggestions.values()],
    warnings: [...new Set(warnings)],
  }
}
