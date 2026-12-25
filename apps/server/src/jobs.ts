import type { Database } from '@datum/database'
import type { Kysely } from 'kysely'
import { sql } from 'kysely'

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'

export interface JobRecord {
  id: string
  kind: string
  dedupe_key: string
  payload: unknown
  status: JobStatus
  priority: number
  attempts: number
  max_attempts: number
  run_after: Date
  lease_owner: string | null
  lease_expires_at: Date | null
  error_code: string | null
  error_message: string | null
  result: unknown
  created_at: Date
  updated_at: Date
  started_at: Date | null
  completed_at: Date | null
}

export interface JobExecutionContext {
  job: JobRecord
  signal: AbortSignal
  /** Extend the lease and abort the handler if the job was cancelled. */
  heartbeat: () => Promise<void>
}

export type JobHandler = (context: JobExecutionContext) => Promise<unknown>

export interface LaneOptions {
  concurrency: number
  maxAttempts?: number
  pollIntervalMs?: number
}

export interface JobQueueOptions {
  lanes: Record<string, LaneOptions>
  leaseMs?: number
  stopGraceMs?: number
  retryBaseMs?: number
  instanceId?: string
  logger?: {
    info: (object: unknown, message?: string) => void
    warn: (object: unknown, message?: string) => void
  }
}

export type PermanentFailureHandler = (
  job: JobRecord,
  error: unknown,
  code: string,
) => Promise<void>

export interface EnqueueJobInput {
  kind: string
  dedupeKey: string
  payload?: unknown
  priority?: number
  maxAttempts?: number
  runAfter?: Date
}

export class JobInterruptedError extends Error {
  readonly code = 'JOB_INTERRUPTED'
  constructor(message = 'The process stopped before this job finished') {
    super(message)
    this.name = 'JobInterruptedError'
  }
}

export class JobCancelledError extends Error {
  readonly code = 'JOB_CANCELLED'
  constructor(message = 'The job was cancelled') {
    super(message)
    this.name = 'JobCancelledError'
  }
}

function isInterrupted(error: unknown): boolean {
  return (error as { code?: string }).code === 'JOB_INTERRUPTED'
}

function isCancelled(error: unknown): boolean {
  return (error as { code?: string }).code === 'JOB_CANCELLED'
}

const MODEL_OUT = ['AI_UNAVAILABLE', 'AI_LIMIT']

const PERMANENT_CODES = new Set([
  'AI_REFUSED',
  'AI_SETUP',
  'AI_INPUT_TOO_LARGE',
  'NOT_FOUND',
  'VALIDATION',
  'UNSUPPORTED',
  'JOB_HANDLER_MISSING',
])

function codeOf(error: unknown): string {
  return (error as { code?: string }).code ?? 'JOB_FAILED'
}

function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 2_000)
}

/** The longest a job waits before it looks again whether the model is back. */
const LONGEST_WAIT_MS = 30 * 60_000

/** The longer a job has been waiting, the more rarely it looks. */
function waitMs(job: JobRecord, error: unknown): number {
  const { retryAt } = error as { retryAt?: unknown }
  const told = retryAt instanceof Date ? retryAt.getTime() - Date.now() : null
  const waited = job.started_at ? Date.now() - new Date(job.started_at).getTime() : 0
  return Math.min(LONGEST_WAIT_MS, Math.max(told ?? waited / 4, 30_000))
}

function retryDelayMs(attempts: number, baseMs: number): number {
  return Math.min(60_000, Math.max(50, baseMs) * 2 ** Math.max(0, attempts - 1))
}

/**
 * PostgreSQL-backed execution for work the owner explicitly requested. Jobs are
 * committed before they are queued, claimed with `FOR UPDATE SKIP LOCKED` and a
 * renewable lease, and retried with bounded exponential backoff. Work whose model is out waits for
 * it instead, however long that takes. There is no
 * autonomous scheduler: a job exists only because a request created it.
 */
export class DurableJobQueue {
  private readonly db: Kysely<Database>
  private readonly options: JobQueueOptions
  private readonly handlers = new Map<string, JobHandler>()
  private readonly loops: Promise<void>[] = []
  private readonly running = new Map<string, AbortController>()
  private readonly instanceId: string
  private readonly leaseMs: number
  private failureHandler: PermanentFailureHandler | null = null
  private stopping = false
  private started = false
  private lastRecoveryAt = 0

