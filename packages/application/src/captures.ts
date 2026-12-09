import type { CaptureRequest } from '@datum/contracts'
import { sql } from 'kysely'
import {
  assertIdempotencyPayload,
  ChangeRecorder,
  findChangeset,
  finishChangeset,
  startChangeset,
} from './changeset'
import type { ServiceContext } from './context'
import { hashObject, newId, sha256 } from './ids'

export interface CaptureResult {
  sourceId: string
  sourceRevisionId: string
  changesetId: string
  committedSeq: string
  threadId: string | null
  idempotentReplay: boolean
}

export function sourceTitle(text: string, provided?: string): string {
  if (provided?.trim()) return provided.trim().slice(0, 300)
  const firstLine = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0)
  if (!firstLine) return 'Capture'
  return firstLine.length > 120 ? `${firstLine.slice(0, 119).trimEnd()}…` : firstLine
}

export async function captureSource(
  context: ServiceContext,
  request: CaptureRequest & { idempotencyKey: string },
): Promise<CaptureResult> {
  const text = request.text
  if (!text.trim()) throw new Error('Capture text is empty')
  const recordedAt = request.recordedAt ? new Date(request.recordedAt) : new Date()
  if (recordedAt.getTime() > Date.now() + 5 * 60_000) {
    const error = new Error('A capture cannot be recorded in the future')
    Object.assign(error, { code: 'VALIDATION' })
    throw error
  }
  const requestHash = hashObject(request)
  const existing = await findChangeset(context.db, context.actorId, request.idempotencyKey)
  if (existing) {
    assertIdempotencyPayload(existing, requestHash)
    const result = existing.result as {
      sourceId?: string
      sourceRevisionId?: string
      committedSeq?: string
      threadId?: string
    } | null
    if (result?.sourceId && result.sourceRevisionId) {
      let threadId = result.threadId ?? null
      if (!threadId) {
        const row = await sql<{ thread_id: string | null }>`
          SELECT thread_id FROM sources WHERE id = ${result.sourceId}
        `.execute(context.db)
        threadId = row.rows[0]?.thread_id ?? null
      }
      return {
        sourceId: result.sourceId,
        sourceRevisionId: result.sourceRevisionId,
        changesetId: existing.id,
        committedSeq: result.committedSeq ?? '0',
        threadId,
        idempotentReplay: true,
      }
    }
  }

  return context.db
    .transaction()
    .execute(async (tx) => {
      const started = await startChangeset(tx, {
        actorId: context.actorId,
        kind: 'capture',
        idempotencyKey: request.idempotencyKey,
        request,
        metadata: {
          sourceKind: request.sourceKind,
          timezone: request.clientTimezone ?? context.timezone,
          locale: request.locale ?? context.locale,
        },
      })
      const changesetId = started.changesetId
      const recorder = new ChangeRecorder()
      const sourceId = newId()
      const sourceRevisionId = newId()
      const title = sourceTitle(text, request.title)
      const contentHash = sha256(text)
      let threadId = request.threadId ?? null
      if (threadId) {
        const thread = await tx
          .selectFrom('capture_threads')
          .select('id')
          .where('id', '=', threadId)
          .executeTakeFirst()
        if (!thread) {
          const error = new Error('Capture thread not found')
          Object.assign(error, { code: 'NOT_FOUND' })
          throw error
        }
        await tx
          .updateTable('capture_threads')
          .set({ updated_at: sql`now()` })
          .where('id', '=', threadId)
          .execute()
      } else {
        threadId = newId()
        await tx
          .insertInto('capture_threads')
          .values({ id: threadId, title: title.slice(0, 200) })
          .execute()
      }
      const contextObjectIds = request.contextObjectIds ?? []
      await tx.insertInto('objects').values({ id: sourceId, kind: 'source' }).execute()
      await tx
        .insertInto('sources')
        .values({
          id: sourceId,
          kind: request.sourceKind,
          title,
          current_revision: 1,
          created_changeset_id: changesetId,
          thread_id: threadId,
          context_object_ids: contextObjectIds,
        })
        .execute()
      await tx
        .insertInto('source_revisions')
        .values({
          id: sourceRevisionId,
          source_id: sourceId,
          revision: 1,
          content_text: text,
          content_hash: contentHash,
          media_type: 'text/plain',
          byte_size: Buffer.byteLength(text, 'utf8'),
          metadata: JSON.stringify({
            recordedAt: recordedAt.toISOString(),
            timezone: request.clientTimezone ?? context.timezone,
            locale: request.locale ?? context.locale,
            threadId,
            contextObjectIds,
          }),
          changeset_id: changesetId,
        })
        .execute()
      for (const artifactId of request.attachmentIds ?? []) {
        const updated = await tx
          .updateTable('artifacts')
          .set({ source_revision_id: sourceRevisionId, status: 'ready' })
          .where('id', '=', artifactId)
          .where('status', '=', 'staged')
          .executeTakeFirst()
        if (Number(updated.numUpdatedRows) === 0) {
          const error = new Error(`Staged attachment ${artifactId} was not found`)
          Object.assign(error, { code: 'NOT_FOUND' })
          throw error
        }
      }
      recorder.record({
        kind: 'source',
        objectId: sourceId,
        label: title,
        payload: { sourceRevisionId, characters: Array.from(text).length },
      })
      recorder.affect({ id: sourceId, kind: 'source', label: title })
      const committed = await finishChangeset(tx, started, recorder, {
        sourceId,
        sourceRevisionId,
        threadId,
      })
      return {
        sourceId,
        sourceRevisionId,
        changesetId: committed.changesetId,
        committedSeq: committed.committedSeq,
        threadId,
        idempotentReplay: false,
      }
    })
    .catch(async (error: unknown) => {
      if ((error as { code?: string }).code !== '23505') throw error
      const raced = await findChangeset(context.db, context.actorId, request.idempotencyKey)
      if (!raced) throw error
      assertIdempotencyPayload(raced, requestHash)
      const result = raced.result as {
        sourceId?: string
        sourceRevisionId?: string
        committedSeq?: string
        threadId?: string
      } | null
      if (!result?.sourceId || !result.sourceRevisionId) throw error
      let threadId = result.threadId ?? null
      if (!threadId) {
        const row = await sql<{ thread_id: string | null }>`
          SELECT thread_id FROM sources WHERE id = ${result.sourceId}
        `.execute(context.db)
        threadId = row.rows[0]?.thread_id ?? null
      }
      return {
        sourceId: result.sourceId,
        sourceRevisionId: result.sourceRevisionId,
        changesetId: raced.id,
        committedSeq: result.committedSeq ?? '0',
        threadId,
        idempotentReplay: true,
      }
    })
}

export async function sourceRevisionText(
  context: ServiceContext,
  sourceRevisionId: string,
): Promise<{ text: string; title: string; sourceId: string } | null> {
  const row = await sql<{ content_text: string | null; title: string; source_id: string }>`
    SELECT sr.content_text, s.title, s.id AS source_id
      FROM source_revisions sr
      JOIN sources s ON s.id = sr.source_id
     WHERE sr.id = ${sourceRevisionId}
  `.execute(context.db)
  const first = row.rows[0]
  if (!first) return null
  return { text: first.content_text ?? '', title: first.title, sourceId: first.source_id }
}
