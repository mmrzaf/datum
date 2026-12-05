import type { Database } from '@datum/database'
import { lockChangesetSequence, nextChangesetSeq } from '@datum/database'
import type { Kysely, Transaction } from 'kysely'
import { sql } from 'kysely'
import type { AffectedObject, ServiceWarning } from './context.js'
import { hashObject, newId } from './ids.js'

export type Executor = Kysely<Database> | Transaction<Database>

export interface ChangeItem {
  kind: string
  objectId?: string | undefined
  label?: string | undefined
  payload?: unknown
}

export class ChangeRecorder {
  readonly items: ChangeItem[] = []
  readonly affected = new Map<string, AffectedObject>()
  readonly warnings: ServiceWarning[] = []

  record(item: ChangeItem): void {
    this.items.push(item)
  }

  affect(object: AffectedObject): void {
    this.affected.set(object.id, object)
  }

  warn(code: string, message: string): void {
    if (!this.warnings.some((warning) => warning.code === code && warning.message === message)) {
      this.warnings.push({ code, message })
    }
  }
}

export interface ChangesetOptions {
  actorId: string
  kind: string
  idempotencyKey: string
  request: unknown
  note?: string
  metadata?: Record<string, unknown>
}

export interface StartedChangeset {
  changesetId: string
  committedSeq: string
  requestHash: string
}

export interface CommitResult {
  changesetId: string
  committedSeq: string
  committedAt: Date
  affectedObjects: AffectedObject[]
  warnings: ServiceWarning[]
}

export interface ExistingChangeset {
  id: string
  requestHash: string | null
  result: unknown
}

export async function findChangeset(
  db: Executor,
  actorId: string,
  idempotencyKey: string,
): Promise<ExistingChangeset | null> {
  const row = await db
    .selectFrom('changesets')
    .select(['id', 'request_hash', 'result'])
    .where('actor_id', '=', actorId)
    .where('idempotency_key', '=', idempotencyKey)
    .executeTakeFirst()
  if (!row) return null
  return { id: row.id, requestHash: row.request_hash, result: row.result }
}

/**
 * Allocate the changeset sequence and insert its ledger row before any
 * canonical rows reference it. The transaction-scoped advisory lock is held
 * until commit, so commit order and sequence order agree.
 */
export async function startChangeset(
  tx: Transaction<Database>,
  options: ChangesetOptions,
): Promise<StartedChangeset> {
  const requestHash = hashObject(options.request)
  await lockChangesetSequence(tx)
  const seq = await nextChangesetSeq(tx)
  const changesetId = newId()
  await tx
    .insertInto('changesets')
    .values({
      id: changesetId,
      actor_id: options.actorId,
      kind: options.kind,
      idempotency_key: options.idempotencyKey,
      request_hash: requestHash,
      committed_seq: seq,
      note: options.note ?? null,
      metadata: JSON.stringify(options.metadata ?? {}),
      result: JSON.stringify({ pending: true }),
    })
    .execute()
  return { changesetId, committedSeq: seq, requestHash }
}

export async function finishChangeset(
  tx: Transaction<Database>,
  started: StartedChangeset,
  recorder: ChangeRecorder,
  extraResult: Record<string, unknown> = {},
): Promise<CommitResult> {
  const affectedObjects = [...recorder.affected.values()]
  const committedAt = new Date()
  const result = {
    committedSeq: started.committedSeq,
    committedAt: committedAt.toISOString(),
    affectedObjects,
    warnings: recorder.warnings,
    ...extraResult,
  }
  await tx
    .updateTable('changesets')
    .set({ committed_at: sql`now()`, result: JSON.stringify(result) })
    .where('id', '=', started.changesetId)
    .execute()
  let ordinal = 0
  for (const item of recorder.items) {
    await tx
      .insertInto('change_items')
      .values({
        changeset_id: started.changesetId,
        ordinal,
        kind: item.kind,
        object_id: item.objectId ?? null,
        label: item.label ?? null,
        payload: JSON.stringify(item.payload ?? {}),
      })
      .execute()
    ordinal += 1
  }
  return {
    changesetId: started.changesetId,
    committedSeq: started.committedSeq,
    committedAt,
    affectedObjects,
    warnings: recorder.warnings,
  }
}

export function assertIdempotencyPayload(existing: ExistingChangeset, requestHash: string): void {
  if (existing.requestHash && existing.requestHash !== requestHash) {
    const error = new Error(
      'An operation with this idempotency key already exists with a different payload',
    )
    Object.assign(error, { code: 'IDEMPOTENCY_MISMATCH' })
    throw error
  }
}

export async function currentSeq(db: Executor): Promise<string> {
  const row = await sql<{ seq: string }>`
    SELECT COALESCE(max(committed_seq), 0)::text AS seq FROM changesets
  `.execute(db)
  return row.rows[0]?.seq ?? '0'
}