  constructor(db: Kysely<Database>, options: JobQueueOptions) {
    this.db = db
    this.options = options
    this.instanceId = options.instanceId ?? `datum-${process.pid}-${Date.now()}`
    this.leaseMs = Math.max(5_000, options.leaseMs ?? 45_000)
  }

  register(kind: string, handler: JobHandler): void {
    this.handlers.set(kind, handler)
  }

  setLogger(logger: NonNullable<JobQueueOptions['logger']>): void {
    this.options.logger = logger
  }

  setFailureHandler(handler: PermanentFailureHandler): void {
    this.failureHandler = handler
  }

  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    this.stopping = false
    await this.recoverStale()
    for (const [kind, lane] of Object.entries(this.options.lanes)) {
      if (!this.handlers.has(kind)) {
        throw new Error(`No job handler is registered for ${kind}`)
      }
      for (let index = 0; index < Math.max(1, lane.concurrency); index += 1) {
        this.loops.push(this.runLane(kind, lane))
      }
    }
  }

  async enqueue(
    input: EnqueueJobInput,
    executor: Kysely<Database> = this.db,
  ): Promise<{ id: string }> {
    const payload = JSON.stringify(input.payload ?? {})
    const maxAttempts = input.maxAttempts ?? this.options.lanes[input.kind]?.maxAttempts ?? 5
    const runAfter = input.runAfter ?? new Date()
    const row = await sql<{ id: string }>`
      INSERT INTO jobs (kind, dedupe_key, payload, status, priority, max_attempts, run_after)
      VALUES (
        ${input.kind}, ${input.dedupeKey}, ${payload}::jsonb, 'queued',
        ${input.priority ?? 100}, ${maxAttempts}, ${runAfter}
      )
      ON CONFLICT (dedupe_key) DO UPDATE SET
        kind = excluded.kind,
        payload = excluded.payload,
        priority = excluded.priority,
        max_attempts = excluded.max_attempts,
        status = CASE WHEN jobs.status = 'running' THEN jobs.status ELSE 'queued' END,
        attempts = CASE WHEN jobs.status = 'running' THEN jobs.attempts ELSE 0 END,
        run_after = CASE WHEN jobs.status = 'running' THEN jobs.run_after ELSE excluded.run_after END,
        error_code = CASE WHEN jobs.status = 'running' THEN jobs.error_code ELSE NULL END,
        error_message = CASE WHEN jobs.status = 'running' THEN jobs.error_message ELSE NULL END,
        result = CASE WHEN jobs.status = 'running' THEN jobs.result ELSE NULL END,
        started_at = CASE WHEN jobs.status = 'running' THEN jobs.started_at ELSE NULL END,
        completed_at = CASE WHEN jobs.status = 'running' THEN jobs.completed_at ELSE NULL END,
        updated_at = now()
      RETURNING id
    `.execute(executor)
    return { id: row.rows[0]?.id ?? '' }
  }

  async isActive(dedupeKey: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('jobs')
      .select('id')
      .where('dedupe_key', '=', dedupeKey)
      .where('status', 'in', ['queued', 'running'])
      .executeTakeFirst()
    return !!row
  }

  async cancel(input: { id?: string; dedupeKey?: string }): Promise<boolean> {
    if (!input.id && !input.dedupeKey) return false
    const filter = input.id
      ? this.db.updateTable('jobs').where('id', '=', input.id)
      : this.db.updateTable('jobs').where('dedupe_key', '=', input.dedupeKey as string)
    const row = await filter
      .set({
        status: 'cancelled',
        lease_owner: null,
        lease_expires_at: null,
        error_code: 'CANCELLED',
        error_message: 'Cancelled by the owner',
        completed_at: sql`now()`,
        updated_at: sql`now()`,
      })
      .where('status', 'in', ['queued', 'running'])
      .returning('id')
      .executeTakeFirst()
    if (!row) return false
    this.running.get(row.id)?.abort(new JobCancelledError())
    return true
  }

  async retry(id: string): Promise<boolean> {
    const row = await this.db
      .updateTable('jobs')
      .set({
        status: 'queued',
        attempts: 0,
        run_after: sql`now()`,
        lease_owner: null,
        lease_expires_at: null,
        error_code: null,
        error_message: null,
        result: null,
        completed_at: null,
        updated_at: sql`now()`,
      })
      .where('id', '=', id)
      .where('status', 'in', ['failed', 'cancelled'])
      .returning('id')
      .executeTakeFirst()
    return !!row
  }

  async list(limit = 50): Promise<JobRecord[]> {
    return this.db
      .selectFrom('jobs')
      .selectAll()
      .orderBy('updated_at', 'desc')
      .limit(Math.min(Math.max(1, limit), 200))
      .execute() as unknown as Promise<JobRecord[]>
  }

  /**
   * A worker that dies (crash, OOM, SIGKILL) leaves its job `running` until the
   * lease lapses. Recovering only at startup would strand work whenever the
   * replacement process starts inside that window, which a quick restart always
   * does, so every lane re-checks periodically.
   */
  private async recoverStaleWhenDue(): Promise<void> {
    const interval = Math.max(1_000, Math.floor(this.leaseMs / 3))
    if (Date.now() - this.lastRecoveryAt < interval) return
    this.lastRecoveryAt = Date.now()
    try {
      const recovered = await this.recoverStale()
      if (recovered > 0) {
        this.options.logger?.warn({ recovered }, 'Recovered jobs whose worker stopped unexpectedly')
      }
    } catch (error) {
      this.lastRecoveryAt = 0
      throw error
    }
  }

  /**
   * Reclaim jobs whose worker is gone. A lease owned by this process is left
   * alone even if it lapsed: the handler may still be completing, and requeueing
   * it here would duplicate its side effects. A job orphaned on its final
   * attempt becomes failed rather than silently unclaimable.
   */
  async recoverStale(): Promise<number> {
    const result = await sql<JobRecord>`
      UPDATE jobs
         SET status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'queued' END,
             lease_owner = NULL,
             lease_expires_at = NULL,
             run_after = CASE WHEN attempts >= max_attempts THEN run_after ELSE now() END,
             completed_at = CASE WHEN attempts >= max_attempts THEN now() ELSE NULL END,
             error_code = 'LEASE_EXPIRED',
             error_message = CASE
               WHEN attempts >= max_attempts
                 THEN 'The worker stopped on the final attempt; the job is permanently failed.'
               ELSE 'The previous worker stopped before finishing; the job was requeued.'
             END,
             updated_at = now()
       WHERE status = 'running'
         AND (lease_expires_at IS NULL OR lease_expires_at < now())
         AND (lease_owner IS DISTINCT FROM ${this.instanceId})
      RETURNING *
    `.execute(this.db)
    const failed = result.rows.filter((job) => job.status === 'failed')
    for (const job of failed) {
      try {
        await this.failureHandler?.(
          job,
          new Error('The worker stopped on the final attempt'),
          'LEASE_EXPIRED',
        )
      } catch (error) {
        this.options.logger?.warn(
          { error, jobId: job.id, kind: job.kind },
          'Could not record a permanently failed stale job on its domain record',
        )
      }
    }
    if (failed.length > 0) {
      this.options.logger?.warn(
        { failed: failed.length },
        'Marked stale jobs failed after their final attempt',
      )
    }
    return result.rows.length
  }

  async cleanup(): Promise<void> {
    await this.db
      .deleteFrom('jobs')
      .where('status', '=', 'succeeded')
      .where(sql<boolean>`updated_at < now() - interval '7 days'`)
      .execute()
    await this.db
      .deleteFrom('jobs')
      .where('status', '=', 'cancelled')
      .where(sql<boolean>`updated_at < now() - interval '30 days'`)
      .execute()
  }

  async stop(): Promise<void> {
    if (this.stopping) return
    this.stopping = true
    const grace = Math.max(0, this.options.stopGraceMs ?? 10_000)
    const deadline = Date.now() + grace
    while (this.running.size > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    for (const controller of this.running.values()) {
      controller.abort(new JobInterruptedError())
    }
    await Promise.allSettled(this.loops)
    this.loops.length = 0
    this.started = false
  }

  private async runLane(kind: string, lane: LaneOptions): Promise<void> {
    const poll = Math.max(100, lane.pollIntervalMs ?? 750)
    while (!this.stopping) {
      let job: JobRecord | null = null
      try {
        await this.recoverStaleWhenDue()
        job = await this.claim(kind)
      } catch (error) {
        this.options.logger?.warn({ error, kind }, 'Could not claim a durable job')
      }
      if (!job) {
        await sleep(poll)
        continue
      }
      await this.execute(job)
    }
  }

  private async claim(kind: string): Promise<JobRecord | null> {
    const rows = await sql<JobRecord>`
      WITH candidate AS (
        SELECT id
          FROM jobs
         WHERE kind = ${kind}
           AND status = 'queued'
           AND run_after <= now()
           AND attempts < max_attempts
         ORDER BY priority ASC, created_at ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1
      )
      UPDATE jobs j
         SET status = 'running',
             attempts = j.attempts + 1,
             lease_owner = ${this.instanceId},
             lease_expires_at = now() + (${String(this.leaseMs)} || ' milliseconds')::interval,
             started_at = COALESCE(j.started_at, now()),
             updated_at = now(),
             error_code = NULL,
             error_message = NULL
        FROM candidate c
       WHERE j.id = c.id
      RETURNING j.*
    `.execute(this.db)
    return rows.rows[0] ?? null
  }

  private async execute(job: JobRecord): Promise<void> {
    if (this.stopping) {
      await this.interrupt(job)
      return
    }
    const handler = this.handlers.get(job.kind)
    if (!handler) {
      await this.fail(
        job,
        new Error(`No handler registered for ${job.kind}`),
        'JOB_HANDLER_MISSING',
      )
      return
    }
    const controller = new AbortController()
    this.running.set(job.id, controller)
    const heartbeatMs = Math.max(2_000, Math.floor(this.leaseMs / 3))
    let heartbeatBusy = false
    const heartbeat = async (): Promise<void> => {
      if (heartbeatBusy) return
      heartbeatBusy = true
      try {
        const row = await this.db
          .updateTable('jobs')
          .set({
            lease_expires_at: sql`now() + (${String(this.leaseMs)} || ' milliseconds')::interval`,
            updated_at: sql`now()`,
          })
          .where('id', '=', job.id)
          .where('status', '=', 'running')
          .returning('status')
          .executeTakeFirst()
        if (!row) controller.abort(new JobInterruptedError('The job is no longer running'))
      } catch {
        // A transient heartbeat failure is safe: the lease remains valid until
        // its expiry, and a later claim recovers the job.
      } finally {
        heartbeatBusy = false
      }
    }
    const timer = setInterval(() => void heartbeat(), heartbeatMs)
    timer.unref()
    try {
      const result = await handler({ job, signal: controller.signal, heartbeat })
      await this.db
        .updateTable('jobs')
        .set({
          status: 'succeeded',
          result: result === undefined ? null : JSON.stringify(result),
          lease_owner: null,
          lease_expires_at: null,
          error_code: null,
          error_message: null,
          completed_at: sql`now()`,
          updated_at: sql`now()`,
        })
        .where('id', '=', job.id)
        .where('status', '=', 'running')
        .execute()
      await this.resume(job.kind)
    } catch (error) {
      if (isInterrupted(error) || this.stopping) {
        await this.interrupt(job)
      } else if (
        isCancelled(error) ||
        codeOf(error) === 'AI_CANCELLED' ||
        controller.signal.aborted
      ) {
        await this.markCancelled(job)
      } else if (MODEL_OUT.includes(codeOf(error))) {
        await this.wait(job, error, codeOf(error))
      } else {
        await this.fail(job, error, codeOf(error))
      }
    } finally {
      clearInterval(timer)
      this.running.delete(job.id)
    }
  }

  private async interrupt(job: JobRecord): Promise<void> {
    await this.db
      .updateTable('jobs')
      .set({
        status: 'queued',
        attempts: sql`greatest(attempts - 1, 0)`,
        run_after: sql`now()`,
        lease_owner: null,
        lease_expires_at: null,
        error_code: 'INTERRUPTED',
        error_message:
          'The process stopped before this job finished; it will resume automatically.',
        updated_at: sql`now()`,
      })
      .where('id', '=', job.id)
      .where('status', 'in', ['running', 'queued'])
      .execute()
  }

  /**
   * Nothing is wrong with the job; the model it needs is out. It waits without using up its
   * attempts, and so does the same kind of work behind it, which keeps its order and spares the
   * endpoint a call for each.
   */
  private async wait(job: JobRecord, error: unknown, code: string): Promise<void> {
    const until = new Date(Date.now() + waitMs(job, error))
    await this.db.transaction().execute(async (tx) => {
      await tx
        .updateTable('jobs')
        .set({
          status: 'queued',
          attempts: sql`greatest(attempts - 1, 0)`,
          run_after: sql`${until}`,
          lease_owner: null,
          lease_expires_at: null,
          error_code: code,
          error_message: messageOf(error),
          updated_at: sql`now()`,
        })
        .where('id', '=', job.id)
        .where('status', '=', 'running')
        .execute()
      await tx
        .updateTable('jobs')
        .set({ run_after: sql`${until}`, error_code: code, updated_at: sql`now()` })
        .where('kind', '=', job.kind)
        .where('status', '=', 'queued')
        .where(sql<boolean>`run_after < ${until}`)
        .execute()
    })
    this.options.logger?.warn(
      { jobId: job.id, kind: job.kind, code },
      'The model is out; the work waits for it',
    )
  }

  /**
   * The model has answered, so what waited for it can go on now: everything, or the same kind of
   * work as has just got through.
   */
  async resume(kind?: string): Promise<void> {
    await this.db
      .updateTable('jobs')
      .set({ run_after: sql`now()`, error_code: null, error_message: null })
      .where('status', '=', 'queued')
      .where(sql<boolean>`run_after > now()`)
      .where('error_code', 'in', MODEL_OUT)
      .$if(kind !== undefined, (query) => query.where('kind', '=', kind ?? ''))
      .execute()
  }

  private async markCancelled(job: JobRecord): Promise<void> {
    await this.db
      .updateTable('jobs')
      .set({
        status: 'cancelled',
        lease_owner: null,
        lease_expires_at: null,
        error_code: 'CANCELLED',
        error_message: 'Cancelled by the owner',
        completed_at: sql`now()`,
        updated_at: sql`now()`,
      })
      .where('id', '=', job.id)
      .where('status', '=', 'running')
      .execute()
  }

  private async fail(job: JobRecord, error: unknown, code: string): Promise<void> {
    const attempts = job.attempts
    const permanent = PERMANENT_CODES.has(code)
    if (!permanent && attempts < job.max_attempts) {
      await this.db
        .updateTable('jobs')
        .set({
          status: 'queued',
          run_after: sql`${new Date(Date.now() + retryDelayMs(attempts, this.options.retryBaseMs ?? 2_000))}`,
          lease_owner: null,
          lease_expires_at: null,
          error_code: code,
          error_message: messageOf(error),
          updated_at: sql`now()`,
        })
        .where('id', '=', job.id)
        .where('status', '=', 'running')
        .execute()
      this.options.logger?.warn(
        { jobId: job.id, kind: job.kind, attempts, code },
        'Durable job failed; retry scheduled',
      )
      return
    }
    await this.db
      .updateTable('jobs')
      .set({
        status: 'failed',
        lease_owner: null,
        lease_expires_at: null,
        error_code: code,
        error_message: messageOf(error),
        completed_at: sql`now()`,
        updated_at: sql`now()`,
      })
      .where('id', '=', job.id)
      .where('status', '=', 'running')
      .execute()
    try {
      await this.failureHandler?.(job, error, code)
    } catch (handlerError) {
      this.options.logger?.warn(
        { error: handlerError, jobId: job.id, kind: job.kind },
        'Could not record a permanent job failure on its domain record',
      )
    }
    this.options.logger?.warn(
      { jobId: job.id, kind: job.kind, attempts, code },
      'Durable job failed',
    )
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref()
  })
}
