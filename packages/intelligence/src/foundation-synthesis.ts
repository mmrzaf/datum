import type { ServiceContext } from '@datum/application'
import type {
  ExtractionRef,
  ExtractionResult,
  ExtractionValue,
  FoundationSynthesis,
} from '@datum/contracts'
import { sql } from 'kysely'
import { buildExtractionContext } from './context'
import { extractionOutputShape, extractionValueGuide, parseExtraction } from './extraction-prompt'
import { mergeDuplicateIdentities } from './foundation-identity'
import { type FoundationBriefView, mergeFoundationExtractions } from './foundation-plan'
import { withEvidenceSpans } from './foundation-segment'
import { errorMessage, parseJson, type RunRecord } from './foundation-store'
import { type AiProvider, AiProviderError, type ChatMessage, REPLY_TOKEN_LIMIT } from './provider'

/**
 * Whole-document synthesis is a second reading over the complete narrative. It
 * exists because a section reader can see local evidence but not the relation
 * between a person in section two and a project in section nine. The pass is
 * bounded and produces review material only; it never auto-applies.
 */
export const FOUNDATION_SYNTHESIS_CHARACTER_LIMIT = 120_000
const ENTITY_INDEX_LIMIT = 220
const EXISTING_FACT_LIMIT = 180
const SECTION_SUMMARY_LIMIT = 8_000

interface SegmentExtraction {
  ordinal: number
  extraction: ExtractionResult
}

async function loadSegmentExtractions(
  context: ServiceContext,
  runId: string,
): Promise<SegmentExtraction[]> {
  const rows = await sql<{ ordinal: number; extraction: unknown }>`
    SELECT seg.ordinal, p.extraction
      FROM proposals p
      JOIN ingestion_segments seg ON seg.proposal_id = p.id
     WHERE p.ingestion_run_id = ${runId}
       AND p.status IN ('pending', 'approved')
     ORDER BY seg.ordinal
  `.execute(context.db)
  return rows.rows
    .map((row) => {
      const extraction = parseJson<ExtractionResult>(row.extraction)
      return extraction ? { ordinal: row.ordinal, extraction } : null
    })
    .filter((item): item is SegmentExtraction => !!item)
}

function sectionOf(tempId: string): number | null {
  const match = /^s(\d+)_/.exec(tempId)
  return match?.[1] ? Number(match[1]) : null
}

function valueText(value: ExtractionValue, labels: ReadonlyMap<string, string>): string {
  switch (value.kind) {
    case 'text':
      return value.value
    case 'money':
      return `${value.amount} ${value.currency}`
    case 'rate':
      return `${value.amount} ${value.currency} per ${value.per}`
    case 'quantity':
      return `${value.amount} ${value.unit}`
    case 'duration':
      return `${value.amount} ${value.unit}`
    case 'boolean':
      return value.value ? 'yes' : 'no'
    case 'integer':
    case 'decimal':
      return String(value.value)
    case 'date':
    case 'instant':
      return value.value
    case 'reference':
    case 'tempReference':
      return labels.get(value.id) ?? value.id
    default:
      return JSON.stringify(value)
  }
}

function entityIndexText(extraction: ExtractionResult): string {
  if (!extraction.entities.length) return 'No entities were extracted from the sections.'
  return extraction.entities
    .slice(0, ENTITY_INDEX_LIMIT)
    .map((entity) => {
      const aliases = entity.aliases?.length ? ` | also ${entity.aliases.join(', ')}` : ''
      const section = sectionOf(entity.tempId)
      return `- ${entity.tempId} | ${entity.label}${aliases} | types=${entity.types.join(', ') || 'unclassified'}${section ? ` | section ${section}` : ''}`
    })
    .join('\n')
}

function existingFactsText(extraction: ExtractionResult): string {
  const labels = new Map<string, string>()
  for (const entity of extraction.entities) labels.set(entity.tempId, entity.label)
  labels.set('owner', 'Owner')
  const lines: string[] = []
  for (const relation of extraction.relations) {
    const roles = Object.entries(relation.roles)
      .map(([role, target]) => {
        if ('value' in target) return `${role}=${valueText(target.value, labels)}`
        if (target.kind === 'me') return `${role}=Owner`
        return `${role}=${labels.get(target.id) ?? target.id}`
      })
      .join(', ')
    const section = Object.values(relation.roles)
      .map((target) =>
        'value' in target ? null : target.kind === 'temp' ? sectionOf(target.id) : null,
      )
      .find((value): value is number => value !== null)
    lines.push(
      `- ${section ? `[section ${section}] ` : ''}${relation.type}: ${roles}${relation.validity?.kind === 'interval' ? ` (${relation.validity.from?.value ?? '?'} to ${relation.validity.to?.value ?? '?'})` : ''}`,
    )
    if (lines.length >= EXISTING_FACT_LIMIT) return lines.join('\n')
  }
  for (const claim of extraction.claims) {
    const subject =
      claim.subject.kind === 'temp'
        ? (labels.get(claim.subject.id) ?? claim.subject.id)
        : claim.subject.kind === 'me'
          ? 'Owner'
          : claim.subject.id
    const section = claim.subject.kind === 'temp' ? sectionOf(claim.subject.id) : null
    lines.push(
      `- ${section ? `[section ${section}] ` : ''}${subject} · ${claim.property}: ${valueText(claim.value, labels)}`,
    )
    if (lines.length >= EXISTING_FACT_LIMIT) break
  }
  return lines.length ? lines.join('\n') : 'No relations or claims were extracted yet.'
}

