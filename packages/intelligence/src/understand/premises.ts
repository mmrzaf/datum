import type { Executor } from '@datum/application'
import { type RawBuilder, sql } from 'kysely'

/**
 * What a derivation may rest on: the current revision of a claim the owner holds as fact.
 * Accepted, positive, actual, and asserted by the owner or by no one else; a report from someone
 * else, an intention, a possibility or a guess is never a premise, and neither is anything Datum
 * derived, because derivations are not claims. `ar` is the assertion revision being tested.
 */
export function ownerHeld(ownerId: string): RawBuilder<boolean> {
  return sql<boolean>`(
    ar.status = 'accepted' AND ar.polarity = 'positive' AND ar.modality = 'actual'
    AND (ar.asserted_by_id IS NULL OR ar.asserted_by_id = ${ownerId})
  )`
}

/**
 * One row per participant of each current connection of the given types that the owner holds,
 * with the revision of the claim it exists and the period it holds (`held`).
 */
export function heldConnections(ownerId: string, types: readonly string[]): RawBuilder<unknown> {
  return sql`held AS (
    SELECT r.id AS relation_id, d.key AS type, ar.id AS revision_id, ar.validity_kind,
           ar.valid_from_date AS from_date, ar.valid_to_date AS to_date,
           ar.valid_from, ar.valid_to,
           rp.role_key, rp.object_id
      FROM relations r
      JOIN definitions d ON d.id = r.definition_id
      JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
      JOIN propositions p ON p.relation_revision_id = rr.id AND p.kind = 'relation'
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN relation_participants rp ON rp.relation_revision_id = rr.id AND rp.object_id IS NOT NULL
     WHERE d.key IN (${sql.join(types.map((type) => sql`${type}`))})
       AND ${ownerHeld(ownerId)}
  )`
}

/**
 * Pairs already connected by any of these types, in any status or polarity but retracted: what
 * the owner recorded, including "not true", is never offered again as something to find.
 */
export async function connectedPairs(db: Executor, types: readonly string[]): Promise<Set<string>> {
  const rows = await sql<{ first: string; second: string }>`
    SELECT DISTINCT LEAST(x.object_id, y.object_id)::text AS first,
                    GREATEST(x.object_id, y.object_id)::text AS second
      FROM relations r
      JOIN definitions d ON d.id = r.definition_id
      JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
      JOIN propositions p ON p.relation_revision_id = rr.id AND p.kind = 'relation'
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN relation_participants x ON x.relation_revision_id = rr.id
      JOIN relation_participants y ON y.relation_revision_id = rr.id
     WHERE d.key IN (${sql.join(types.map((type) => sql`${type}`))})
       AND ar.status <> 'retracted'
       AND x.object_id IS NOT NULL AND y.object_id IS NOT NULL AND x.object_id < y.object_id
  `.execute(db)
  return new Set(rows.rows.map((row) => `${row.first} ${row.second}`))
}

export function pairKey(a: string, b: string): string {
  return a < b ? `${a} ${b}` : `${b} ${a}`
}
