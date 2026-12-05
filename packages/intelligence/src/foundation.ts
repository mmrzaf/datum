import {
  findConflicts,
  hashObject,
  loadCatalog,
  loadObjectSummaries,
  newId,
  type ServiceContext,
  valueContent,
} from '@datum/application'
import {
  type ClarificationView,
  canonicalJson,
  type ExtractionResult,
  extractionResultSchema,
  type FoundationBrief,
  type FoundationReconciliation,
  type FoundationRunDetail,
  type FoundationRunSummary,
  type FoundationStats,
  normalizeValidity,
  type ProposalSummary,
  type Value,
  valueSchema,
} from '@datum/contracts'
import { foldLabel, isSubtypeOf, locateQuote, mentionCandidates } from '@datum/kernel'
import { sql } from 'kysely'
import { buildExtractionContext } from './context.js'
import { parseExtractionResult, reviewExtraction } from './extraction.js'
import {
  batchFoundationExtraction,
  DEFAULT_FOUNDATION_SETTINGS,
  type FoundationBriefView,
  type FoundationSettings,
  foundationBriefPrompt,
  foundationBriefSchema,
  mergeFoundationExtractions,
  planFoundationSegments,
  structureBrief,
} from './foundation-plan.js'
import {
  type FoundationDirectoryEntry,
  foundationSegmentSystemPrompt,
  foundationSegmentUserPrompt,
} from './foundation-prompt.js'
import { integrateExtraction } from './integrate.js'
import { type AiProvider, AiProviderError, type ChatMessage } from './provider.js'
import { hasReviewableContent, remapReviewExtraction, splitSafeExtraction } from './split.js'

export const FOUNDATION_PROMPT_VERSION = 'datum-foundation-v1'
const FOUNDATION_SUMMARY_LIMIT = 160

interface RunRecord {
  id: string
  source_id: string
  source_revision_id: string
  previous_run_id: string | null
  generation: number
  title: string
  status: FoundationRunSummary['status']
  stage: FoundationRunSummary['stage']
  provider: string | null
  model: string | null
  prompt_version: string
  settings: unknown
  brief: unknown
  reconciliation: unknown
  stats: unknown
  error_code: string | null
  error_message: string | null
  created_at: Date
  updated_at: Date
  started_at: Date | null
  completed_at: Date | null
  cancelled_at: Date | null
  source_title: string
  source_excerpt: string | null
  thread_id: string | null
  source_created_at: Date
  content_text: string | null
  metadata: unknown
}

interface SegmentRecord {
  id: string
  run_id: string
  ordinal: number
  start_offset: number
  end_offset: number
  heading: string | null
  content_hash: string
  status: 'pending' | 'extracting' | 'extracted' | 'completed' | 'failed' | 'cancelled'
  attempt_id: string | null
  proposal_id: string | null
  summary: string | null
  error_code: string | null
  error_message: string | null
  started_at: Date | null
  completed_at: Date | null
}

interface ProposalRecord {
  id: string
  source_revision_id: string
  attempt_id: string | null
  status: 'pending' | 'approved' | 'rejected' | 'superseded'
  extraction: unknown
  diagnostics: unknown
  review: unknown
  auto_integrated: unknown
  ingestion_run_id: string | null
  created_at: Date
}

function parseJson<T>(value: unknown): T | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T
    } catch {
      return null
    }
  }
  return value as T
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorCode(error: unknown): string {
  return (error as { code?: string }).code ?? 'FOUNDATION_FAILED'
}

function settingsOf(value: unknown): FoundationSettings {
  const raw = parseJson<Partial<FoundationSettings>>(value) ?? {}
  return {
    segmentCharacters: Math.max(
      1_500,
      Math.min(
        12_000,
        Number(raw.segmentCharacters ?? DEFAULT_FOUNDATION_SETTINGS.segmentCharacters),
      ),
    ),
    maxSegments: Math.max(
      8,
      Math.min(500, Number(raw.maxSegments ?? DEFAULT_FOUNDATION_SETTINGS.maxSegments)),
    ),
    reviewOnly: raw.reviewOnly === true,
  }
}

function emptyStats(characters: number, segments: number): FoundationStats {
  return {
    characters,
    segments,
    completedSegments: 0,
    failedSegments: 0,
    entities: 0,
    relations: 0,
    claims: 0,
    autoApplied: { entities: 0, relations: 0, claims: 0 },
    review: { entities: 0, relations: 0, claims: 0 },
    unresolved: 0,
    questions: 0,
    suggestions: 0,
    timeRange: null,
  }
}

export async function loadFoundationRun(
  context: ServiceContext,
  runId: string,
): Promise<RunRecord | null> {
  const rows = await sql<RunRecord>`
    SELECT r.id, r.source_id, r.source_revision_id, r.previous_run_id, r.generation, r.title,
           r.status, r.stage, r.provider, r.model, r.prompt_version, r.settings, r.brief,
           r.reconciliation, r.stats, r.error_code, r.error_message, r.created_at, r.updated_at,
           r.started_at, r.completed_at, r.cancelled_at,
           s.title AS source_title, s.thread_id, s.created_at AS source_created_at,
           sr.content_text, sr.metadata,
           LEFT(regexp_replace(COALESCE(sr.content_text, ''), '\\s+', ' ', 'g'), 900) AS source_excerpt
      FROM ingestion_runs r
      JOIN sources s ON s.id = r.source_id
      JOIN source_revisions sr ON sr.id = r.source_revision_id
     WHERE r.id = ${runId}
  `.execute(context.db)
  return rows.rows[0] ?? null
}

export async function findFoundationRunBySource(
  context: ServiceContext,
  sourceRevisionId: string,
  generation?: number,
): Promise<RunRecord | null> {
  const rows = await sql<RunRecord>`
    SELECT r.id, r.source_id, r.source_revision_id, r.previous_run_id, r.generation, r.title,
           r.status, r.stage, r.provider, r.model, r.prompt_version, r.settings, r.brief,
           r.reconciliation, r.stats, r.error_code, r.error_message, r.created_at, r.updated_at,
           r.started_at, r.completed_at, r.cancelled_at,
           s.title AS source_title, s.thread_id, s.created_at AS source_created_at,
           sr.content_text, sr.metadata,
           LEFT(regexp_replace(COALESCE(sr.content_text, ''), '\\s+', ' ', 'g'), 900) AS source_excerpt
      FROM ingestion_runs r
      JOIN sources s ON s.id = r.source_id
      JOIN source_revisions sr ON sr.id = r.source_revision_id
     WHERE r.source_revision_id = ${sourceRevisionId}
       ${generation === undefined ? sql`` : sql`AND r.generation = ${generation}`}
     ORDER BY r.generation DESC
     LIMIT 1
  `.execute(context.db)
  return rows.rows[0] ?? null
}

