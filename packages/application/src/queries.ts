import { type AssertionStatus, type Validity, type Value, valueSchema } from '@datum/contracts'
import { sql } from 'kysely'
import type { Executor } from './changeset'

export interface CurrentPropertyClaim {
  assertionId: string
  revisionId: string
  revision: number
  subjectId: string
  propertyKey: string
  value: Value
  basis: string
  status: AssertionStatus
  modality: string
  polarity: string
  validity: Validity
  assertedById: string | null
}

function parseValue(payload: unknown): Value {
  return valueSchema.parse(typeof payload === 'string' ? JSON.parse(payload) : payload)
}

function parseValidity(row: {
  validity_kind: 'atemporal' | 'interval' | 'unknown'
  valid_from: unknown
  valid_to: unknown
  approximate: boolean
}): Validity {
  if (row.validity_kind === 'atemporal') return { kind: 'atemporal' }
  if (row.validity_kind === 'unknown') return { kind: 'unknown' }
  return {
    kind: 'interval',
    ...(row.valid_from ? { from: JSON.parse(JSON.stringify(row.valid_from)) } : {}),
    ...(row.valid_to ? { to: JSON.parse(JSON.stringify(row.valid_to)) } : {}),
    ...(row.approximate ? { approximate: true } : {}),
  }
}

export async function currentPropertyClaims(
  db: Executor,
  options: {
    subjectIds: readonly string[]
    propertyKeys?: readonly string[]
    statuses?: readonly AssertionStatus[]
    modalities?: readonly string[]
  },
): Promise<CurrentPropertyClaim[]> {
  if (options.subjectIds.length === 0) return []
  const statuses = options.statuses ?? ['accepted']
  const modalities = options.modalities ?? ['actual']
  const subjectList = sql.join(
    options.subjectIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  )
  const keyFilter = options.propertyKeys?.length
    ? sql`AND d.key IN (${sql.join(
        options.propertyKeys.map((key) => sql`${key}`),
        sql`, `,
      )})`
    : sql``
  const statusFilter = sql`AND ar.status IN (${sql.join(
    statuses.map((status) => sql`${status}`),
    sql`, `,
  )})`
  const modalityFilter = sql`AND ar.modality IN (${sql.join(
    modalities.map((modality) => sql`${modality}`),
    sql`, `,
  )})`
  const rows = await sql<{
    assertion_id: string
    revision_id: string
    revision: number
    subject_id: string
    property_key: string
    payload: unknown
    basis: string
    status: AssertionStatus
    modality: string
    polarity: string
    validity_kind: 'atemporal' | 'interval' | 'unknown'
    valid_from: unknown
    valid_to: unknown
    approximate: boolean
    asserted_by_id: string | null
  }>`
    SELECT a.id AS assertion_id, ar.id AS revision_id, ar.revision, p.subject_id, d.key AS property_key,
           v.payload, ar.basis, ar.status, ar.modality, ar.polarity,
           ar.validity_kind, ar.valid_from, ar.valid_to, ar.approximate, ar.asserted_by_id
      FROM propositions p
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN definitions d ON d.id = p.definition_id
      JOIN values v ON v.id = p.value_id
     WHERE p.kind = 'property'
       AND p.subject_id IN (${subjectList})
       ${keyFilter}
       AND ar.polarity = 'positive'
       ${statusFilter}
       ${modalityFilter}
     ORDER BY ar.created_at DESC
  `.execute(db)
  return rows.rows.map((row) => ({
    assertionId: row.assertion_id,
    revisionId: row.revision_id,
    revision: row.revision,
    subjectId: row.subject_id,
    propertyKey: row.property_key,
    value: parseValue(row.payload),
    basis: row.basis,
    status: row.status,
    modality: row.modality,
    polarity: row.polarity,
    validity: parseValidity(row),
    assertedById: row.asserted_by_id,
  }))
}

export interface CurrentRelationExistence {
  relationId: string
  revisionId: string
  definitionKey: string
  assertionId: string
  basis: string
  status: AssertionStatus
  modality: string
  polarity: string
  validity: Validity
  assertedById: string | null
}

