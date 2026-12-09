import { currentSeq, type Executor } from '@datum/application'
import { sql } from 'kysely'
import { connectedPairs, ownerHeld, pairKey } from './premises'
import { PERSONAL_TYPES, RULES } from './rules'
import { conclusionKey, type Derived, participantsOf } from './types'

export interface RefreshReport {
  created: number
  revived: number
  withdrawn: number
}

/**
 * Brings the derived tier in line with what the owner holds now. Every exact rule runs over the
 * whole graph (cheap at personal scale, and a rule's output can never be stale this way); a rule
 * conclusion no longer produced is withdrawn. Then any derivation, hypotheses included, whose
 * premises are no longer current claims the owner holds is withdrawn too, and so is a hypothesis
 * about two people whose connection has since been recorded. Withdrawn derivations
 * are kept, and a confirmed one keeps its owner's claim but is marked when its premises change.
 */
export async function refreshDerivations(db: Executor, ownerId: string): Promise<RefreshReport> {
  const produced: Derived[] = []
  for (const rule of RULES) produced.push(...(await rule.derive(db, ownerId)))
  const seq = await currentSeq(db)
  const report: RefreshReport = { created: 0, revived: 0, withdrawn: 0 }
  const producedKeys = new Set<string>()
  for (const derived of produced) {
    const key = conclusionKey(derived.conclusion)
    producedKeys.add(key)
    const outcome = await storeDerivation(db, derived, key, seq)
    if (outcome === 'created') report.created += 1
    if (outcome === 'revived') report.revived += 1
  }
  const ruleKeys = RULES.map((rule) => rule.key)
  const stale = await db
    .selectFrom('derivations')
    .select(['id', 'conclusion_key'])
    .where('kind', '=', 'rule')
    .where('state', '=', 'current')
    .where('rule_key', 'in', ruleKeys)
    .execute()
  const gone = stale.filter((row) => !producedKeys.has(row.conclusion_key)).map((row) => row.id)
  report.withdrawn += await withdraw(db, gone, 'What it followed from has changed')
  report.withdrawn += await withdrawUnsupported(db, ownerId)
  report.withdrawn += await withdrawRecorded(db)
  return report
}

/** A suggestion that two people know each other says nothing once a note records how they do. */
async function withdrawRecorded(db: Executor): Promise<number> {
  const open = await db
    .selectFrom('derivations')
    .select(['id', 'conclusion'])
    .where('kind', '=', 'hypothesis')
    .where('state', 'in', ['current', 'unsupported'])
    .execute()
  if (!open.length) return 0
  const known = await connectedPairs(db, PERSONAL_TYPES)
  const recorded = open.filter((row) => {
    const { roles } = (
      typeof row.conclusion === 'string' ? JSON.parse(row.conclusion) : row.conclusion
    ) as { roles: Record<string, string> }
    return !!roles.subject && !!roles.contact && known.has(pairKey(roles.subject, roles.contact))
  })
  return withdraw(
    db,
    recorded.map((row) => row.id),
    'Now recorded in a note',
  )
}

/**
 * Inserts a derivation or brings an existing one up to date. A conclusion the owner confirmed
 * stays confirmed. A hypothesis carries what the judge was shown (`judgedOn`) and whether it
 * found support; an unsupported one is kept but never offered.
 */
export async function storeDerivation(
  db: Executor,
  derived: Derived,
  key: string,
  seq: string,
  judgement: { judgedOn: string; unsupported: boolean } | null = null,
): Promise<'created' | 'revived' | 'updated' | 'unchanged'> {
  const existing = await db
    .selectFrom('derivations')
    .select(['id', 'state', 'label', 'explanation', 'judged_on'])
    .where('conclusion_key', '=', key)
    .executeTakeFirst()
  const premises = [...new Set(derived.premises)].sort()
  const state = judgement?.unsupported ? 'unsupported' : 'current'
  const stateReason = judgement?.unsupported ? 'Not supported by what you know' : null
  const fields = {
    kind: derived.kind,
    rule_key: derived.ruleKey,
    rule_version: derived.ruleVersion,
    conclusion: JSON.stringify(derived.conclusion),
    participant_ids: participantsOf(derived.conclusion),
    explanation: derived.explanation,
    label: derived.label,
    score: derived.score,
    premise_count: premises.length,
    judged_on: judgement?.judgedOn ?? null,
    state,
    state_reason: stateReason,
    computed_seq: seq,
  } as const
  if (!existing) {
    const inserted = await db
      .insertInto('derivations')
      .values({ ...fields, conclusion_key: key })
      .returning('id')
      .executeTakeFirstOrThrow()
    await setPremises(db, inserted.id, premises)
    return 'created'
  }
  if (existing.state === 'confirmed') return 'unchanged'
  const current = (
    await db
      .selectFrom('derivation_premises')
      .select('assertion_revision_id')
      .where('derivation_id', '=', existing.id)
      .execute()
  )
    .map((row) => row.assertion_revision_id)
    .sort()
  const same =
    current.join() === premises.join() &&
    existing.state === state &&
    existing.label === derived.label &&
    existing.explanation === derived.explanation &&
    existing.judged_on === fields.judged_on
  if (same) return 'unchanged'
  await db
    .updateTable('derivations')
    .set({ ...fields, updated_at: sql`now()` })
    .where('id', '=', existing.id)
    .execute()
  await setPremises(db, existing.id, premises)
  return existing.state === 'current' ? 'updated' : 'revived'
}

async function setPremises(db: Executor, derivationId: string, premises: readonly string[]) {
  await db.deleteFrom('derivation_premises').where('derivation_id', '=', derivationId).execute()
  if (!premises.length) return
  await db
    .insertInto('derivation_premises')
    .values(premises.map((id) => ({ derivation_id: derivationId, assertion_revision_id: id })))
    .execute()
}

async function withdraw(db: Executor, ids: readonly string[], reason: string): Promise<number> {
  if (!ids.length) return 0
  await db
    .updateTable('derivations')
    .set({ state: 'withdrawn', state_reason: reason, updated_at: sql`now()` })
    .where('id', 'in', ids)
    .execute()
  return ids.length
}

/**
 * Derivations resting on something the owner no longer holds: a premise revised, retracted,
 * deleted, or no longer the claim's current revision. Current ones are withdrawn; confirmed ones
 * keep the owner's claim and are marked so the owner can look again.
 */
async function withdrawUnsupported(db: Executor, ownerId: string): Promise<number> {
  const rows = await sql<{ id: string; state: string }>`
    SELECT dv.id, dv.state
      FROM derivations dv
     WHERE dv.state IN ('current', 'confirmed')
       AND (
         (SELECT count(*) FROM derivation_premises dp WHERE dp.derivation_id = dv.id) < dv.premise_count
         OR EXISTS (
           SELECT 1 FROM derivation_premises dp
             JOIN assertion_revisions ar ON ar.id = dp.assertion_revision_id
             JOIN assertions a ON a.id = ar.assertion_id
            WHERE dp.derivation_id = dv.id
              AND (a.current_revision <> ar.revision OR NOT ${ownerHeld(ownerId)})
         )
       )
  `.execute(db)
  const current = rows.rows.filter((row) => row.state === 'current').map((row) => row.id)
  const confirmed = rows.rows.filter((row) => row.state === 'confirmed').map((row) => row.id)
  if (confirmed.length) {
    await db
      .updateTable('derivations')
      .set({ state_reason: 'What it followed from has changed', updated_at: sql`now()` })
      .where('id', 'in', confirmed)
      .where('state_reason', 'is', null)
      .execute()
  }
  return withdraw(db, current, 'What it rested on has changed')
}
