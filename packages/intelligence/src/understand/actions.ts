import { runCommands, type ServiceContext } from '@datum/application'
import { DatumError, type KnowledgeCommand } from '@datum/contracts'
import { sql } from 'kysely'
import type { Conclusion } from './types'

const LATER_DAYS = 30

async function openDerivation(context: ServiceContext, id: string) {
  const row = await context.db
    .selectFrom('derivations')
    .select(['id', 'state', 'conclusion', 'explanation'])
    .where('id', '=', id)
    .executeTakeFirst()
  if (!row) throw new DatumError('NOT_FOUND', 'Nothing to look at here')
  if (row.state !== 'current') {
    throw new DatumError('CONFLICT', 'This has already been settled')
  }
  const conclusion = (typeof row.conclusion === 'string'
    ? JSON.parse(row.conclusion)
    : row.conclusion) as unknown as Conclusion
  return { ...row, conclusion }
}

/**
 * The owner holds the conclusion true: it is recorded as the owner's own claim, with the inferred
 * basis and the words its premises came from as evidence.
 */
export async function confirmDerivation(context: ServiceContext, id: string): Promise<void> {
  const { conclusion } = await openDerivation(context, id)
  const assertionId = await recordConnection(context, id, conclusion, 'confirm')
  await settle(context, id, 'confirmed', assertionId)
}

/**
 * The owner holds the conclusion false. That is the owner's own knowledge, a negative claim, so
 * it is kept with everything else, moves with merges and stops the same conclusion being offered
 * again.
 */
export async function rejectDerivation(context: ServiceContext, id: string): Promise<void> {
  const { conclusion } = await openDerivation(context, id)
  const assertionId = await recordConnection(context, id, conclusion, 'reject')
  await settle(context, id, 'rejected', assertionId)
}

/** Out of sight for a while; it comes back if it still holds. */
export async function postponeDerivation(context: ServiceContext, id: string): Promise<void> {
  await openDerivation(context, id)
  await context.db
    .updateTable('derivations')
    .set({
      snoozed_until: sql`now() + make_interval(days => ${LATER_DAYS})`,
      updated_at: sql`now()`,
    })
    .where('id', '=', id)
    .execute()
}

async function recordConnection(
  context: ServiceContext,
  id: string,
  conclusion: Conclusion,
  action: 'confirm' | 'reject',
): Promise<string> {
  const confirming = action === 'confirm'
  const evidence = confirming
    ? (
        await sql<{
          source_revision_id: string
          start_offset: number | null
          end_offset: number | null
          excerpt: string
        }>`
            SELECT DISTINCT ev.source_revision_id, ev.start_offset, ev.end_offset, ev.excerpt
              FROM derivation_premises dp
              JOIN evidence ev ON ev.assertion_revision_id = dp.assertion_revision_id
             WHERE dp.derivation_id = ${id}
             ORDER BY ev.source_revision_id, ev.start_offset NULLS FIRST, ev.excerpt
             LIMIT 50
          `.execute(context.db)
      ).rows
    : []
  const hasPeriod = confirming && (conclusion.from || conclusion.to)
  const command: KnowledgeCommand = {
    kind: 'recordRelation',
    typeKey: conclusion.type,
    roles: Object.fromEntries(
      Object.entries(conclusion.roles).map(([role, entityId]) => [role, { entityId }]),
    ),
    // Confirming endorses what Datum worked out; "not true" is the owner's own statement.
    basis: confirming ? 'inferred' : 'stated',
    status: 'accepted',
    modality: 'actual',
    polarity: confirming ? 'positive' : 'negative',
    assertedById: context.ownerEntityId,
    ...(hasPeriod
      ? {
          validity: {
            kind: 'interval' as const,
            ...(conclusion.from ? { from: conclusion.from } : {}),
            ...(conclusion.to ? { to: conclusion.to } : {}),
          },
        }
      : {}),
    evidence: evidence.map((row) => ({
      sourceRevisionId: row.source_revision_id,
      ...(row.start_offset !== null && row.end_offset !== null
        ? { start: row.start_offset, end: row.end_offset }
        : {}),
      excerpt: row.excerpt,
      relation: 'supports' as const,
    })),
  }
  const outcome = await runCommands(context, {
    idempotencyKey: `derivation-${action}-${id}`,
    commands: [command],
  })
  const relationId = outcome.affectedObjects.find((object) => object.kind === 'relation')?.id
  const assertion = relationId
    ? await context.db
        .selectFrom('assertions as a')
        .innerJoin('propositions as p', 'p.id', 'a.current_proposition_id')
        .select('a.id')
        .where('p.relation_id', '=', relationId)
        .executeTakeFirst()
    : undefined
  if (!assertion) throw new Error('The connection was recorded without a claim')
  return assertion.id
}

async function settle(
  context: ServiceContext,
  id: string,
  state: 'confirmed' | 'rejected',
  assertionId: string | null,
): Promise<void> {
  await context.db
    .updateTable('derivations')
    .set({ state, assertion_id: assertionId, state_reason: null, updated_at: sql`now()` })
    .where('id', '=', id)
    .execute()
}