export async function createFoundationRun(
  context: ServiceContext,
  options: {
    sourceId: string
    sourceRevisionId: string
    title?: string
    provider: AiProvider | null
    settings?: Partial<FoundationSettings>
    contextObjectIds?: string[]
    generation?: number
    previousRunId?: string
  },
): Promise<{ runId: string; segments: number }> {
  const source = await sql<{
    id: string
    title: string
    content_text: string | null
    thread_id: string | null
  }>`
    SELECT s.id, s.title, sr.content_text, s.thread_id
      FROM sources s
      JOIN source_revisions sr ON sr.source_id = s.id AND sr.revision = s.current_revision
     WHERE s.id = ${options.sourceId} AND sr.id = ${options.sourceRevisionId}
  `.execute(context.db)
  const row = source.rows[0]
  if (!row) {
    const error = new Error('The narrative source was not found')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  const text = row.content_text ?? ''
  if (!text.trim()) {
    const error = new Error('The narrative is empty')
    Object.assign(error, { code: 'VALIDATION' })
    throw error
  }
  const settings = {
    ...DEFAULT_FOUNDATION_SETTINGS,
    ...options.settings,
    contextObjectIds: options.contextObjectIds ?? [],
  }
  const plan = planFoundationSegments(text, settings)
  const generation =
    options.generation ??
    (
      await sql<{ generation: number }>`
        SELECT COALESCE(max(generation), 0) + 1 AS generation
          FROM ingestion_runs
         WHERE source_revision_id = ${options.sourceRevisionId}
      `.execute(context.db)
    ).rows[0]?.generation ??
    1
  const runId = newId()
  const initialStats = emptyStats(plan.characters, plan.segments.length)
  const status = options.provider ? 'queued' : 'waiting_model'
  await context.db.transaction().execute(async (tx) => {
    await tx
      .insertInto('ingestion_runs')
      .values({
        id: runId,
        source_id: options.sourceId,
        source_revision_id: options.sourceRevisionId,
        previous_run_id: options.previousRunId ?? null,
        generation,
        title: (options.title ?? row.title).slice(0, 300),
        status,
        stage: options.provider ? 'queued' : 'failed',
        provider: options.provider?.name ?? null,
        model: options.provider?.model ?? null,
        prompt_version: FOUNDATION_PROMPT_VERSION,
        settings: JSON.stringify(settings),
        stats: JSON.stringify(initialStats),
        ...(options.provider
          ? {}
          : {
              error_code: 'AI_UNAVAILABLE',
              error_message:
                'The narrative is stored. Configure a local model, then resume this reading.',
            }),
        created_by: context.ownerEntityId,
      })
      .execute()
    for (const segment of plan.segments) {
      await tx
        .insertInto('ingestion_segments')
        .values({
          run_id: runId,
          ordinal: segment.ordinal,
          start_offset: segment.start,
          end_offset: segment.end,
          heading: segment.heading,
          content_hash: segment.contentHash,
        })
        .execute()
    }
  })
  return { runId, segments: plan.segments.length }
}

async function saveBrief(
  context: ServiceContext,
  runId: string,
  brief: FoundationBriefView,
): Promise<void> {
  await context.db
    .updateTable('ingestion_runs')
    .set({ brief: JSON.stringify(brief), updated_at: sql`now()` })
    .where('id', '=', runId)
    .execute()
}

async function ensureBrief(
  context: ServiceContext,
  run: RunRecord,
  provider: AiProvider,
  signal: AbortSignal,
): Promise<FoundationBriefView> {
  const existing = parseJson<FoundationBriefView>(run.brief)
  if (existing?.overview) return existing
  const text = run.content_text ?? ''
  const plan = planFoundationSegments(text, settingsOf(run.settings))
  const prompt = foundationBriefPrompt(run.title, plan.outline)
  let brief: FoundationBriefView = structureBrief(run.title, plan)
  try {
    const response = await provider.chat({
      messages: [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ],
      temperature: 0.1,
      responseFormat: 'json',
      maxOutputTokens: 2_048,
      signal,
    })
    const parsed = foundationBriefSchema.parse(JSON.parse(stripFence(response.content)))
    brief = {
      overview: parsed.overview,
      eras: parsed.eras.map((era) => ({
        label: era.label,
        from: era.from ?? null,
        to: era.to ?? null,
        summary: era.summary,
      })),
      recurringPeople: parsed.recurringPeople,
      themes: parsed.themes,
      cautions: parsed.cautions,
      source: 'model',
    }
  } catch (error) {
    if (signal.aborted) throw error
    brief = {
      ...brief,
      cautions: [
        ...brief.cautions,
        'The document brief could not be generated by the model; this reading used the structural outline only.',
      ],
    }
  }
  await saveBrief(context, run.id, brief)
  return brief
}

function stripFence(content: string): string {
  const trimmed = content.trim()
  if (trimmed.startsWith('```')) {
    return trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```\s*$/i, '')
      .trim()
  }
  const first = trimmed.indexOf('{')
  const last = trimmed.lastIndexOf('}')
  return first >= 0 && last > first ? trimmed.slice(first, last + 1) : trimmed
}

async function extractSegment(
  provider: AiProvider,
  system: string,
  user: string,
  signal: AbortSignal,
): Promise<ExtractionResult> {
  const messages: ChatMessage[] = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
  let lastError = ''
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (signal.aborted) throw new AiProviderError('AI_CANCELLED', 'Reading was cancelled')
    const response = await provider.chat({
      messages,
      temperature: 0.1,
      responseFormat: 'json',
      maxOutputTokens: 8_192,
      signal,
    })
    if (response.toolCalls.length) {
      messages.push({
        role: 'assistant',
        content: response.content || null,
        tool_calls: response.toolCalls,
      })
      messages.push({
        role: 'user',
        content: 'Do not call tools. Return only the JSON extraction object for this segment.',
      })
      continue
    }
    try {
      return parseExtractionResult(response.content)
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
    `The model did not return a valid segment extraction: ${lastError}`,
  )
}

type SegmentEvidence = {
  quote: string
  relation: 'supports' | 'contradicts' | 'qualifies'
  start?: number | undefined
  end?: number | undefined
}

function withEvidenceSpans(
  extraction: ExtractionResult,
  segmentText: string,
  baseOffset: number,
): ExtractionResult {
  const add = <T extends { evidence: SegmentEvidence[] }>(item: T): T => ({
    ...item,
    evidence: item.evidence.map((entry) => {
      const located = locateQuote(segmentText, entry.quote)
      if (!located) {
        return { quote: entry.quote, relation: entry.relation }
      }
      return {
        quote: entry.quote,
        relation: entry.relation,
        start: baseOffset + located.start,
        end: baseOffset + located.end,
      }
    }),
  })
  return {
    ...extraction,
    claims: extraction.claims.map(add),
    relations: extraction.relations.map(add),
  }
}

async function loadDirectory(
  context: ServiceContext,
  runId: string,
  text: string,
): Promise<FoundationDirectoryEntry[]> {
  const rows = await context.db
    .selectFrom('ingestion_run_entities')
    .select(['entity_id', 'label', 'aliases', 'type_keys'])
    .where('run_id', '=', runId)
    .where(sql<boolean>`NOT EXISTS (
      SELECT 1 FROM identity_mappings m
       WHERE m.from_entity_id = ingestion_run_entities.entity_id
         AND m.reverted_at IS NULL
    )`)
    .orderBy('last_segment_ordinal', 'desc')
    .limit(600)
    .execute()
  const folded = foldLabel(text)
  const selected: FoundationDirectoryEntry[] = []
  for (const row of rows) {
    const labels = [row.label, ...row.aliases]
    const mentioned = labels.some(
      (label) => mentionCandidates(text, label) || folded.includes(foldLabel(label)),
    )
    if (!mentioned) continue
    selected.push({
      id: row.entity_id,
      label: row.label,
      aliases: row.aliases,
      typeLabels: row.type_keys.map((key) => key.replace(/^core\./, '').replaceAll('_', ' ')),
      description: null,
    })
    if (selected.length >= 24) break
  }
  return selected
}

async function loadPriorContext(
  context: ServiceContext,
  runId: string,
  ordinal: number,
): Promise<{ summaries: string[]; unresolved: string[]; lastHeading: string | null }> {
  const rows = await sql<{
    ordinal: number
    summary: string | null
    heading: string | null
    extraction: unknown
  }>`
    SELECT seg.ordinal, seg.summary, seg.heading, p.extraction
      FROM ingestion_segments seg
      LEFT JOIN proposals p ON p.id = seg.proposal_id
     WHERE seg.run_id = ${runId} AND seg.ordinal < ${ordinal} AND seg.status = 'completed'
     ORDER BY seg.ordinal DESC
     LIMIT 3
  `.execute(context.db)
  const summaries: string[] = []
  const unresolved: string[] = []
  for (const row of rows.rows) {
    if (row.summary) summaries.push(`${row.heading ? `${row.heading}: ` : ''}${row.summary}`)
    const extraction = parseJson<ExtractionResult>(row.extraction)
    for (const mention of extraction?.unresolved ?? []) {
      unresolved.push(`${mention.mention} — ${mention.reason}`)
    }
  }
  return {
    summaries: summaries.reverse(),
    unresolved: [...new Set(unresolved)].slice(0, 10),
    lastHeading: rows.rows[0]?.heading ?? null,
  }
}

async function markSegment(
  context: ServiceContext,
  segmentId: string,
  values: {
    status: SegmentRecord['status']
    proposalId?: string | null
    attemptId?: string | null
    summary?: string | null
    errorCode?: string | null
    errorMessage?: string | null
    started?: boolean
    completed?: boolean
  },
): Promise<void> {
  await context.db
    .updateTable('ingestion_segments')
    .set({
      status: values.status,
      ...(values.proposalId !== undefined ? { proposal_id: values.proposalId } : {}),
      ...(values.attemptId !== undefined ? { attempt_id: values.attemptId } : {}),
      ...(values.summary !== undefined ? { summary: values.summary?.slice(0, 2_000) ?? null } : {}),
      ...(values.errorCode !== undefined ? { error_code: values.errorCode } : {}),
      ...(values.errorMessage !== undefined
        ? { error_message: values.errorMessage?.slice(0, 2_000) ?? null }
        : {}),
      ...(values.started ? { started_at: sql`now()` } : {}),
      ...(values.completed ? { completed_at: sql`now()` } : {}),
      updated_at: sql`now()`,
    })
    .where('id', '=', segmentId)
    .execute()
}

async function registerRunEntities(
  context: ServiceContext,
  runId: string,
  ordinal: number,
  resolved: Record<string, string>,
): Promise<void> {
  const ids = [...new Set(Object.values(resolved))]
  if (!ids.length) return
  const rows = await sql<{
    id: string
    label: string
    aliases: string[]
    type_keys: string[]
  }>`
    SELECT e.id, vol.label,
           ARRAY(
             SELECT DISTINCT a.label FROM identity_aliases a
              WHERE a.entity_id = e.id ORDER BY a.label
           ) AS aliases,
           ARRAY(
             SELECT DISTINCT d.key
               FROM propositions p
               JOIN assertions ass ON ass.current_proposition_id = p.id
               JOIN assertion_revisions ar ON ar.assertion_id = ass.id AND ar.revision = ass.current_revision
               JOIN definitions d ON d.id = p.definition_id
              WHERE p.kind = 'classification' AND p.subject_id = e.id
                AND ar.status = 'accepted' AND ar.polarity = 'positive'
              ORDER BY d.key
           ) AS type_keys
      FROM entities e
      JOIN v_object_label vol ON vol.id = e.id
     WHERE e.id IN (${sql.join(
       ids.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
  `.execute(context.db)
  for (const row of rows.rows) {
    const existing = await context.db
      .selectFrom('ingestion_run_entities')
      .select(['aliases', 'type_keys', 'mentions', 'last_segment_ordinal'])
      .where('run_id', '=', runId)
      .where('entity_id', '=', row.id)
      .executeTakeFirst()
    const aliases = [...new Set([...(existing?.aliases ?? []), ...row.aliases])].sort()
    const typeKeys = [...new Set([...(existing?.type_keys ?? []), ...row.type_keys])].sort()
    await context.db
      .insertInto('ingestion_run_entities')
      .values({
        run_id: runId,
        entity_id: row.id,
        label: row.label,
        aliases,
        type_keys: typeKeys,
        first_segment_ordinal: ordinal,
        last_segment_ordinal: ordinal,
        mentions: 1,
      })
      .onConflict((conflict) =>
        conflict.columns(['run_id', 'entity_id']).doUpdateSet({
          label: row.label,
          aliases,
          type_keys: typeKeys,
          last_segment_ordinal: Math.max(existing?.last_segment_ordinal ?? 0, ordinal),
          mentions: (existing?.mentions ?? 0) + 1,
        }),
      )
      .execute()
  }
}

function reviewOf(value: unknown): { requiresReview: boolean; reasons: string[] } {
  const review = parseJson<{ requiresReview?: boolean; reasons?: string[] }>(value)
  return {
    requiresReview: review?.requiresReview ?? true,
    reasons: Array.isArray(review?.reasons) ? review.reasons : [],
  }
}

function autoOf(value: unknown): {
  entities?: number
  relations?: number
  claims?: number
  resolvedEntities?: Record<string, string>
} | null {
  return parseJson(value)
}

async function applySegmentProposal(
  context: ServiceContext,
  run: RunRecord,
  segment: SegmentRecord,
  segmentText: string,
  provider: AiProvider | null,
  signal: AbortSignal,
): Promise<string[]> {
  if (signal.aborted) throw new AiProviderError('AI_CANCELLED', 'Reading was cancelled')
  if (!segment.proposal_id) return []
  const rows = await context.db
    .selectFrom('proposals')
    .selectAll()
    .where('id', '=', segment.proposal_id)
    .execute()
  const proposal = rows[0] as ProposalRecord | undefined
  if (!proposal) throw new Error('The segment proposal disappeared')
  const settings = settingsOf(run.settings)
  if (proposal.status !== 'pending') {
    await markSegment(context, segment.id, {
      status: 'completed',
      summary: segment.summary,
      completed: true,
    })
    return []
  }
  if (settings.reviewOnly) {
    await markSegment(context, segment.id, {
      status: 'completed',
      summary: segment.summary,
      completed: true,
    })
    return []
  }
  if (!provider) {
    await markSegment(context, segment.id, {
      status: 'completed',
      summary: segment.summary,
      completed: true,
    })
    return []
  }
  const extraction = extractionResultSchema.parse(parseJson(proposal.extraction))
  const review = reviewOf(proposal.review)
  const diagnostics =
    parseJson<Array<{ code: string; message: string; item?: string }>>(proposal.diagnostics) ?? []
  const auto = autoOf(proposal.auto_integrated)
  if (auto) {
    if (auto.resolvedEntities) {
      await registerRunEntities(context, run.id, segment.ordinal, auto.resolvedEntities)
    }
    await markSegment(context, segment.id, {
      status: 'completed',
      summary: segment.summary,
      completed: true,
    })
    return []
  }
  if (!review.requiresReview) {
    const integrated = await integrateExtraction(context, {
      proposalId: proposal.id,
      sourceRevisionId: run.source_revision_id,
      extraction,
    })
    await context.db
      .updateTable('proposals')
      .set({
        review: JSON.stringify({ requiresReview: false, reasons: [] }),
        auto_integrated: JSON.stringify({
          changesetId: integrated.changesetId,
          entities: extraction.entities.length,
          relations: extraction.relations.length,
          claims: extraction.claims.length,
          resolvedEntities: integrated.resolvedEntities,
        }),
      })
      .where('id', '=', proposal.id)
      .execute()
    await registerRunEntities(context, run.id, segment.ordinal, integrated.resolvedEntities)
    await markSegment(context, segment.id, {
      status: 'completed',
      summary: segment.summary,
      completed: true,
    })
    return integrated.affectedObjects.map((object) => object.id)
  }
  const split = splitSafeExtraction(extraction, diagnostics, context.confidenceThreshold)
  if (!split) {
    await context.db
      .updateTable('proposals')
      .set({
        review: JSON.stringify({
          requiresReview: true,
          reasons: review.reasons,
        }),
      })
      .where('id', '=', proposal.id)
      .execute()
    await markSegment(context, segment.id, {
      status: 'completed',
      summary: segment.summary,
      completed: true,
    })
    return []
  }
  const integrated = await integrateExtraction(context, {
    proposalId: proposal.id,
    sourceRevisionId: run.source_revision_id,
    extraction: split.safe,
    finalize: false,
  })
  const remapped = remapReviewExtraction(
    split.review,
    new Map(Object.entries(integrated.resolvedEntities)),
  )
  const remaining = await reviewExtraction(context, segmentText, remapped)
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
        resolvedEntities: integrated.resolvedEntities,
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
  await registerRunEntities(context, run.id, segment.ordinal, integrated.resolvedEntities)
  await markSegment(context, segment.id, {
    status: 'completed',
    summary: segment.summary,
    completed: true,
  })
  return integrated.affectedObjects.map((object) => object.id)
}

async function processSegment(
  context: ServiceContext,
  run: RunRecord,
  inputSegment: SegmentRecord,
  sourcePoints: readonly string[],
  provider: AiProvider,
  signal: AbortSignal,
): Promise<string[]> {
  if (signal.aborted) throw new AiProviderError('AI_CANCELLED', 'Reading was cancelled')
  let segment = inputSegment
  const text = run.content_text ?? ''
  const segmentText = sourcePoints.slice(segment.start_offset, segment.end_offset).join('')
  if (!segmentText.trim()) {
    await markSegment(context, segment.id, {
      status: 'completed',
      summary: 'An empty section was skipped.',
      completed: true,
    })
    return []
  }
  if (!segment.proposal_id && segment.attempt_id) {
    const recovered = await context.db
      .selectFrom('proposals')
      .select('id')
      .where('attempt_id', '=', segment.attempt_id)
      .executeTakeFirst()
    if (recovered) {
      segment = { ...segment, proposal_id: recovered.id, status: 'extracted' }
      await markSegment(context, segment.id, {
        status: 'extracted',
        proposalId: recovered.id,
      })
    }
  }
  if (segment.proposal_id) {
    await markSegment(context, segment.id, {
      status: 'extracted',
      completed: false,
    })
    return applySegmentProposal(context, run, segment, segmentText, provider, signal)
  }

  const attempt = await context.db
    .insertInto('interpretation_attempts')
    .values({
      source_revision_id: run.source_revision_id,
      status: 'running',
      provider: provider.name,
      model: provider.model,
      prompt_version: FOUNDATION_PROMPT_VERSION,
      started_at: sql`now()`,
      created_by: context.ownerEntityId,
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  await markSegment(context, segment.id, {
    status: 'extracting',
    attemptId: attempt.id,
    started: true,
    errorCode: null,
    errorMessage: null,
  })
  try {
    const settings = settingsOf(run.settings)
    const brief =
      parseJson<FoundationBriefView>(run.brief) ??
      structureBrief(run.title, planFoundationSegments(text, settings))
    const extractionContext = await buildExtractionContext(context, segmentText)
    const metadata = parseJson<Record<string, unknown>>(run.metadata) ?? {}
    if (typeof metadata.recordedAt === 'string') {
      const recorded = new Date(metadata.recordedAt)
      if (!Number.isNaN(recorded.getTime())) {
        extractionContext.now = recorded.toISOString()
      }
    }
    const contextIds = Array.isArray(metadata.contextObjectIds)
      ? metadata.contextObjectIds.filter((id): id is string => typeof id === 'string')
      : []
    const contextRows = contextIds.length
      ? await sql<{ id: string; label: string; kind: string }>`
          SELECT o.id, vol.label, o.kind
            FROM objects o
            JOIN v_object_label vol ON vol.id = o.id
           WHERE o.id IN (${sql.join(
             contextIds.map((id) => sql`${id}::uuid`),
             sql`, `,
           )})
        `.execute(context.db)
      : { rows: [] }
    const directory = await loadDirectory(context, run.id, segmentText)
    const prior = await loadPriorContext(context, run.id, segment.ordinal)
    const following = await context.db
      .selectFrom('ingestion_segments')
      .select(['start_offset', 'end_offset'])
      .where('run_id', '=', run.id)
      .where('ordinal', '=', segment.ordinal + 1)
      .executeTakeFirst()
    const nextPreview = following
      ? sourcePoints
          .slice(
            following.start_offset,
            Math.min(following.end_offset, following.start_offset + 500),
          )
          .join('')
          .trim() || null
      : null
    const totalSegments = Number(
      (
        await context.db
          .selectFrom('ingestion_segments')
          .select(({ fn }) => fn.countAll<string>().as('count'))
          .where('run_id', '=', run.id)
          .executeTakeFirst()
      )?.count ?? String(segment.ordinal),
    )
    const system = foundationSegmentSystemPrompt({
      title: run.title,
      ordinal: segment.ordinal,
      total: totalSegments,
      heading: segment.heading,
      characterCount: segment.end_offset - segment.start_offset,
      brief,
      directory,
      prior,
      nextPreview,
      contextObjects: contextRows.rows,
      extractionContext,
    })
    const extraction = await prepareFoundationProposal(
      context,
      withEvidenceSpans(
        await extractSegment(provider, system, foundationSegmentUserPrompt(segmentText), signal),
        segmentText,
        segment.start_offset,
      ),
      {
        runId: run.id,
        sourceRevisionId: run.source_revision_id,
        segmentText,
        ordinal: segment.ordinal,
      },
    )
    const { review } = await reviewExtraction(context, segmentText, extraction)
    const meaningful =
      extraction.entities.length > 0 ||
      extraction.relations.length > 0 ||
      extraction.claims.length > 0 ||
      extraction.unresolved.length > 0 ||
      extraction.suggestedDefinitions.length > 0
    const inserted = await context.db
      .insertInto('proposals')
      .values({
        source_revision_id: run.source_revision_id,
        attempt_id: attempt.id,
        status: 'pending',
        extraction: JSON.stringify(extraction),
        diagnostics: JSON.stringify(review.diagnostics),
        review: JSON.stringify({
          requiresReview: review.requiresReview || !meaningful,
          reasons: review.reasons,
          ...(settings.reviewOnly ? {} : { autoApplying: true }),
        }),
        ingestion_run_id: run.id,
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    await context.db
      .updateTable('interpretation_attempts')
      .set({
        status: 'completed',
        completed_at: sql`now()`,
        proposal_id: inserted.id,
        raw_output: JSON.stringify(extraction),
      })
      .where('id', '=', attempt.id)
      .execute()
    await markSegment(context, segment.id, {
      status: 'extracted',
      proposalId: inserted.id,
      summary: extraction.summary || segmentText.slice(0, FOUNDATION_SUMMARY_LIMIT),
      completed: false,
    })
    const refreshed = await context.db
      .selectFrom('ingestion_segments')
      .selectAll()
      .where('id', '=', segment.id)
      .executeTakeFirst()
    if (!refreshed) return []
    return applySegmentProposal(
      context,
      run,
      refreshed as SegmentRecord,
      segmentText,
      provider,
      signal,
    )
  } catch (error) {
    const cancelled = signal.aborted || (error as { code?: string }).code === 'AI_CANCELLED'
    await context.db
      .updateTable('interpretation_attempts')
      .set({
        status: cancelled ? 'cancelled' : 'failed',
        completed_at: sql`now()`,
        error_code: errorCode(error),
        error_message: errorMessage(error).slice(0, 2_000),
      })
      .where('id', '=', attempt.id)
      .where('status', '=', 'running')
      .execute()
    await markSegment(context, segment.id, {
      status: cancelled ? 'cancelled' : 'failed',
      errorCode: errorCode(error),
      errorMessage: errorMessage(error),
      completed: true,
    })
    throw error
  }
}

export async function refreshFoundationRunStats(
  context: ServiceContext,
  runId: string,
): Promise<FoundationStats> {
  const runRows = await sql<{
    source_id: string
    source_revision_id: string
    stats: unknown
  }>`
    SELECT source_id, source_revision_id, stats
      FROM ingestion_runs
     WHERE id = ${runId}
  `.execute(context.db)
  const run = runRows.rows[0]
  if (!run) throw new Error('Foundation run not found')
  const segments = await context.db
    .selectFrom('ingestion_segments')
    .select(['status'])
    .where('run_id', '=', runId)
    .execute()
  const proposals = await context.db
    .selectFrom('proposals')
    .selectAll()
    .select(
      sql<boolean>`EXISTS (
        SELECT 1 FROM ingestion_segments seg WHERE seg.proposal_id = proposals.id
      )`.as('is_segment'),
    )
    .where('ingestion_run_id', '=', runId)
    .execute()
  let autoEntities = 0
  let autoRelations = 0
  let autoClaims = 0
  const consolidated = proposals.filter((proposal) => !proposal.is_segment)
  const pendingConsolidated = consolidated.filter((proposal) => proposal.status === 'pending')
  const approvedConsolidated = consolidated.filter((proposal) => proposal.status === 'approved')
  const reviewPool = consolidated.length
    ? pendingConsolidated
    : proposals.filter((proposal) => proposal.is_segment && proposal.status === 'pending')
  const recordedReviewPool = consolidated.length ? approvedConsolidated : []
  let reviewEntities = 0
  let reviewRelations = 0
  let reviewClaims = 0
  let recordedEntities = 0
  let recordedRelations = 0
  let recordedClaims = 0
  let unresolved = 0
  let suggestions = 0
  for (const proposal of proposals) {
    const auto = autoOf(proposal.auto_integrated)
    if (auto) {
      autoEntities += Number(auto.entities ?? 0)
      autoRelations += Number(auto.relations ?? 0)
      autoClaims += Number(auto.claims ?? 0)
    }
  }
  for (const proposal of reviewPool) {
    const extraction = parseJson<ExtractionResult>(proposal.extraction)
    if (!extraction) continue
    reviewEntities += extraction.entities.length
    reviewRelations += extraction.relations.length
    reviewClaims += extraction.claims.length
    unresolved += extraction.unresolved.length
    suggestions += extraction.suggestedDefinitions.length
  }
  for (const proposal of recordedReviewPool) {
    const extraction = parseJson<ExtractionResult>(proposal.extraction)
    if (!extraction) continue
    recordedEntities += extraction.entities.length
    recordedRelations += extraction.relations.length
    recordedClaims += extraction.claims.length
  }
  const registry = await context.db
    .selectFrom('ingestion_run_entities')
    .select(({ fn }) => fn.countAll<string>().as('count'))
    .where('run_id', '=', runId)
    .executeTakeFirst()
  const questions = await context.db
    .selectFrom('clarifications')
    .select(({ fn }) => fn.countAll<string>().as('count'))
    .where('ingestion_run_id', '=', runId)
    .where('status', '=', 'open')
    .executeTakeFirst()
  const rangeRows = await sql<{
    from_date: string | null
    to_date: string | null
    approximate: boolean | null
  }>`
    SELECT min(ar.valid_from_date)::text AS from_date,
           max(COALESCE(ar.valid_to_date, ar.valid_from_date))::text AS to_date,
           bool_or(ar.approximate) AS approximate
      FROM evidence e
      JOIN assertion_revisions ar ON ar.id = e.assertion_revision_id
     WHERE e.source_revision_id = ${run.source_revision_id}
  `.execute(context.db)
  const occurrenceRows = await sql<{
    from_date: string | null
    to_date: string | null
  }>`
    SELECT min(COALESCE(v.date_value::text, v.instant_value::date::text))::text AS from_date,
           max(COALESCE(v.date_value::text, v.instant_value::date::text))::text AS to_date
      FROM evidence e
      JOIN assertion_revisions ar ON ar.id = e.assertion_revision_id
      JOIN propositions p ON p.id = ar.proposition_id
      JOIN definitions d ON d.id = p.definition_id
      JOIN values v ON v.id = p.value_id
     WHERE e.source_revision_id = ${run.source_revision_id}
       AND d.key IN (
         'core.occurred_at', 'core.due', 'core.completed_at', 'core.target_date',
         'core.cancelled_at'
       )
  `.execute(context.db)
  const range = rangeRows.rows[0]
  const occurrence = occurrenceRows.rows[0]
  const fromDates = [range?.from_date, occurrence?.from_date].filter(
    (value): value is string => !!value,
  )
  const toDates = [range?.to_date, occurrence?.to_date].filter((value): value is string => !!value)
  const rangeFrom = fromDates.sort()[0] ?? null
  const rangeTo = toDates.sort().at(-1) ?? null
  const previousStats = parseJson<FoundationStats>(run.stats)
  const stats: FoundationStats = {
    characters: previousStats?.characters ?? 0,
    segments: segments.length,
    completedSegments: segments.filter((segment) => segment.status === 'completed').length,
    failedSegments: segments.filter((segment) => segment.status === 'failed').length,
    entities: Number(registry?.count ?? '0') + recordedEntities + reviewEntities,
    relations: autoRelations + recordedRelations + reviewRelations,
    claims: autoClaims + recordedClaims + reviewClaims,
    autoApplied: {
      entities: autoEntities,
      relations: autoRelations,
      claims: autoClaims,
    },
    review: {
      entities: reviewEntities,
      relations: reviewRelations,
      claims: reviewClaims,
    },
    unresolved,
    questions: Number(questions?.count ?? 0),
    suggestions,
    timeRange:
      rangeFrom || rangeTo
        ? {
            from: rangeFrom,
            to: rangeTo,
            approximate: range?.approximate ?? false,
          }
        : null,
  }
  await context.db
    .updateTable('ingestion_runs')
    .set({ stats: JSON.stringify(stats), updated_at: sql`now()` })
    .where('id', '=', runId)
    .execute()
  return stats
}

async function consolidateRun(
  context: ServiceContext,
  run: RunRecord,
): Promise<{
  proposals: number
  duplicateEntities: number
  duplicateClaims: number
  duplicateRelations: number
}> {
  const rows = await sql<{
    id: string
    extraction: unknown
    ordinal: number
  }>`
    SELECT p.id, p.extraction, seg.ordinal
      FROM proposals p
      JOIN ingestion_segments seg ON seg.proposal_id = p.id
     WHERE p.ingestion_run_id = ${run.id} AND p.status = 'pending'
     ORDER BY seg.ordinal
  `.execute(context.db)
  if (!rows.rows.length) {
    return { proposals: 0, duplicateEntities: 0, duplicateClaims: 0, duplicateRelations: 0 }
  }
  const inputs = rows.rows
    .map((row) => {
      const extraction = parseJson<ExtractionResult>(row.extraction)
      return extraction ? { ordinal: row.ordinal, extraction } : null
    })
    .filter((item): item is { ordinal: number; extraction: ExtractionResult } => !!item)
  if (!inputs.length) {
    return { proposals: 0, duplicateEntities: 0, duplicateClaims: 0, duplicateRelations: 0 }
  }
  const merged = mergeFoundationExtractions(inputs)
  const batches = batchFoundationExtraction(merged.extraction)
  const sourceText = run.content_text ?? ''
  const prepared: Array<{
    extraction: ExtractionResult
    diagnostics: unknown
    review: { requiresReview: boolean; reasons: string[] }
  }> = []
  for (const batch of batches) {
    if (!hasReviewableContent(batch)) continue
    const { review } = await reviewExtraction(context, sourceText, batch)
    prepared.push({
      extraction: batch,
      diagnostics: review.diagnostics,
      review: {
        requiresReview: true,
        reasons: review.reasons,
      },
    })
  }
  if (!prepared.length) {
    await context.db
      .updateTable('proposals')
      .set({
        status: 'superseded',
        reviewed_at: sql`now()`,
        reviewed_by: context.ownerEntityId,
        note: 'Consolidated into the narrative review',
      })
      .where(
        'id',
        'in',
        rows.rows.map((row) => row.id),
      )
      .where('status', '=', 'pending')
      .execute()
    return {
      proposals: 0,
      duplicateEntities: merged.duplicateEntities,
      duplicateClaims: merged.duplicateClaims,
      duplicateRelations: merged.duplicateRelations,
    }
  }
  await context.db.transaction().execute(async (tx) => {
    for (const [index, batch] of prepared.entries()) {
      await tx
        .insertInto('proposals')
        .values({
          source_revision_id: run.source_revision_id,
          attempt_id: null,
          status: 'pending',
          extraction: JSON.stringify(batch.extraction),
          diagnostics: JSON.stringify(batch.diagnostics),
          review: JSON.stringify(batch.review),
          note: `Consolidated from ${rows.rows.length} foundation reading segments${prepared.length > 1 ? ` · part ${index + 1} of ${prepared.length}` : ''}.`,
          ingestion_run_id: run.id,
        })
        .execute()
    }
    await sql`
      UPDATE proposals
         SET status = 'superseded',
             reviewed_at = now(),
             reviewed_by = ${context.ownerEntityId},
             note = COALESCE(note, 'Consolidated into the narrative review')
       WHERE id IN (${sql.join(
         rows.rows.map((row) => sql`${row.id}::uuid`),
         sql`, `,
       )})
         AND status = 'pending'
    `.execute(tx)
  })
  return {
    proposals: prepared.length,
    duplicateEntities: merged.duplicateEntities,
    duplicateClaims: merged.duplicateClaims,
    duplicateRelations: merged.duplicateRelations,
  }
}

async function reconcileRun(
  context: ServiceContext,
  run: RunRecord,
  duplicates: { duplicateClaims: number; duplicateRelations: number },
): Promise<FoundationReconciliation> {
  const entities = await context.db
    .selectFrom('ingestion_run_entities')
    .select(['entity_id', 'label', 'aliases', 'type_keys'])
    .where('run_id', '=', run.id)
    .orderBy('label')
    .execute()
  const groups = new Map<string, Set<string>>()
  for (const entity of entities) {
    for (const value of [entity.label, ...entity.aliases]) {
      const key = foldLabel(value)
      if (key.length < 2) continue
      const group = groups.get(key) ?? new Set<string>()
      group.add(entity.entity_id)
      groups.set(key, group)
    }
  }
  const seen = new Set<string>()
  const byId = new Map(entities.map((entity) => [entity.entity_id, entity]))
  const candidates: FoundationReconciliation['identityCandidates'] = []
  for (const [key, ids] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (ids.size < 2) continue
    const sorted = [...ids].sort()
    const signature = sorted.join(':')
    if (seen.has(signature)) continue
    seen.add(signature)
    const members = sorted
      .map((id) => byId.get(id))
      .filter((item): item is NonNullable<typeof item> => !!item)
    if (!members.length) continue
    candidates.push({
      label: members[0]?.label ?? key,
      reason:
        'The same name or alias appears on more than one imported identity. Datum kept them separate; confirm whether they are the same.',
      entities: members.map((member) => ({
        id: member.entity_id,
        label: member.label,
        typeLabels: member.type_keys.map((item) =>
          item.replace(/^core\./, '').replaceAll('_', ' '),
        ),
      })),
    })
    if (candidates.length >= 8) break
  }
  const allConflicts = await findConflicts(context)
  const conflicts = allConflicts.filter((group) =>
    group.claims.some((claim) =>
      claim.evidence.some((evidence) => evidence.sourceId === run.source_id),
    ),
  )
  for (const candidate of candidates.slice(0, 3)) {
    const question = `Are the “${candidate.label}” entries the same identity or different?`
    const existing = await context.db
      .selectFrom('clarifications')
      .select('id')
      .where('ingestion_run_id', '=', run.id)
      .where(sql<boolean>`lower(question) = lower(${question})`)
      .executeTakeFirst()
    if (existing) continue
    await context.db
      .insertInto('clarifications')
      .values({
        source_id: run.source_id,
        source_revision_id: run.source_revision_id,
        proposal_id: null,
        question,
        rationale: candidate.reason,
        candidates: JSON.stringify(['Same identity', 'Different identities', 'Not sure yet']),
        ingestion_run_id: run.id,
        status: 'open',
      })
      .execute()
  }
  const reconciliation: FoundationReconciliation = {
    identityCandidates: candidates,
    conflictCount: conflicts.length,
    duplicateClaims: duplicates.duplicateClaims,
    duplicateRelations: duplicates.duplicateRelations,
    notes: [
      candidates.length
        ? `${candidates.length} possible identity overlap(s) were kept separate rather than merged by name.`
        : 'No duplicate names required a separate identity decision.',
      conflicts.length
        ? `${conflicts.length} disagreement(s) are visible as conflicts rather than silently resolved.`
        : 'No accepted claims in this narrative conflict directly.',
    ],
  }
  await context.db
    .updateTable('ingestion_runs')
    .set({ reconciliation: JSON.stringify(reconciliation), updated_at: sql`now()` })
    .where('id', '=', run.id)
    .execute()
  return reconciliation
}

export interface FoundationRunOutcome {
  status: FoundationRunSummary['status']
  completed: boolean
  failed: boolean
  error?: { code: string; message: string }
}
/**
 * Read the whole narrative. Each segment is a durable checkpoint: completed
 * work survives cancellation, model failure and a server restart. There is no
 * periodic or autonomous activity; the job exists only for this requested run.
 */
export async function runFoundation(
  context: ServiceContext,
  options: {
    runId: string
    provider: AiProvider | null
    signal: AbortSignal
    onProgress?: (affectedObjectIds: string[]) => Promise<void>
  },
): Promise<FoundationRunOutcome> {
  let run = await loadFoundationRun(context, options.runId)
  if (!run) {
    const error = new Error('Foundation run not found')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  if (run.status === 'completed') return { status: 'completed', completed: true, failed: false }
  if (run.status === 'cancelled') return { status: 'cancelled', completed: false, failed: false }
  if (!options.provider) {
    await context.db
      .updateTable('ingestion_runs')
      .set({
        status: 'waiting_model',
        stage: 'failed',
        error_code: 'AI_UNAVAILABLE',
        error_message:
          'The narrative is stored. Configure a local model, then resume this reading.',
        updated_at: sql`now()`,
      })
      .where('id', '=', run.id)
      .execute()
    return {
      status: 'waiting_model',
      completed: false,
      failed: true,
      error: {
        code: 'AI_UNAVAILABLE',
        message: 'The narrative is stored. Configure a local model, then resume this reading.',
      },
    }
  }
  await context.db
    .updateTable('ingestion_runs')
    .set({
      status: 'running',
      stage: 'briefing',
      started_at: sql`coalesce(started_at, now())`,
      error_code: null,
      error_message: null,
      updated_at: sql`now()`,
    })
    .where('id', '=', run.id)
    .execute()
  run = (await loadFoundationRun(context, run.id)) ?? run
  try {
    await ensureBrief(context, run, options.provider, options.signal)
    run = (await loadFoundationRun(context, run.id)) ?? run
    await context.db
      .updateTable('ingestion_runs')
      .set({ stage: 'reading', updated_at: sql`now()` })
      .where('id', '=', run.id)
      .execute()
    let affected: string[] = []
    const sourcePoints = Array.from(run.content_text ?? '')
    for (;;) {
      const state = await context.db
        .selectFrom('ingestion_runs')
        .select(['status'])
        .where('id', '=', run.id)
        .executeTakeFirst()
      if (!state) throw new Error('Foundation run disappeared')
      if (state.status === 'cancelled' || options.signal.aborted) {
        await context.db
          .updateTable('ingestion_runs')
          .set({
            status: 'cancelled',
            stage: 'cancelled',
            cancelled_at: sql`coalesce(cancelled_at, now())`,
            updated_at: sql`now()`,
          })
          .where('id', '=', run.id)
          .where('status', 'not in', ['completed', 'cancelled'])
          .execute()
        return { status: 'cancelled', completed: false, failed: false }
      }
      const next = await context.db
        .selectFrom('ingestion_segments')
        .selectAll()
        .where('run_id', '=', run.id)
        .where('status', 'not in', ['completed'])
        .orderBy('ordinal')
        .executeTakeFirst()
      if (!next) break
      const segment = next as SegmentRecord
      const ids = await processSegment(
        context,
        run,
        segment,
        sourcePoints,
        options.provider,
        options.signal,
      )
      affected = [...new Set([...affected, ...ids])]
      await refreshFoundationRunStats(context, run.id)
      if (ids.length && options.onProgress) await options.onProgress(ids)
      if (options.signal.aborted) continue
    }
    await context.db
      .updateTable('ingestion_runs')
      .set({ stage: 'reconciling', updated_at: sql`now()` })
      .where('id', '=', run.id)
      .execute()
    const duplicates = await consolidateRun(context, run)
    await reconcileRun(context, run, duplicates)
    await refreshFoundationRunStats(context, run.id)
    await context.db
      .updateTable('ingestion_runs')
      .set({
        status: 'completed',
        stage: 'completed',
        completed_at: sql`now()`,
        error_code: null,
        error_message: null,
        updated_at: sql`now()`,
      })
      .where('id', '=', run.id)
      .execute()
    return { status: 'completed', completed: true, failed: false }
  } catch (error) {
    const cancelled = options.signal.aborted || errorCode(error) === 'AI_CANCELLED'
    if (cancelled) {
      await context.db
        .updateTable('ingestion_runs')
        .set({
          status: 'cancelled',
          stage: 'cancelled',
          cancelled_at: sql`coalesce(cancelled_at, now())`,
          updated_at: sql`now()`,
        })
        .where('id', '=', run.id)
        .where('status', 'not in', ['completed', 'cancelled'])
        .execute()
      return { status: 'cancelled', completed: false, failed: false }
    }
    const message = errorMessage(error).slice(0, 2_000)
    await context.db
      .updateTable('ingestion_runs')
      .set({
        status: 'failed',
        stage: 'failed',
        error_code: errorCode(error),
        error_message: message,
        updated_at: sql`now()`,
      })
      .where('id', '=', run.id)
      .execute()
    await refreshFoundationRunStats(context, run.id).catch(() => undefined)
    return {
      status: 'failed',
      completed: false,
      failed: true,
      error: { code: errorCode(error), message },
    }
  }
}

function summaryShot(run: RunRecord): FoundationStats {
  return parseJson<FoundationStats>(run.stats) ?? emptyStats(run.content_text?.length ?? 0, 0)
}

export async function foundationRunSummary(
  context: ServiceContext,
  run: RunRecord,
  segments?: Array<{ status: SegmentRecord['status'] }>,
): Promise<FoundationRunSummary> {
  const segmentRows =
    segments ??
    (await context.db
      .selectFrom('ingestion_segments')
      .select(['status'])
      .where('run_id', '=', run.id)
      .execute())
  const total = segmentRows.length
  const completed = segmentRows.filter((segment) => segment.status === 'completed').length
  const failed = segmentRows.filter((segment) => segment.status === 'failed').length
  return {
    id: run.id,
    sourceId: run.source_id,
    sourceTitle: run.source_title,
    sourceExcerpt: run.source_excerpt ?? '',
    threadId: run.thread_id,
    title: run.title,
    status: run.status,
    stage: run.stage,
    generation: run.generation,
    previousRunId: run.previous_run_id,
    provider: run.provider,
    model: run.model,
    createdAt: run.created_at.toISOString(),
    updatedAt: run.updated_at.toISOString(),
    startedAt: run.started_at?.toISOString() ?? null,
    completedAt: run.completed_at?.toISOString() ?? null,
    cancelledAt: run.cancelled_at?.toISOString() ?? null,
    progress: {
      total,
      completed,
      failed,
      percent: total ? Math.round((completed / total) * 100) : 0,
    },
    stats: summaryShot(run),
    error:
      run.error_code && run.error_message
        ? { code: run.error_code, message: run.error_message }
        : null,
  }
}

async function proposalSummariesForRun(
  context: ServiceContext,
  run: RunRecord,
): Promise<ProposalSummary[]> {
  const rows = await sql<{
    id: string
    status: 'pending' | 'approved' | 'rejected' | 'superseded'
    extraction: unknown
    review: unknown
    auto_integrated: unknown
    created_at: Date
    reviewed_at: Date | null
  }>`
    SELECT p.id, p.status, p.extraction, p.review, p.auto_integrated, p.created_at, p.reviewed_at
      FROM proposals p
     WHERE p.ingestion_run_id = ${run.id}
       AND NOT EXISTS (SELECT 1 FROM ingestion_segments seg WHERE seg.proposal_id = p.id)
     ORDER BY p.created_at
  `.execute(context.db)
  return rows.rows.map((row) => {
    const extraction = extractionResultSchema.parse(parseJson(row.extraction))
    const review = reviewOf(row.review)
    const auto = autoOf(row.auto_integrated)
    return {
      id: row.id,
      sourceId: run.source_id,
      sourceTitle: run.source_title,
      status: row.status,
      summary: extraction.summary,
      entityCount: extraction.entities.length,
      relationCount: extraction.relations.length,
      claimCount: extraction.claims.length,
      unresolvedCount: extraction.unresolved.length,
      requiresReview: review.requiresReview || row.status === 'pending',
      reviewReasons: review.reasons,
      createdAt: row.created_at.toISOString(),
      reviewedAt: row.reviewed_at?.toISOString() ?? null,
      ...(auto
        ? {
            autoApplied: {
              entities: Number(auto.entities ?? 0),
              relations: Number(auto.relations ?? 0),
              claims: Number(auto.claims ?? 0),
            },
          }
        : {}),
      ingestionRunId: run.id,
    }
  })
}

async function clarificationsForRun(
  context: ServiceContext,
  run: RunRecord,
): Promise<ClarificationView[]> {
  const rows = await sql<{
    id: string
    question: string
    rationale: string | null
    candidates: unknown
    status: 'open' | 'answered' | 'skipped' | 'superseded'
    answer: string | null
    answer_source_id: string | null
    created_at: Date
    answered_at: Date | null
  }>`
    SELECT c.id, c.question, c.rationale, c.candidates, c.status, c.answer, c.answer_source_id,
           c.created_at, c.answered_at
      FROM clarifications c
     WHERE c.ingestion_run_id = ${run.id}
     ORDER BY c.created_at
     LIMIT 40
  `.execute(context.db)
  const candidates = (value: unknown): string[] => {
    const parsed = parseJson<unknown>(value)
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : []
  }
  return rows.rows.map((row) => ({
    id: row.id,
    sourceId: run.source_id,
    sourceTitle: run.source_title,
    sourceExcerpt: run.source_excerpt ?? '',
    question: row.question,
    rationale: row.rationale,
    candidates: candidates(row.candidates),
    status: row.status,
    answer: row.answer,
    answerSourceId: row.answer_source_id,
    createdAt: row.created_at.toISOString(),
    answeredAt: row.answered_at?.toISOString() ?? null,
  }))
}

async function importedEntitiesForRun(
  context: ServiceContext,
  run: RunRecord,
): Promise<FoundationRunDetail['importedEntities']> {
  const rows = await sql<{ id: string }>`
    SELECT DISTINCT (obj->>'id')::uuid AS id
      FROM changesets cs
      JOIN proposals p ON p.id = (cs.metadata->>'proposalId')::uuid
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(cs.result->'affectedObjects', '[]'::jsonb)) obj
     WHERE p.ingestion_run_id = ${run.id}
       AND obj->>'kind' = 'entity'
     UNION
    SELECT entity_id AS id FROM ingestion_run_entities WHERE run_id = ${run.id}
  `.execute(context.db)
  const summaries = await loadObjectSummaries(
    context.db,
    rows.rows.map((row) => row.id),
  )
  return [...summaries.values()].slice(0, 80)
}

export async function foundationRunDetail(
  context: ServiceContext,
  run: RunRecord,
): Promise<FoundationRunDetail> {
  const segments = await context.db
    .selectFrom('ingestion_segments')
    .selectAll()
    .where('run_id', '=', run.id)
    .orderBy('ordinal')
    .execute()
  const summary = await foundationRunSummary(
    context,
    run,
    segments.map((segment) => ({ status: segment.status })),
  )
  const [proposals, clarifications, importedEntities] = await Promise.all([
    proposalSummariesForRun(context, run),
    clarificationsForRun(context, run),
    importedEntitiesForRun(context, run),
  ])
  return {
    ...summary,
    brief: parseJson<FoundationBrief>(run.brief),
    reconciliation: parseJson<FoundationReconciliation>(run.reconciliation),
    segments: segments.map((segment) => ({
      id: segment.id,
      ordinal: segment.ordinal,
      heading: segment.heading,
      start: segment.start_offset,
      end: segment.end_offset,
      characters: segment.end_offset - segment.start_offset,
      status: segment.status,
      summary: segment.summary,
      error:
        segment.error_code && segment.error_message
          ? { code: segment.error_code, message: segment.error_message }
          : null,
      startedAt: segment.started_at?.toISOString() ?? null,
      completedAt: segment.completed_at?.toISOString() ?? null,
    })),
    proposals,
    clarifications,
    importedEntities,
  }
}

export async function listFoundationRuns(
  context: ServiceContext,
  limit = 30,
): Promise<FoundationRunSummary[]> {
  const rows = await sql<{ id: string }>`
    SELECT id FROM ingestion_runs
     ORDER BY created_at DESC
     LIMIT ${Math.max(1, Math.min(60, limit))}
  `.execute(context.db)
  const summaries: FoundationRunSummary[] = []
  for (const row of rows.rows) {
    const run = await loadFoundationRun(context, row.id)
    if (run) summaries.push(await foundationRunSummary(context, run))
  }
  return summaries
}

interface IdentityProfile {
  id: string
  label: string
  aliases: string[]
  typeKeys: string[]
  firstOrdinal: number
  lastOrdinal: number
  mentions: number
  associations: Map<string, Set<string>>
}

interface IdentityScore {
  score: number
  associationMatches: number
  continuity: boolean
  aliasMatch: boolean
  quoteValid: boolean
  reasons: string[]
}

function foldedSet(values: Iterable<string>): Set<string> {
  return new Set([...values].map((value) => foldLabel(value)).filter((value) => value.length >= 2))
}

function intersectionSize(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let count = 0
  for (const value of a) if (b.has(value)) count += 1
  return count
}

/**
 * Associations visible in the current section, keyed by relation role (or a
 * reference-valued property). They are candidate evidence, never proof on
 * their own: the same person can change employer, and two people can share one.
 */
function extractionAssociations(
  tempId: string,
  extraction: ExtractionResult,
  labelsById: ReadonlyMap<string, string>,
): Map<string, Set<string>> {
  const output = new Map<string, Set<string>>()
  const add = (key: string, label: string | undefined) => {
    if (!label) return
    const values = output.get(key) ?? new Set<string>()
    values.add(foldLabel(label))
    output.set(key, values)
  }
  const labelOf = (
    term: ExtractionResult['relations'][number]['roles'][string],
  ): string | undefined => {
    if ('value' in term) return undefined
    if (term.kind === 'me') return 'owner'
    return labelsById.get(term.id)
  }
  for (const relation of extraction.relations) {
    const entries = Object.entries(relation.roles)
    const participating = entries.filter(
      ([, term]) => !('value' in term) && term.kind === 'temp' && term.id === tempId,
    )
    if (!participating.length) continue
    for (const [roleKey] of participating) {
      for (const [otherRole, term] of entries) {
        if (otherRole === roleKey) continue
        const label = labelOf(term)
        if (label) add(`${relation.type}:${roleKey}`, label)
      }
    }
  }
  for (const claim of extraction.claims) {
    if (claim.subject.kind !== 'temp' || claim.subject.id !== tempId) continue
    const value = claim.value
    if (value.kind === 'tempReference') add(`${claim.property}:value`, labelsById.get(value.id))
    else if (value.kind === 'reference') add(`${claim.property}:value`, labelsById.get(value.id))
  }
  return output
}

function identityScore(
  profile: IdentityProfile,
  entity: ExtractionResult['entities'][number],
  extraction: ExtractionResult,
  labelsById: ReadonlyMap<string, string>,
  ordinal: number,
  segmentText: string,
  compatible: boolean,
): IdentityScore {
  const reasons: string[] = []
  if (!compatible) {
    return {
      score: -1,
      associationMatches: 0,
      continuity: false,
      aliasMatch: false,
      quoteValid: false,
      reasons: ['incompatible type'],
    }
  }
  let score = 0
  const entityTypes = new Set(entity.types)
  const profileTypes = new Set(profile.typeKeys)
  if (entityTypes.size && profileTypes.size) {
    score += 1
    reasons.push('compatible type')
  }
  const nameKeys = foldedSet([entity.label, ...(entity.aliases ?? [])])
  const aliasMatch = profile.aliases.some((alias) => nameKeys.has(foldLabel(alias)))
  if (aliasMatch) {
    score += 1
    reasons.push('established alias')
  }
  const continuity = profile.lastOrdinal === ordinal - 1 && profile.firstOrdinal < ordinal
  if (continuity) {
    score += 1
    reasons.push('mentioned in the previous section')
  }
  const extractionKeys = extractionAssociations(entity.tempId, extraction, labelsById)
  let associationMatches = 0
  const identifying = /^core\.(family|friendship|employment|education|residence):/
  for (const [key, labels] of extractionKeys) {
    const established = profile.associations.get(key)
    if (!established) continue
    const shared = [...labels].filter((label) => established.has(label))
    if (!shared.length) {
      if (identifying.test(key) && established.size > 0 && labels.size > 0) {
        return {
          score: -1,
          associationMatches,
          continuity,
          aliasMatch,
          quoteValid: false,
          reasons: [
            `conflicting ${key.replaceAll('_', ' ')}: established ${[...established].join(', ')} but this section says ${[...labels].join(', ')}`,
          ],
        }
      }
      continue
    }
    associationMatches += 1
    score += 2
    reasons.push(`shares ${key.replaceAll('_', ' ')} (${shared.join(', ')})`)
  }
  const quote = entity.identityEvidence?.trim()
  const quoteValid = !!(
    quote &&
    segmentText &&
    (locateQuote(segmentText, quote) || foldLabel(segmentText).includes(foldLabel(quote))) &&
    [...nameKeys].some((name) => foldLabel(quote).includes(name))
  )
  if (quoteValid) {
    score += 1
    reasons.push('quoted reference')
    const quoteFolded = foldLabel(quote)
    const mentionsAssociation = [...profile.associations.values()].some((labels) =>
      [...labels].some((label) => label.length >= 3 && quoteFolded.includes(label)),
    )
    if (mentionsAssociation) {
      score += 1
      reasons.push('quote names a distinguishing association')
    }
  }
  return {
    score,
    associationMatches,
    continuity,
    aliasMatch,
    quoteValid,
    reasons,
  }
}

/**
 * Map extracted entities to identities already established by this narrative or
 * an earlier reading of the same source. A name and compatible type only
 * discover candidates. Reuse requires corroborating context (a shared role,
 * relationship, alias or explicit reference) and unique support; otherwise the
 * entity stays separate and reconciliation can ask the owner.
 */
export async function prepareFoundationProposal(
  context: ServiceContext,
  extraction: ExtractionResult,
  options: {
    runId?: string
    sourceRevisionId?: string
    segmentText?: string
    ordinal?: number
  } = {},
): Promise<ExtractionResult> {
  const catalog = await loadCatalog(context.db)
  const mapped = new Map<string, string>()
  const allowedIds = new Set<string>()
  if (options.runId) {
    const rows = await context.db
      .selectFrom('ingestion_run_entities')
      .select('entity_id')
      .where('run_id', '=', options.runId)
      .execute()
    for (const row of rows) allowedIds.add(row.entity_id)
  }
  if (options.sourceRevisionId) {
    const rows = await sql<{ entity_id: string }>`
      SELECT DISTINCT ire.entity_id
        FROM ingestion_run_entities ire
        JOIN ingestion_runs ir ON ir.id = ire.run_id
       WHERE ir.source_revision_id = ${options.sourceRevisionId}
    `.execute(context.db)
    for (const row of rows.rows) allowedIds.add(row.entity_id)
  }
  const candidates = allowedIds.size
    ? await sql<{
        id: string
        label: string
        aliases: string[]
        type_keys: string[]
      }>`
        SELECT e.id, vol.label,
               ARRAY(
                 SELECT DISTINCT a.label FROM identity_aliases a
                  WHERE a.entity_id = e.id ORDER BY a.label
               ) AS aliases,
               ARRAY(
                 SELECT DISTINCT d.key
                   FROM propositions p
                   JOIN assertions ass ON ass.current_proposition_id = p.id
                   JOIN assertion_revisions ar ON ar.assertion_id = ass.id AND ar.revision = ass.current_revision
                   JOIN definitions d ON d.id = p.definition_id
                  WHERE p.kind = 'classification' AND p.subject_id = e.id
                    AND ar.status = 'accepted' AND ar.polarity = 'positive'
                  ORDER BY d.key
               ) AS type_keys
          FROM entities e
          JOIN v_object_label vol ON vol.id = e.id
         WHERE e.id IN (${sql.join(
           [...allowedIds].map((id) => sql`${id}::uuid`),
           sql`, `,
         )})
           AND NOT EXISTS (
             SELECT 1 FROM identity_mappings m
              WHERE m.from_entity_id = e.id AND m.reverted_at IS NULL
           )
      `.execute(context.db)
    : { rows: [] }

  const profiles = new Map<string, IdentityProfile>()
  for (const candidate of candidates.rows) {
    profiles.set(candidate.id, {
      id: candidate.id,
      label: candidate.label,
      aliases: candidate.aliases,
      typeKeys: candidate.type_keys,
      firstOrdinal: 0,
      lastOrdinal: -1,
      mentions: 0,
      associations: new Map(),
    })
  }
  if (options.runId && profiles.size) {
    const ordinals = await context.db
      .selectFrom('ingestion_run_entities')
      .select(['entity_id', 'first_segment_ordinal', 'last_segment_ordinal', 'mentions'])
      .where('run_id', '=', options.runId)
      .execute()
    for (const row of ordinals) {
      const profile = profiles.get(row.entity_id)
      if (!profile) continue
      profile.firstOrdinal = row.first_segment_ordinal
      profile.lastOrdinal = row.last_segment_ordinal
      profile.mentions = row.mentions
    }
  }
  if (profiles.size) {
    const ids = [...profiles.keys()]
    const associationRows = await sql<{
      entity_id: string
      association: string
      other_label: string
    }>`
      SELECT rp.object_id AS entity_id,
             d.key || ':' || rp.role_key AS association,
             ov.label AS other_label
        FROM relation_participants rp
        JOIN relation_revisions rr ON rr.id = rp.relation_revision_id
        JOIN relations r ON r.id = rr.relation_id AND rr.revision = r.current_revision
        JOIN definitions d ON d.id = rr.definition_id
        JOIN relation_participants op
          ON op.relation_revision_id = rr.id AND op.id <> rp.id AND op.object_id IS NOT NULL
        JOIN v_object_label ov ON ov.id = op.object_id
       WHERE rp.object_id IN (${sql.join(
         ids.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
    `.execute(context.db)
    const referenceRows = await sql<{
      entity_id: string
      association: string
      other_label: string
    }>`
      SELECT p.subject_id AS entity_id,
             d.key || ':value' AS association,
             ov.label AS other_label
        FROM propositions p
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
        JOIN definitions d ON d.id = p.definition_id
        JOIN values v ON v.id = p.value_id AND v.kind = 'reference'
        JOIN v_object_label ov ON ov.id = v.reference_id
       WHERE p.kind = 'property' AND p.subject_id IN (${sql.join(
         ids.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
         AND ar.status = 'accepted' AND ar.polarity = 'positive'
    `.execute(context.db)
    for (const row of [...associationRows.rows, ...referenceRows.rows]) {
      const profile = profiles.get(row.entity_id)
      if (!profile) continue
      const folded = foldLabel(row.other_label)
      if (!folded || folded === foldLabel(profile.label)) continue
      const values = profile.associations.get(row.association) ?? new Set<string>()
      values.add(folded)
      profile.associations.set(row.association, values)
    }
  }

  const labelsById = new Map<string, string>()
  for (const profile of profiles.values()) labelsById.set(profile.id, profile.label)
  for (const entity of extraction.entities) labelsById.set(entity.tempId, entity.label)
  labelsById.set(context.ownerEntityId, 'owner')

  const compatibleTypes = (entityTypes: string[], candidateTypes: string[]): boolean => {
    if (!entityTypes.length || !candidateTypes.length) return true
    return entityTypes.some((type) =>
      candidateTypes.some(
        (existing) =>
          existing === type ||
          isSubtypeOf(type, existing, catalog.kernel) ||
          isSubtypeOf(existing, type, catalog.kernel),
      ),
    )
  }

  const decide = (
    entity: ExtractionResult['entities'][number],
  ): { id: string; reasons: string[] } | null => {
    const nameKeys = foldedSet([entity.label, ...(entity.aliases ?? [])])
    const candidatesForName = [...profiles.values()].filter((profile) => {
      const keys = foldedSet([profile.label, ...profile.aliases])
      return intersectionSize(nameKeys, keys) > 0
    })
    const pool = entity.existingId
      ? candidatesForName.filter((profile) => profile.id === entity.existingId)
      : candidatesForName
    if (!pool.length) return null
    const score = (profile: IdentityProfile) => ({
      profile,
      score: identityScore(
        profile,
        entity,
        extraction,
        labelsById,
        options.ordinal ?? 0,
        options.segmentText ?? '',
        compatibleTypes(entity.types, profile.typeKeys),
      ),
    })
    const allScored = candidatesForName
      .map(score)
      .filter((entry) => entry.score.score >= 0)
      .sort((a, b) => b.score.score - a.score.score)
    const scored = entity.existingId
      ? allScored.filter((entry) => entry.profile.id === entity.existingId)
      : allScored
    if (!scored.length) return null
    const best = scored[0]
    if (!best || best.score.score < 2) return null
    const competitor = allScored.find((entry) => entry.profile.id !== best.profile.id)
    if (competitor && competitor.score.score > best.score.score) return null
    const second = scored[1]
    if (second && second.score.score >= best.score.score) return null
    if (second && second.score.score >= 2 && best.score.score - second.score.score < 2) {
      return null
    }
    return { id: best.profile.id, reasons: best.score.reasons }
  }

  const entities = extraction.entities.map((entity) => {
    const decision = options.segmentText ? decide(entity) : null
    const scoped = Boolean(options.runId || options.sourceRevisionId)
    const allowed =
      entity.existingId && (!scoped || allowedIds.has(entity.existingId))
        ? entity.existingId
        : undefined
    const existingId = options.segmentText ? decision?.id : allowed
    if (!existingId) {
      if (entity.existingId || entity.identityEvidence || entity.identityReason) {
        const {
          existingId: _existing,
          identityEvidence: _evidence,
          identityReason: _reason,
          ...rest
        } = entity
        return rest
      }
      return entity
    }
    mapped.set(entity.tempId, existingId)
    const profile = profiles.get(existingId)
    return {
      ...entity,
      existingId,
      ...(entity.identityEvidence && decision
        ? {}
        : {
            identityReason:
              decision?.reasons.length && profile
                ? `Linked to ${profile.label}: ${decision.reasons.join('; ')}`
                : entity.identityReason,
          }),
    }
  })
  const subjectOf = (ref: ExtractionResult['claims'][number]['subject']): string | null => {
    if (ref.kind === 'me') return context.ownerEntityId
    if (ref.kind === 'existing') return ref.id
    return mapped.get(ref.id) ?? null
  }
  const resolvedValue = (value: ExtractionResult['claims'][number]['value']): Value | null => {
    if (value.kind !== 'tempReference') return value
    return mapped.has(value.id) ? { kind: 'reference', id: mapped.get(value.id) as string } : null
  }
  const claims: ExtractionResult['claims'] = []
  for (const claim of extraction.claims) {
    const subjectId = subjectOf(claim.subject)
    const value = resolvedValue(claim.value)
    const definition = catalog.byKey.get(claim.property)
    if (!subjectId || !value || definition?.kind !== 'property') {
      claims.push(claim)
      continue
    }
    const contentHash = hashObject({
      kind: 'property',
      subject: subjectId,
      definitionRevisionId: definition.revisionId,
      value: valueContent(value),
    })
    const proposition = await context.db
      .selectFrom('propositions')
      .select('id')
      .where('content_hash', '=', contentHash)
      .executeTakeFirst()
    if (!proposition) {
      claims.push(claim)
      continue
    }
    const desired = normalizeValidity(claim.validity ?? { kind: 'unknown' })
    const existing = await sql<{
      basis: string
      modality: string
      polarity: string
      validity_kind: string
      valid_from_date: string | null
      valid_to_date: string | null
      approximate: boolean
    }>`
      SELECT ar.basis, ar.modality, ar.polarity, ar.validity_kind,
             ar.valid_from_date, ar.valid_to_date, ar.approximate
        FROM assertions a
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
       WHERE a.current_proposition_id = ${proposition.id}
    `.execute(context.db)
    const duplicate = existing.rows.some(
      (row) =>
        row.basis === claim.basis &&
        row.modality === claim.modality &&
        row.polarity === claim.polarity &&
        row.validity_kind === desired.kind &&
        row.valid_from_date === desired.fromDate &&
        row.valid_to_date === desired.toDate &&
        row.approximate === desired.approximate,
    )
    if (!duplicate) claims.push(claim)
  }
  const relations = extraction.relations.map((relation) => ({
    ...relation,
    roles: Object.fromEntries(
      Object.entries(relation.roles).map(([role, target]) => {
        if ('value' in target) {
          const value = resolvedValue(target.value)
          return [role, value ? { value } : target]
        }
        if (target.kind === 'temp' && mapped.has(target.id)) {
          return [role, { kind: 'existing', id: mapped.get(target.id) as string }]
        }
        return [role, target]
      }),
    ),
    properties: relation.properties.map((property) => {
      const value = resolvedValue(property.value)
      return value ? { ...property, value } : property
    }),
    ...(relation.assertedBy?.kind === 'temp' && mapped.has(relation.assertedBy.id)
      ? {
          assertedBy: {
            kind: 'existing' as const,
            id: mapped.get(relation.assertedBy.id) as string,
          },
        }
      : {}),
    ...(relation.context?.kind === 'temp' && mapped.has(relation.context.id)
      ? { context: { kind: 'existing' as const, id: mapped.get(relation.context.id) as string } }
      : {}),
  }))

  const relationSignature = (relation: ExtractionResult['relations'][number]): string | null => {
    const roleParts: string[] = []
    for (const [role, target] of Object.entries(relation.roles)) {
      if ('value' in target) {
        const value = resolvedValue(target.value)
        if (!value) return null
        roleParts.push(`${role}=value:${valueContent(value)}`)
        continue
      }
      const id =
        target.kind === 'me'
          ? context.ownerEntityId
          : target.kind === 'existing'
            ? target.id
            : mapped.get(target.id)
      if (!id) return null
      roleParts.push(`${role}=object:${id}`)
    }
    const propertyParts: string[] = []
    for (const property of relation.properties) {
      const value = resolvedValue(property.value)
      if (!value) return null
      propertyParts.push(`${property.property}=${valueContent(value)}`)
    }
    const validity = normalizeValidity(relation.validity ?? { kind: 'unknown' })
    return canonicalJson({
      type: relation.type,
      basis: relation.basis,
      modality: relation.modality,
      polarity: relation.polarity,
      validity,
      roles: roleParts.sort(),
      properties: propertyParts.sort(),
    })
  }

  const relationTypes = [...new Set(relations.map((relation) => relation.type))]
  const existingSignatures = new Set<string>()
  if (relationTypes.length) {
    const rows = await sql<{
      relation_id: string
      type_key: string
      role_key: string
      object_id: string | null
      value_id: string | null
      payload: unknown
      basis: string
      modality: string
      polarity: string
      validity_kind: string
      valid_from_date: string | null
      valid_to_date: string | null
      approximate: boolean
    }>`
      SELECT r.id AS relation_id, d.key AS type_key, rp.role_key, rp.object_id, rp.value_id,
             v.payload, ar.basis, ar.modality, ar.polarity, ar.validity_kind,
             ar.valid_from_date, ar.valid_to_date, ar.approximate
        FROM relations r
        JOIN definitions d ON d.id = r.definition_id
        JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
        JOIN relation_participants rp ON rp.relation_revision_id = rr.id
        JOIN propositions p ON p.kind = 'relation' AND p.relation_id = r.id
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
        LEFT JOIN values v ON v.id = rp.value_id
       WHERE d.key IN (${sql.join(
         relationTypes.map((type) => sql`${type}`),
         sql`, `,
       )})
         AND ar.status = 'accepted'
         ${
           options.sourceRevisionId
             ? sql`AND EXISTS (
                 SELECT 1 FROM evidence e
                  WHERE e.assertion_revision_id = ar.id
                    AND e.source_revision_id = ${options.sourceRevisionId}
               )`
             : sql``
         }
    `.execute(context.db)
    const grouped = new Map<
      string,
      {
        typeKey: string
        roles: string[]
        basis: string
        modality: string
        polarity: string
        validity: {
          kind: string
          fromDate: string | null
          toDate: string | null
          approximate: boolean
        }
      }
    >()
    for (const row of rows.rows) {
      let role: string
      if (row.object_id) {
        role = `${row.role_key}=object:${row.object_id}`
      } else {
        const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload
        const parsed = valueSchema.safeParse(payload)
        role = parsed.success
          ? `${row.role_key}=value:${valueContent(parsed.data)}`
          : `${row.role_key}=value:${row.value_id}`
      }
      const group = grouped.get(row.relation_id)
      if (group) {
        group.roles.push(role)
        continue
      }
      grouped.set(row.relation_id, {
        typeKey: row.type_key,
        roles: [role],
        basis: row.basis,
        modality: row.modality,
        polarity: row.polarity,
        validity: {
          kind: row.validity_kind,
          fromDate: row.valid_from_date,
          toDate: row.valid_to_date,
          approximate: row.approximate,
        },
      })
    }
    const propertyRows = grouped.size
      ? await sql<{
          subject_id: string
          key: string
          payload: unknown
        }>`
          SELECT p.subject_id, d.key, v.payload
            FROM propositions p
            JOIN assertions a ON a.current_proposition_id = p.id
            JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
            JOIN definitions d ON d.id = p.definition_id
            JOIN values v ON v.id = p.value_id
           WHERE p.kind = 'property'
             AND p.subject_id IN (${sql.join(
               [...grouped.keys()].map((id) => sql`${id}::uuid`),
               sql`, `,
             )})
             AND ar.status = 'accepted'
             AND ar.polarity = 'positive'
        `.execute(context.db)
      : { rows: [] }
    const propertiesByRelation = new Map<string, string[]>()
    for (const row of propertyRows.rows) {
      const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload
      const parsed = valueSchema.safeParse(payload)
      if (!parsed.success) continue
      const list = propertiesByRelation.get(row.subject_id) ?? []
      list.push(`${row.key}=${valueContent(parsed.data)}`)
      propertiesByRelation.set(row.subject_id, list)
    }
    for (const [relationId, group] of grouped) {
      existingSignatures.add(
        canonicalJson({
          type: group.typeKey,
          basis: group.basis,
          modality: group.modality,
          polarity: group.polarity,
          validity: group.validity,
          roles: group.roles.sort(),
          properties: (propertiesByRelation.get(relationId) ?? []).sort(),
        }),
      )
    }
  }
  const newRelations = relations.filter((relation) => {
    const signature = relationSignature(relation)
    return !signature || !existingSignatures.has(signature)
  })
  return {
    ...extraction,
    entities,
    claims,
    relations: newRelations,
  }
}
