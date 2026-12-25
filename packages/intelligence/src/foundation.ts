import type { ServiceContext } from '@datum/application'
import type { ExtractionResult, FoundationRunSummary, FoundationSynthesis } from '@datum/contracts'
import { sql } from 'kysely'
import { consolidateRun, reconcileRun, refreshFoundationRunStats } from './foundation-consolidate'
import { ensureBrief, processSegment } from './foundation-segment'
import { errorCode, errorMessage, loadFoundationRun, type SegmentRecord } from './foundation-store'
import { synthesizeRun } from './foundation-synthesis'
import { type AiProvider, AiProviderError, isModelOut } from './provider'

export interface FoundationRunOutcome {
  status: FoundationRunSummary['status']
  completed: boolean
  failed: boolean
  error?: { code: string; message: string; retryAt?: Date }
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
    let synthesis: ExtractionResult | null = null
    let synthesisInfo: FoundationSynthesis | null = null
    try {
      const result = await synthesizeRun(context, run, options.provider, options.signal)
      synthesis = result.extraction
      synthesisInfo = result.info
    } catch (error) {
      if (options.signal.aborted || errorCode(error) === 'AI_CANCELLED') throw error
      if (isModelOut(errorCode(error))) throw error
      synthesisInfo = {
        summary: `Whole-document synthesis failed: ${errorMessage(error).slice(0, 1_000)}`,
        sections: 0,
        characters: run.content_text?.length ?? 0,
        truncated: false,
      }
    }
    const duplicates = await consolidateRun(context, run, synthesis)
    await reconcileRun(context, run, duplicates, synthesisInfo)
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
    // What was read stays read; the rest goes on by itself when the model is back.
    const waiting = isModelOut(errorCode(error))
    await context.db
      .updateTable('ingestion_runs')
      .set({
        status: waiting ? 'waiting_model' : 'failed',
        stage: waiting ? 'queued' : 'failed',
        error_code: errorCode(error),
        error_message: message,
        updated_at: sql`now()`,
      })
      .where('id', '=', run.id)
      .execute()
    await refreshFoundationRunStats(context, run.id).catch(() => undefined)
    return {
      status: waiting ? 'waiting_model' : 'failed',
      completed: false,
      failed: true,
      error: {
        code: errorCode(error),
        message,
        ...(error instanceof AiProviderError && error.retryAt ? { retryAt: error.retryAt } : {}),
      },
    }
  }
}
