import {
  type ConflictClaim,
  type ConflictGroup,
  type Validity,
  type Value,
  valueSchema,
} from '@datum/contracts'
import { loadCatalog } from '@datum/database'
import { findPropertyConflicts } from '@datum/kernel'
import { sql } from 'kysely'
import type { ServiceContext } from './context'
import { objectLabels } from './labels'
import { loadObjectSummaries } from './objects'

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

interface ClaimRow {
  assertion_id: string
  revision_id: string
  revision: number
  subject_id: string
  property_key: string
  payload: unknown
  basis: string
  status: string
  asserted_by_id: string | null
  validity_kind: 'atemporal' | 'interval' | 'unknown'
  valid_from: unknown
  valid_to: unknown
  approximate: boolean
  excerpt: string | null
  source_id: string | null
  source_title: string | null
}

export async function findConflicts(context: ServiceContext): Promise<ConflictGroup[]> {
  const catalog = await loadCatalog(context.db)
  const rows = await sql<ClaimRow>`
    SELECT a.id AS assertion_id, ar.id AS revision_id, ar.revision, p.subject_id, d.key AS property_key,
           v.payload, ar.basis, ar.status, ar.asserted_by_id,
           ar.validity_kind, ar.valid_from, ar.valid_to, ar.approximate,
           (SELECT e.excerpt FROM evidence e WHERE e.assertion_revision_id = ar.id ORDER BY e.created_at DESC LIMIT 1) AS excerpt,
           (SELECT sr.source_id FROM evidence e JOIN source_revisions sr ON sr.id = e.source_revision_id
             WHERE e.assertion_revision_id = ar.id ORDER BY e.created_at DESC LIMIT 1) AS source_id,
           (SELECT s.title FROM evidence e
              JOIN source_revisions sr ON sr.id = e.source_revision_id
              JOIN sources s ON s.id = sr.source_id
             WHERE e.assertion_revision_id = ar.id ORDER BY e.created_at DESC LIMIT 1) AS source_title
      FROM propositions p
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN definitions d ON d.id = p.definition_id
      JOIN values v ON v.id = p.value_id
     WHERE p.kind = 'property'
       AND ar.status = 'accepted'
       AND ar.polarity = 'positive'
       AND ar.modality = 'actual'
  `.execute(context.db)

  const singleValued = new Set(
    catalog.entries
      .filter((entry) => entry.kind === 'property')
      .filter((entry) => {
        const body = entry.body as { cardinality?: string }
        return (body.cardinality ?? 'one') === 'one'
      })
      .map((entry) => entry.key),
  )
  const claims = rows.rows.filter((row) => singleValued.has(row.property_key))
  const conflicts = findPropertyConflicts(
    claims.map((row) => ({
      assertionId: row.assertion_id,
      subjectId: row.subject_id,
      propertyKey: row.property_key,
      value: valueSchema.parse(
        typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload,
      ),
      validity: parseValidity(row),
      status: 'accepted',
      polarity: 'positive',
    })),
  )
  if (!conflicts.length) return []
  const labels = await objectLabels(context.db, [
    ...new Set([
      ...claims.map((row) => row.subject_id),
      ...claims.map((row) => row.asserted_by_id).filter((id): id is string => !!id),
    ]),
  ])
  const summaries = await loadObjectSummaries(context.db, [
    ...new Set(claims.map((row) => row.subject_id)),
  ])
  const rowMap = new Map(claims.map((row) => [row.assertion_id, row]))
  const groups = new Map<string, ConflictGroup>()
  for (const pair of conflicts) {
    const left = rowMap.get(pair.left.assertionId)
    const right = rowMap.get(pair.right.assertionId)
    if (!left || !right) continue
    // Two things the owner holds cannot both be right; the owner and someone else, or two other
    // people, simply disagree, and nothing the owner holds is in question.
    const held = (row: ClaimRow) =>
      row.asserted_by_id === null || row.asserted_by_id === context.ownerEntityId
    const kind = held(left) && held(right) ? 'conflict' : 'disagreement'
    const key = `${kind}:${pair.subjectId}:${pair.propertyKey}`
    if (!groups.has(key)) {
      groups.set(key, {
        id: key,
        kind,
        subject: summaries.get(left.subject_id) ?? {
          id: left.subject_id,
          kind: 'entity',
          label: labels.get(left.subject_id) ?? 'Object',
          typeKeys: [],
          typeLabels: [],
          createdAt: new Date().toISOString(),
        },
        propertyKey: left.property_key,
        propertyLabel: catalog.byKey.get(left.property_key)?.label ?? left.property_key,
        claims: [],
        reason:
          kind === 'disagreement'
            ? 'Said differently by different people; what you hold is not in question.'
            : pair.reason === 'overlapping'
              ? 'Two accepted claims disagree over overlapping validity.'
              : 'Two accepted claims disagree and at least one has unspecified validity.',
      })
    }
    const group = groups.get(key)
    if (!group) continue
    for (const row of [left, right]) {
      if (group.claims.some((claim) => claim.assertionId === row.assertion_id)) continue
      const value = valueSchema.parse(
        typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload,
      ) as Value
      const claim: ConflictClaim = {
        assertionId: row.assertion_id,
        revision: row.revision,
        propertyKey: row.property_key,
        propertyLabel: catalog.byKey.get(row.property_key)?.label ?? row.property_key,
        value,
        display:
          value.kind === 'text'
            ? value.value
            : value.kind === 'money'
              ? `${value.amount} ${value.currency}`
              : value.kind === 'date'
                ? value.value
                : JSON.stringify(value),
        validity: parseValidity(row),
        basis: row.basis,
        status: row.status,
        ...(row.asserted_by_id ? { assertedBy: labels.get(row.asserted_by_id) ?? 'Someone' } : {}),
        evidence: row.excerpt
          ? [
              {
                id: `${row.assertion_id}:evidence`,
                assertionId: row.assertion_id,
                sourceId: row.source_id ?? '',
                sourceTitle: row.source_title ?? 'Capture',
                sourceRevisionId: '',
                excerpt: row.excerpt,
                start: null,
                end: null,
                relation: 'supports',
                createdAt: new Date().toISOString(),
              },
            ]
          : [],
      }
      group.claims.push(claim)
    }
  }
  return [...groups.values()]
}
