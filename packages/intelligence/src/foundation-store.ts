import { newId, type ServiceContext } from '@datum/application'
import type { FoundationRoster, FoundationRunSummary, FoundationStats } from '@datum/contracts'
import { sql } from 'kysely'
import {
  DEFAULT_FOUNDATION_SETTINGS,
  type FoundationSettings,
  planFoundationSegments,
} from './foundation-plan'
import { bootstrapFoundationRoster } from './foundation-roster'
import type { AiProvider } from './provider'

export const FOUNDATION_PROMPT_VERSION = 'datum-foundation-v1'

export const FOUNDATION_SUMMARY_LIMIT = 160

export interface RunRecord {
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

export interface SegmentRecord {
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

export interface ProposalRecord {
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

export function parseJson<T>(value: unknown): T | null {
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

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function errorCode(error: unknown): string {
  return (error as { code?: string }).code ?? 'FOUNDATION_FAILED'
}

export function settingsOf(value: unknown): FoundationSettings {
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
    roster: raw.roster === true,
  }
}

export function emptyStats(characters: number, segments: number): FoundationStats {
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
    roster?: FoundationRoster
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
    roster: Boolean(options.roster?.entities.length),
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
  initialStats.entities = options.roster?.entities.length ?? 0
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
    if (options.previousRunId) {
      await sql`
        UPDATE proposals
           SET status = 'superseded',
               reviewed_at = now(),
               reviewed_by = ${context.ownerEntityId},
               note = 'Superseded by a new reading generation.'
         WHERE status = 'pending'
           AND ingestion_run_id IN (
             SELECT id FROM ingestion_runs
              WHERE source_revision_id = ${options.sourceRevisionId}
                AND id <> ${runId}
           )
      `.execute(tx)
      await sql`
        UPDATE clarifications
           SET status = 'superseded'
         WHERE status = 'open'
           AND ingestion_run_id IN (
             SELECT id FROM ingestion_runs
              WHERE source_revision_id = ${options.sourceRevisionId}
                AND id <> ${runId}
           )
      `.execute(tx)
    }
    if (options.roster) {
      await bootstrapFoundationRoster(
        tx,
        { ...context, db: tx },
        {
          runId,
          sourceRevisionId: options.sourceRevisionId,
          roster: options.roster,
        },
      )
    }
  })
  return { runId, segments: plan.segments.length }
}

export function summaryShot(run: RunRecord): FoundationStats {
  return parseJson<FoundationStats>(run.stats) ?? emptyStats(run.content_text?.length ?? 0, 0)
}
