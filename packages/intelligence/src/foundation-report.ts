import { loadObjectSummaries, type ServiceContext } from '@datum/application'
import {
  type ClarificationView,
  extractionResultSchema,
  type FoundationBrief,
  type FoundationReconciliation,
  type FoundationRunDetail,
  type FoundationRunSummary,
  type ProposalSummary,
} from '@datum/contracts'
import { sql } from 'kysely'
import { autoOf, reviewOf } from './foundation-segment'
import {
  loadFoundationRun,
  parseJson,
  type RunRecord,
  type SegmentRecord,
  summaryShot,
} from './foundation-store'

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

export async function proposalSummariesForRun(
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

export async function clarificationsForRun(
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

export async function importedEntitiesForRun(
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