async function sectionSummaryText(
  context: ServiceContext,
  run: RunRecord,
): Promise<{ text: string; count: number }> {
  const rows = await context.db
    .selectFrom('ingestion_segments')
    .select(['ordinal', 'heading', 'summary'])
    .where('run_id', '=', run.id)
    .orderBy('ordinal')
    .execute()
  const lines: string[] = []
  let used = 0
  for (const row of rows) {
    const line = `${row.ordinal}. ${row.heading ?? 'Untitled'}${row.summary ? `: ${row.summary}` : ''}`
    if (used + line.length > SECTION_SUMMARY_LIMIT) break
    lines.push(line)
    used += line.length
  }
  return { text: lines.join('\n'), count: rows.length }
}

function synthesisSystemPrompt(input: {
  title: string
  brief: FoundationBriefView | null
  sections: string
  entities: string
  facts: string
  extractionContext: Awaited<ReturnType<typeof buildExtractionContext>>
  text: string
}): string {
  const context = input.extractionContext
  return `You are the whole-document reconciliation instrument of Datum, a private personal information system.
The narrative was already read in bounded sections. Each section reader saw its own text and a compact
summary of what came before, but it could not see the relation between a person, project, place or
commitment that appears in different sections.

Your task is to find only the material that the section reading could not connect:
- relations between entities that appear in different sections;
- identity connections and aliases across sections;
- chronology, changes of state and contradictions across sections;
- unresolved references that become clear elsewhere in the narrative.

You have the complete narrative, the section map, the section summaries, and an index of every entity
the sections extracted. The section readings already recorded the obvious local facts. Do not repeat
them. A small number of high-value cross-section connections is better than a restatement.

OUTPUT CONTRACT
Return exactly one JSON object. No markdown, no prose outside the object.
${extractionOutputShape()}
${extractionValueGuide()}

RULES
- Use a tempId from the entity index when referring to an existing section entity. The application
  will attach that entity to your relation or claim. Use a new camelCase tempId only for a genuinely
  new entity.
- Every relation and claim must carry at least one exact, verbatim quote from the complete narrative.
  Do not paraphrase, join distant phrases or quote a section summary.
- Do not repeat a relation or claim that already appears in ALREADY READ unless the narrative changes
  its validity, polarity or meaning. If it changes, record the change explicitly.
- Preserve time, basis, modality, polarity and uncertainty. A past relationship is not current; a
  plan is not an achievement; a report is not a fact.
- Do not turn co-occurrence into friendship, employment, ownership or causation.
- If a connection is plausible but not stated, put it in "unresolved" or omit it.
- This pass is review-only. It will not be applied automatically.
- Ask at most one clarification, and only for a consequential identity ambiguity.
- Keep the summary to a short description of the whole narrative and the connections you added.

NARRATIVE TITLE
${input.title}

DOCUMENT BRIEF
${input.brief ? `${input.brief.overview}\nThemes: ${input.brief.themes.join(', ')}\nPeople: ${input.brief.recurringPeople.join(', ')}` : 'No separate brief is available.'}

SECTION MAP AND SUMMARIES
${input.sections}

ENTITY INDEX FROM THE SECTION READINGS
${input.entities}

ALREADY READ (do not repeat; use only to find missing connections)
${input.facts}

OWNER AND CATALOG
Owner entity: ${context.ownerId} (${context.ownerLabel})
Timezone: ${context.timezone}
Locale: ${context.locale}
Base currency: ${context.baseCurrency}

${context.catalogText}

${context.candidateText}

COMPLETE NARRATIVE
---
${input.text}
---`
}

