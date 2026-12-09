import { currentSeq, type Executor, type ServiceContext } from '@datum/application'
import { sql } from 'kysely'
import type { AiProvider } from '../provider'
import { type RefreshReport, refreshDerivations } from './derive'
import { discoverHypotheses, emptyHypothesisReport, type HypothesisReport } from './hypotheses'

/** Judge calls after one capture: a few, for what it touched. */
const CHANGE_BUDGET = 3
/** Judge calls for an owner-started Reflect over everything. */
const REFLECT_BUDGET = 12

export interface UnderstandReport {
  rules: RefreshReport
  hypotheses: HypothesisReport
}

/**
 * Runs after knowledge changes: exact rules and truth maintenance over everything, then
 * hypotheses only around the identities the new changesets touched (never the owner, who is in
 * every capture). What has been processed is remembered, so a queued run that finds nothing new
 * does no model work.
 */
export async function understandChanges(
  context: ServiceContext,
  provider: AiProvider | null,
  options: { signal?: AbortSignal } = {},
): Promise<UnderstandReport> {
  const db = context.db
  const since = await processedSeq(db)
  const upTo = await currentSeq(db)
  const rules = await refreshDerivations(db, context.ownerEntityId)
  const focus = await touchedEntities(db, since, context.ownerEntityId)
  const hypotheses = focus.length
    ? await discoverHypotheses(db, context.ownerEntityId, provider, {
        focus,
        budget: CHANGE_BUDGET,
        ...(options.signal ? { signal: options.signal } : {}),
      })
    : emptyHypothesisReport()
  await setProcessedSeq(db, upTo)
  return { rules, hypotheses }
}

/** The owner's Reflect: the same work over the whole graph, with a larger judging budget. */
export async function reflect(
  context: ServiceContext,
  provider: AiProvider | null,
  options: { signal?: AbortSignal } = {},
): Promise<UnderstandReport> {
  const rules = await refreshDerivations(context.db, context.ownerEntityId)
  const hypotheses = await discoverHypotheses(context.db, context.ownerEntityId, provider, {
    budget: REFLECT_BUDGET,
    ...(options.signal ? { signal: options.signal } : {}),
  })
  return { rules, hypotheses }
}

/** Whether changes have been committed since understanding last read. */
export async function understandingBehind(context: ServiceContext): Promise<boolean> {
  return BigInt(await processedSeq(context.db)) < BigInt(await currentSeq(context.db))
}

async function processedSeq(db: Executor): Promise<string> {
  const row = await db
    .selectFrom('understanding_state')
    .select('processed_seq')
    .where('id', '=', 1)
    .executeTakeFirst()
  return row?.processed_seq ?? '0'
}

async function setProcessedSeq(db: Executor, seq: string): Promise<void> {
  await db
    .insertInto('understanding_state')
    .values({ id: 1, processed_seq: seq })
    .onConflict((conflict) =>
      conflict.column('id').doUpdateSet({ processed_seq: seq, updated_at: sql`now()` }),
    )
    .execute()
}

/** Entities named by what changesets after `since` touched: directly, as a claim's subject, or in a connection. */
async function touchedEntities(db: Executor, since: string, ownerId: string): Promise<string[]> {
  const rows = await sql<{ id: string }>`
    WITH touched AS (
      SELECT DISTINCT ci.object_id
        FROM change_items ci
        JOIN changesets c ON c.id = ci.changeset_id
       WHERE c.committed_seq > ${since}::bigint AND ci.object_id IS NOT NULL
    )
    SELECT e.id::text AS id FROM entities e WHERE e.id IN (SELECT object_id FROM touched)
    UNION
    SELECT p.subject_id::text FROM assertions a
      JOIN propositions p ON p.id = a.current_proposition_id
     WHERE a.id IN (SELECT object_id FROM touched) AND p.subject_id IS NOT NULL
    UNION
    SELECT rp.object_id::text FROM relations r
      JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
      JOIN relation_participants rp ON rp.relation_revision_id = rr.id
     WHERE rp.object_id IS NOT NULL
       AND (r.id IN (SELECT object_id FROM touched)
            OR r.id IN (SELECT p.relation_id FROM assertions a
                          JOIN propositions p ON p.id = a.current_proposition_id
                         WHERE a.id IN (SELECT object_id FROM touched)))
  `.execute(db)
  return rows.rows.map((row) => row.id).filter((id) => id !== ownerId)
}