export async function currentRelationExistence(
  db: Executor,
  options: {
    relationIds?: readonly string[]
    definitionKeys?: readonly string[]
    statuses?: readonly AssertionStatus[]
    modalities?: readonly string[]
    /** Among several claims of one relation, the owner's is the one returned. */
    ownerId?: string
  },
): Promise<CurrentRelationExistence[]> {
  const statuses = options.statuses ?? ['accepted']
  const modalities = options.modalities ?? ['actual']
  const relationFilter = options.relationIds?.length
    ? sql`AND r.id IN (${sql.join(
        options.relationIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`
    : sql``
  const keyFilter = options.definitionKeys?.length
    ? sql`AND d.key IN (${sql.join(
        options.definitionKeys.map((key) => sql`${key}`),
        sql`, `,
      )})`
    : sql``
  const statusFilter = sql`AND ar.status IN (${sql.join(
    statuses.map((status) => sql`${status}`),
    sql`, `,
  )})`
  const modalityFilter = sql`AND ar.modality IN (${sql.join(
    modalities.map((modality) => sql`${modality}`),
    sql`, `,
  )})`
  const rows = await sql<{
    relation_id: string
    revision_id: string
    definition_key: string
    assertion_id: string
    basis: string
    status: AssertionStatus
    modality: string
    polarity: string
    validity_kind: 'atemporal' | 'interval' | 'unknown'
    valid_from: unknown
    valid_to: unknown
    approximate: boolean
    asserted_by_id: string | null
  }>`
    SELECT r.id AS relation_id, rr.id AS revision_id, d.key AS definition_key,
           a.id AS assertion_id, ar.basis, ar.status, ar.modality, ar.polarity,
           ar.validity_kind, ar.valid_from, ar.valid_to, ar.approximate, ar.asserted_by_id
      FROM relations r
      JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
      JOIN definitions d ON d.id = r.definition_id
      JOIN propositions p ON p.kind = 'relation' AND p.relation_revision_id = rr.id
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
     WHERE ar.polarity = 'positive'
       ${relationFilter}
       ${keyFilter}
       ${statusFilter}
       ${modalityFilter}
     ORDER BY ${
       options.ownerId
         ? sql`(ar.asserted_by_id IS NULL OR ar.asserted_by_id = ${options.ownerId}::uuid) DESC,`
         : sql``
     } ar.created_at DESC, r.id
  `.execute(db)
  const byRelation = new Map<string, CurrentRelationExistence>()
  for (const row of rows.rows) {
    if (byRelation.has(row.relation_id)) continue
    byRelation.set(row.relation_id, {
      relationId: row.relation_id,
      revisionId: row.revision_id,
      definitionKey: row.definition_key,
      assertionId: row.assertion_id,
      basis: row.basis,
      status: row.status,
      modality: row.modality,
      polarity: row.polarity,
      validity: parseValidity(row),
      assertedById: row.asserted_by_id,
    })
  }
  return [...byRelation.values()]
}

export interface EvidenceForAssertion {
  id: string
  assertionId: string
  sourceId: string
  excerpt: string
  start: number | null
  end: number | null
  relation: string
}

export async function evidenceForAssertions(
  db: Executor,
  assertionIds: readonly string[],
  limit = 200,
): Promise<Map<string, EvidenceForAssertion[]>> {
  const map = new Map<string, EvidenceForAssertion[]>()
  if (assertionIds.length === 0) return map
  const rows = await sql<{
    id: string
    assertion_id: string
    source_id: string
    excerpt: string
    start_offset: number | null
    end_offset: number | null
    relation: string
  }>`
    SELECT e.id, ar.assertion_id, sr.source_id, e.excerpt,
           e.start_offset, e.end_offset, e.relation
      FROM evidence e
      JOIN assertion_revisions ar ON ar.id = e.assertion_revision_id
      JOIN assertions a ON a.id = ar.assertion_id AND a.current_revision = ar.revision
      JOIN source_revisions sr ON sr.id = e.source_revision_id
     WHERE ar.assertion_id IN (${sql.join(
       assertionIds.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
     ORDER BY e.created_at ASC
     LIMIT ${limit}
  `.execute(db)
  for (const row of rows.rows) {
    const list = map.get(row.assertion_id) ?? []
    list.push({
      id: row.id,
      assertionId: row.assertion_id,
      sourceId: row.source_id,
      excerpt: row.excerpt,
      start: row.start_offset,
      end: row.end_offset,
      relation: row.relation,
    })
    map.set(row.assertion_id, list)
  }
  return map
}

export interface ParticipantRow {
  relationId: string
  revisionId: string
  roleKey: string
  objectId: string | null
  value: Value | null
}

export async function participantsForRelations(
  db: Executor,
  relationIds: readonly string[],
): Promise<ParticipantRow[]> {
  if (relationIds.length === 0) return []
  const rows = await sql<{
    relation_id: string
    revision_id: string
    role_key: string
    object_id: string | null
    value_payload: unknown
  }>`
    SELECT r.id AS relation_id, rr.id AS revision_id, rp.role_key, rp.object_id,
           v.payload AS value_payload
      FROM relations r
      JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
      LEFT JOIN relation_participants rp ON rp.relation_revision_id = rr.id
      LEFT JOIN values v ON v.id = rp.value_id
     WHERE r.id IN (${sql.join(
       relationIds.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
     ORDER BY rp.role_key, rp.ordinal
  `.execute(db)
  return rows.rows
    .filter((row) => row.role_key !== null)
    .map((row) => ({
      relationId: row.relation_id,
      revisionId: row.revision_id,
      roleKey: row.role_key,
      objectId: row.object_id,
      value: row.value_payload === null ? null : parseValue(row.value_payload),
    }))
}
