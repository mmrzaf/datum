import type { ServiceContext } from '@datum/application'
import {
  type DateValue,
  type ExtractedRelation,
  partialDateRange,
  relationTypeBodySchema,
  type Validity,
  type Value,
} from '@datum/contracts'
import type { CatalogSnapshot } from '@datum/database'
import { valueEquals } from '@datum/kernel'
import { sql } from 'kysely'

/** What a note says of a connection, with its participants and values resolved. */
export interface StatedConnection {
  typeKey: string
  roles: Record<string, string>
  properties: ReadonlyArray<{ propertyKey: string; value: Value }>
  modality: ExtractedRelation['modality']
  validity: Validity | null | undefined
  assertedBy: string
}

/** The connection already held that a note says again, and what the note adds to its period. */
export interface Restated {
  relationId: string
  assertionId: string
  revision: number
  status: string
  basis: string
  /** The period with what the note adds, or null when it adds nothing. */
  validity: Validity | null
}

interface Held {
  relation_id: string
  assertion_id: string
  revision: number
  status: string
  basis: string
  modality: string
  from: DateValue | null
  to: DateValue | null
  properties: Array<{ key: string; value: Value }>
}

/**
 * Finds the connection a note is saying again. A mention is not a new job: without a start of its
 * own it speaks of the one already held, whether the note gives no dates, marks it timeless, or
 * only knows that it has ended. A start that cannot belong to what is held is another stint, and
 * two stints are never joined (ADR-048).
 *
 * Only the same person's word is said again; someone else's stays a connection of its own.
 */
export async function restatedConnection(
  context: ServiceContext,
  catalog: CatalogSnapshot,
  stated: StatedConnection,
): Promise<Restated | null> {
  const definition = catalog.byKey.get(stated.typeKey)
  const symmetric = relationTypeBodySchema.safeParse(definition?.body).data?.symmetric === true
  const held = await heldConnections(context, stated, symmetric)
  if (!held.length) return null
  const properties = catalog.propertiesFor(stated.typeKey)
  const required = [...properties].flatMap(([key, rule]) => (rule.optional ? [] : [key]))
  if (required.length || properties.has('core.occurred_at')) {
    const same = held.find((item) => isSameOccurrence(stated, item, required, properties))
    return same ? { ...identify(same), validity: null } : null
  }
  const from = stated.validity?.kind === 'interval' ? (stated.validity.from ?? null) : null
  const to = stated.validity?.kind === 'interval' ? (stated.validity.to ?? null) : null
  const fits = held.filter(
    (item) =>
      item.modality === stated.modality ||
      (item.modality === 'intended' && stated.modality === 'actual' && !item.to),
  )
  if (!from) {
    // The one that still holds, or else the last one that did.
    const mentioned = fits.find((item) => !item.to) ?? fits.at(-1)
    if (!mentioned) return null
    const ends =
      to && !mentioned.to && (!mentioned.from || start(mentioned.from) <= end(to)) ? to : null
    return { ...identify(mentioned), validity: ends ? period(mentioned.from, ends) : null }
  }
  const same = fits.find((item) => {
    // A plan that came true starts when it really did.
    if (item.modality !== stated.modality) return true
    if (item.from) return start(item.from) <= end(from) && start(from) <= end(item.from)
    return !item.to || start(from) <= end(item.to)
  })
  if (!same) return null
  const begun =
    same.from && same.modality === stated.modality && isFiner(same.from, from) ? same.from : from
  return { ...identify(same), validity: period(begun, same.to ?? to) }
}

const identify = (item: Held) => ({
  relationId: item.relation_id,
  assertionId: item.assertion_id,
  revision: item.revision,
  status: item.status,
  basis: item.basis,
})

const start = (date: DateValue): string => partialDateRange(date.value).start
const end = (date: DateValue): string => partialDateRange(date.value).end

/** Whether a date is at least as exact as another that means the same time. */
const isFiner = (date: DateValue, than: DateValue): boolean =>
  date.value.length >= than.value.length