export async function synthesizeRun(
  context: ServiceContext,
  run: RunRecord,
  provider: AiProvider,
  signal: AbortSignal,
): Promise<{ extraction: ExtractionResult | null; info: FoundationSynthesis }> {
  const text = run.content_text ?? ''
  const sectionInfo = await sectionSummaryText(context, run)
  if (text.length > FOUNDATION_SYNTHESIS_CHARACTER_LIMIT) {
    return {
      extraction: null,
      info: {
        summary: `Whole-document synthesis was skipped because the narrative is ${text.length.toLocaleString()} characters, above the ${FOUNDATION_SYNTHESIS_CHARACTER_LIMIT.toLocaleString()} character synthesis budget. The section readings remain complete and reviewable.`,
        sections: sectionInfo.count,
        characters: text.length,
        truncated: true,
      },
    }
  }
  const inputs = await loadSegmentExtractions(context, run.id)
  if (!inputs.length) {
    return {
      extraction: null,
      info: {
        summary: 'No section extractions were available for a whole-document synthesis.',
        sections: sectionInfo.count,
        characters: text.length,
        truncated: false,
      },
    }
  }
  const merged = mergeFoundationExtractions(inputs)
  const identities = mergeDuplicateIdentities(merged.extraction)
  const extractionContext = await buildExtractionContext(
    context,
    provider,
    text,
    parseJson<Record<string, unknown>>(run.metadata) ?? {},
  )
  const brief = parseJson<FoundationBriefView>(run.brief)
  const system = synthesisSystemPrompt({
    title: run.title,
    brief,
    sections: sectionInfo.text,
    entities: entityIndexText(identities.extraction),
    facts: existingFactsText(identities.extraction),
    extractionContext,
    text,
  })
  const messages: ChatMessage[] = [
    { role: 'system', content: system },
    {
      role: 'user',
      content:
        'Read the complete narrative and return only the cross-section JSON extraction object.',
    },
  ]
  let lastError = ''
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (signal.aborted) throw new AiProviderError('AI_CANCELLED', 'Reading was cancelled')
    const response = await provider.chat({
      messages,
      temperature: 0.1,
      responseFormat: 'json',
      maxOutputTokens: REPLY_TOKEN_LIMIT,
      signal,
    })
    try {
      const parsed = parseExtraction(response.content)
      const injected = injectIndexedEntities(parsed, identities.extraction)
      return {
        extraction: withEvidenceSpans(injected, text, 0),
        info: {
          summary:
            parsed.summary.trim() ||
            `The whole-document pass connected material across ${inputs.length} sections.`,
          sections: inputs.length,
          characters: text.length,
          truncated: false,
        },
      }
    } catch (error) {
      lastError = errorMessage(error)
      messages.push({ role: 'assistant', content: response.content })
      messages.push({
        role: 'user',
        content: `Your previous output was not valid according to the contract: ${lastError}. Return only corrected JSON.`,
      })
    }
  }
  throw new AiProviderError(
    'AI_INVALID_OUTPUT',
    `The whole-document synthesis did not return a valid extraction: ${lastError}`,
  )
}

function refsOf(
  item: ExtractionResult['relations'][number] | ExtractionResult['claims'][number],
): ExtractionRef[] {
  const refs: ExtractionRef[] = []
  if ('subject' in item) refs.push(item.subject)
  if (item.assertedBy) refs.push(item.assertedBy)
  if (item.context) refs.push(item.context)
  if ('roles' in item) {
    for (const target of Object.values(item.roles)) if (!('value' in target)) refs.push(target)
  }
  return refs
}

function valuesOf(
  item: ExtractionResult['relations'][number] | ExtractionResult['claims'][number],
): ExtractionValue[] {
  const values: ExtractionValue[] = []
  if ('value' in item) values.push(item.value)
  if ('properties' in item) for (const property of item.properties) values.push(property.value)
  return values
}

/**
 * The synthesis prompt names the section entity index, but models occasionally
 * return a relation that references an indexed temp ID without repeating the
 * entity object. Attach those entities so the review and integration steps can
 * resolve every reference.
 */
function injectIndexedEntities(
  synthesis: ExtractionResult,
  merged: ExtractionResult,
): ExtractionResult {
  const indexed = new Map(merged.entities.map((entity) => [entity.tempId, entity]))
  const defined = new Set(synthesis.entities.map((entity) => entity.tempId))
  const added: ExtractionResult['entities'] = []
  const add = (id: string) => {
    if (defined.has(id)) return
    const entity = indexed.get(id)
    if (!entity) return
    defined.add(id)
    added.push({ ...entity, ...(entity.aliases ? { aliases: [...entity.aliases] } : {}) })
  }
  for (const relation of synthesis.relations) {
    for (const ref of refsOf(relation)) if (ref.kind === 'temp') add(ref.id)
    for (const value of valuesOf(relation)) {
      if (value.kind === 'tempReference') add(value.id)
    }
  }
  for (const claim of synthesis.claims) {
    for (const ref of refsOf(claim)) if (ref.kind === 'temp') add(ref.id)
    for (const value of valuesOf(claim)) {
      if (value.kind === 'tempReference') add(value.id)
    }
  }
  if (!added.length) return synthesis
  return { ...synthesis, entities: [...synthesis.entities, ...added] }
}
