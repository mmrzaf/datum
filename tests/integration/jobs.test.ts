import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DurableJobQueue } from '../../apps/server/src/jobs'
import { resetWorld, type TestWorld } from '../helpers/testdb'

let world: TestWorld
const queues: DurableJobQueue[] = []

async function waitFor(check: () => Promise<boolean>, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('Timed out waiting for the expected job state')
}

async function statusOf(id: string): Promise<string | null> {
  const row = await world.handle.db
    .selectFrom('jobs')
    .select('status')
    .where('id', '=', id)
    .executeTakeFirst()
  return row?.status ?? null
}

beforeAll(async () => {
  world = await resetWorld()
})

afterAll(async () => {
  for (const queue of queues) await queue.stop()
  await world.handle.db.deleteFrom('jobs').execute()
  await world.handle.close()
})

function makeQueue(kind = 'test.work', instanceId?: string): DurableJobQueue {
  const queue = new DurableJobQueue(world.handle.db, {
    lanes: { [kind]: { concurrency: 1, maxAttempts: 3, pollIntervalMs: 20 } },
    leaseMs: 5_000,
    stopGraceMs: 100,
    retryBaseMs: 20,
    ...(instanceId ? { instanceId } : {}),
  })
  queues.push(queue)
  return queue
}

describe('durable jobs', () => {
  it('runs a job and retries a transient failure with backoff', { timeout: 15_000 }, async () => {
    const queue = makeQueue('test.retry')
    let calls = 0
    queue.register('test.retry', async () => {
      calls += 1
      if (calls < 3) throw Object.assign(new Error('temporary'), { code: 'TEMP' })
      return { calls }
    })
    await queue.start()
    const { id } = await queue.enqueue({
      kind: 'test.retry',
      dedupeKey: 'retry-once',
      payload: {},
    })
    await waitFor(async () => (await statusOf(id)) === 'succeeded')
    const row = await world.handle.db
      .selectFrom('jobs')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    expect(row.attempts).toBe(3)
    expect(calls).toBe(3)
  })

  it('waits for a model that is out, however often, and goes on in order when it is back', async () => {
    const queue = makeQueue('test.model')
    let out = true
    let calls = 0
    const read: string[] = []
    queue.register('test.model', async ({ job }) => {
      calls += 1
      if (out) throw Object.assign(new Error('used up'), { code: 'AI_LIMIT' })
      read.push(job.dedupe_key)
    })
    const ids: string[] = []
    for (const dedupeKey of ['note-1', 'note-2', 'note-3']) {
      ids.push((await queue.enqueue({ kind: 'test.model', dedupeKey, maxAttempts: 1 })).id)
    }
    const waiting = async () =>
      (
        await world.handle.db
          .selectFrom('jobs')
          .select('id')
          .where('kind', '=', 'test.model')
          .where('status', '=', 'queued')
          .where('error_code', '=', 'AI_LIMIT')
          .execute()
      ).length === ids.length
    await queue.start()
    await waitFor(waiting)
    // One call finds it out, and the notes behind it do not each ask again.
    expect(calls).toBe(1)
    await queue.resume()
    await waitFor(async () => calls === 2 && (await waiting()))
    out = false
    await queue.resume()
    await waitFor(async () => (await statusOf(ids[2] ?? '')) === 'succeeded')
    expect(read).toEqual(['note-1', 'note-2', 'note-3'])
  })

  it('keeps one row per dedupe key and requeues a completed request', async () => {
    const queue = makeQueue('test.dedupe')
    queue.register('test.dedupe', async () => 'ok')
    await queue.start()
    const first = await queue.enqueue({ kind: 'test.dedupe', dedupeKey: 'same-work' })
    const second = await queue.enqueue({ kind: 'test.dedupe', dedupeKey: 'same-work' })
    expect(second.id).toBe(first.id)
    await waitFor(async () => (await statusOf(first.id)) === 'succeeded')
    const third = await queue.enqueue({ kind: 'test.dedupe', dedupeKey: 'same-work' })
    expect(third.id).toBe(first.id)
    await waitFor(async () => (await statusOf(first.id)) === 'succeeded')
    const count = await sql<{
      count: string
    }>`SELECT count(*)::text AS count FROM jobs WHERE dedupe_key = 'same-work'`.execute(
      world.handle.db,
    )
    expect(count.rows[0]?.count).toBe('1')
  })

  it('cancels a running job and aborts its handler', { timeout: 15_000 }, async () => {
    const queue = makeQueue('test.cancel')
    let aborted = false
    queue.register('test.cancel', async ({ signal }) => {
      await new Promise((_, reject) => {
        signal.addEventListener('abort', () => {
          aborted = true
          reject(signal.reason)
        })
      })
    })
    await queue.start()
    const { id } = await queue.enqueue({ kind: 'test.cancel', dedupeKey: 'cancel-me' })
    await waitFor(async () => (await statusOf(id)) === 'running')
    expect(await queue.cancel({ id })).toBe(true)
    await waitFor(async () => (await statusOf(id)) === 'cancelled')
    await waitFor(async () => aborted)
  })

  it('requeues interrupted work on graceful shutdown and resumes it', async () => {
    const kind = 'test.shutdown'
    const first = makeQueue(kind)
    first.register(kind, async ({ signal }) => {
      await new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason))
      })
    })
    await first.start()
    const { id } = await first.enqueue({ kind, dedupeKey: 'shutdown-work' })
    await waitFor(async () => (await statusOf(id)) === 'running')
    await first.stop()
    await waitFor(async () => (await statusOf(id)) === 'queued')

    const second = makeQueue(kind)
    second.register(kind, async () => 'resumed')
    await second.start()
    await waitFor(async () => (await statusOf(id)) === 'succeeded')
  })

  it('recovers a job orphaned after the replacement worker already started', {
    timeout: 15_000,
  }, async () => {
    const kind = 'test.orphan'
    const queue = makeQueue(kind)
    queue.register(kind, async () => 'finished')
    await queue.start()
    const { id } = await queue.enqueue({
      kind,
      dedupeKey: 'orphaned-work',
      runAfter: new Date(Date.now() + 3_600_000),
    })
    await world.handle.db
      .updateTable('jobs')
      .set({
        status: 'running',
        lease_owner: 'killed-worker',
        lease_expires_at: sql`now() + interval '1 second'`,
      })
      .where('id', '=', id)
      .execute()
    await waitFor(async () => (await statusOf(id)) === 'succeeded', 10_000)
  })

  it('recovers a job whose worker lease expired', async () => {
    const queue = makeQueue('test.stale')
    const { id } = await queue.enqueue({ kind: 'test.stale', dedupeKey: 'stale-work' })
    await world.handle.db
      .updateTable('jobs')
      .set({
        status: 'running',
        lease_owner: 'dead-worker',
        lease_expires_at: sql`now() - interval '1 minute'`,
      })
      .where('id', '=', id)
      .execute()
    expect(await queue.recoverStale()).toBeGreaterThanOrEqual(1)
    expect(await statusOf(id)).toBe('queued')
  })

  it('leaves its own expired lease alone instead of duplicating the handler', async () => {
    const kind = 'test.self'
    const queue = makeQueue(kind, 'self-worker')
    const { id } = await queue.enqueue({ kind, dedupeKey: 'self-work' })
    await world.handle.db
      .updateTable('jobs')
      .set({
        status: 'running',
        lease_owner: 'self-worker',
        lease_expires_at: sql`now() - interval '1 minute'`,
      })
      .where('id', '=', id)
      .execute()
    await queue.recoverStale()
    expect(await statusOf(id)).toBe('running')
  })

  it('fails a stale job that used its final attempt', async () => {
    const kind = 'test.final'
    const queue = makeQueue(kind)
    let reported: string | null = null
    queue.setFailureHandler(async (job) => {
      reported = job.id
    })
    const { id } = await queue.enqueue({
      kind,
      dedupeKey: 'final-work',
      maxAttempts: 1,
    })
    await world.handle.db
      .updateTable('jobs')
      .set({
        status: 'running',
        attempts: 1,
        lease_owner: 'dead-worker',
        lease_expires_at: sql`now() - interval '1 minute'`,
      })
      .where('id', '=', id)
      .execute()
    await queue.recoverStale()
    const row = await world.handle.db
      .selectFrom('jobs')
      .select(['status', 'error_code', 'completed_at'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    expect(row.status).toBe('failed')
    expect(row.error_code).toBe('LEASE_EXPIRED')
    expect(row.completed_at).not.toBeNull()
    expect(reported).toBe(id)
  })
})