const period = (from: DateValue | null, to: DateValue | null): Validity => ({
  kind: 'interval',
  ...(from ? { from } : {}),
  ...(to ? { to } : {}),
})

const SETTLED = ['core.completed_at', 'core.cancelled_at', 'core.settled']

/**
 * A promise, a debt or a payment happens each time: two promises to one person are two. It is the
 * same one only when what makes it that one is the same (the action, the amount), nothing else
 * the note says differs, and it is still open. What is dated by the day it happened is the same
 * only on the same day.
 */
function isSameOccurrence(
  stated: StatedConnection,
  item: Held,
  required: readonly string[],
  properties: ReadonlyMap<string, unknown>,
): boolean {
  if (item.modality !== stated.modality) return false
  if (item.properties.some(({ key }) => SETTLED.includes(key))) return false
  const given = new Map(stated.properties.map(({ propertyKey, value }) => [propertyKey, value]))
  const known = new Map(item.properties.map(({ key, value }) => [key, value]))
  const agrees = (key: string): boolean => {
    const [a, b] = [given.get(key), known.get(key)]
    return a !== undefined && b !== undefined && sameValue(a, b)
  }
  if (!required.every(agrees)) return false
  if (properties.has('core.occurred_at') && !agrees('core.occurred_at')) return false
  return [...given.keys()].every((key) => !known.has(key) || agrees(key))
}

function sameValue(a: Value, b: Value): boolean {
  if (a.kind === 'text' && b.kind === 'text') {
    const plain = (text: string) =>
      text
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[\s.!]+/g, ' ')
        .trim()
    return plain(a.value) === plain(b.value)
  }
  return valueEquals(a, b)
}

/**
 * Current connections of this type between exactly these, in this person's word, oldest first. For
 * a symmetric type, such as a friendship, it does not matter who was named first.
 */
async function heldConnections(
  context: ServiceContext,
  stated: StatedConnection,
  symmetric: boolean,
): Promise<Held[]> {
  const roles = Object.entries(stated.roles)
  if (!roles.length) return []
  const wanted = roles.map(([role, id]) => sql`(${role}::text, ${id}::uuid)`)
  const rows = await sql<Held>`
    SELECT r.id::text AS relation_id, a.id::text AS assertion_id, a.current_revision AS revision,
           ar.status, ar.basis, ar.modality, ar.valid_from AS "from", ar.valid_to AS "to",
           COALESCE((
             SELECT json_agg(json_build_object('key', pd.key, 'value', v.payload))
               FROM propositions pp
               JOIN assertions pa ON pa.current_proposition_id = pp.id
               JOIN assertion_revisions pr ON pr.assertion_id = pa.id AND pr.revision = pa.current_revision
               JOIN definitions pd ON pd.id = pp.definition_id
               JOIN "values" v ON v.id = pp.value_id
              WHERE pp.kind = 'property' AND pp.subject_id = r.id
                AND pr.status <> 'retracted' AND pr.polarity = 'positive'
           ), '[]'::json) AS properties
      FROM relations r
      JOIN definitions d ON d.id = r.definition_id
      JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
      JOIN propositions p ON p.relation_revision_id = rr.id AND p.kind = 'relation'
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
     WHERE d.key = ${stated.typeKey}
       AND ar.status <> 'retracted' AND ar.polarity = 'positive'
       AND COALESCE(ar.asserted_by_id, ${context.ownerEntityId}) = ${stated.assertedBy}
       AND (SELECT count(*) FROM relation_participants rp WHERE rp.relation_revision_id = rr.id) = ${roles.length}
       AND NOT EXISTS (
         SELECT 1 FROM (VALUES ${sql.join(wanted)}) AS wanted(role_key, object_id)
          WHERE NOT EXISTS (
            SELECT 1 FROM relation_participants rp
             WHERE rp.relation_revision_id = rr.id
               AND rp.object_id = wanted.object_id
               AND (${symmetric} OR rp.role_key = wanted.role_key)
          )
       )
     ORDER BY ar.valid_from_date NULLS FIRST, ar.valid_to_date NULLS LAST, r.created_at, r.id
  `.execute(context.db)
  return rows.rows
}
