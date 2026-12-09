import {
  type EvidenceView,
  type ProvenanceConflict,
  type ProvenanceRevision,
  type ProvenanceView,
  type Validity,
  type Value,
  valueSchema,
} from '@datum/contracts'
import { formatValue, valueEquals } from '@datum/kernel'
import { sql } from 'kysely'
import type { ServiceContext } from './context'
import { objectLabels } from './labels'
import { currentPropertyClaims } from './queries'

const ALL_MODALITIES = [
  'actual',
  'possible',
  'intended',
  'desired',
  'hypothetical',
  'normative',
  'counterfactual',
] as const

function parseValue(payload: unknown): Value {
  return valueSchema.parse(typeof payload === 'string' ? JSON.parse(payload) : payload)
}

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') return new Date(value).toISOString()
  return new Date().toISOString()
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

/**
 * Everything behind one assertion: its revisions, the exact evidence attached
 * to each revision, the identity that asserted it and any competing current
 * claims. This is a reading surface; it never changes the record.
 */
export async function provenanceForAssertion(
  context: ServiceContext,
  assertionId: string,
): Promise<ProvenanceView | null> {
  const baseRows = await sql<{
    assertion_id: string
    current_revision: number
    kind: 'classification' | 'property' | 'relation'
    subject_id: string | null
    relation_id: string | null
    property_key: string
    property_label: string
    value_payload: unknown
  }>`
    SELECT a.id AS assertion_id, a.current_revision, p.kind, p.subject_id, p.relation_id,
           d.key AS property_key, dr.label AS property_label, v.payload AS value_payload
      FROM assertions a
      JOIN propositions p ON p.id = a.current_proposition_id
      JOIN definitions d ON d.id = p.definition_id
      JOIN definition_revisions dr ON dr.id = p.definition_revision_id
      LEFT JOIN values v ON v.id = p.value_id
     WHERE a.id = ${assertionId}
  `.execute(context.db)
  const base = baseRows.rows[0]
  if (!base) return null

  const revisionRows = await sql<{
    revision: number
    status: string
    basis: string
    modality: string
    polarity: string
    validity_kind: 'atemporal' | 'interval' | 'unknown'
    valid_from: unknown
    valid_to: unknown
    approximate: boolean
    asserted_by_id: string | null
    created_at: Date
  }>`
    SELECT revision, status, basis, modality, polarity, validity_kind,
           valid_from, valid_to, approximate, asserted_by_id, created_at
      FROM assertion_revisions
     WHERE assertion_id = ${assertionId}
     ORDER BY revision DESC
  `.execute(context.db)

  const evidenceRows = await sql<{
    revision: number
    id: string | null
    excerpt: string | null
    start_offset: number | null
    end_offset: number | null
    relation: string | null
    created_at: Date | null
    source_id: string | null
    source_title: string | null
    source_revision_id: string | null
  }>`
    SELECT ar.revision, e.id, e.excerpt, e.start_offset, e.end_offset, e.relation,
           e.created_at, s.id AS source_id, s.title AS source_title,
           sr.id AS source_revision_id
      FROM assertion_revisions ar
      LEFT JOIN evidence e ON e.assertion_revision_id = ar.id
      LEFT JOIN source_revisions sr ON sr.id = e.source_revision_id
      LEFT JOIN sources s ON s.id = sr.source_id
     WHERE ar.assertion_id = ${assertionId}
     ORDER BY ar.revision DESC, e.created_at DESC
  `.execute(context.db)

  const value = base.value_payload !== null ? parseValue(base.value_payload) : null
  const assertedByIds = revisionRows.rows
    .map((row) => row.asserted_by_id)
    .filter((id): id is string => !!id)
  const conflictClaims =
    base.kind === 'property' && base.subject_id
      ? (
          await currentPropertyClaims(context.db, {
            subjectIds: [base.subject_id],
            propertyKeys: [base.property_key],
            statuses: ['accepted', 'unverified', 'disputed'],
            modalities: ALL_MODALITIES,
          })
        ).filter(
          (claim) =>
            claim.assertionId !== assertionId && (!value || !valueEquals(claim.value, value)),
        )
      : []
  const referenceIds = new Set<string>()
  if (value?.kind === 'reference') referenceIds.add(value.id)
  for (const claim of conflictClaims) {
    if (claim.value.kind === 'reference') referenceIds.add(claim.value.id)
  }
  const labels = await objectLabels(context.db, [
    ...new Set([...(base.subject_id ? [base.subject_id] : []), ...assertedByIds, ...referenceIds]),
  ])
  if (base.subject_id && !labels.has(base.subject_id)) labels.set(base.subject_id, 'Object')
  const formatOptions = {
    locale: context.locale,
    timezone: context.timezone,
    resolveReference: (id: string) => labels.get(id),
  }
  const display = value ? formatValue(value, formatOptions) : ''
  const subjectLabel = base.subject_id ? (labels.get(base.subject_id) ?? 'Object') : 'Connection'
  const statement =
    base.kind === 'classification'
      ? `${subjectLabel} is a ${base.property_label}`
      : base.kind === 'property'
        ? `${subjectLabel} · ${base.property_label}: ${display}`
        : `${base.property_label} connection`

  const evidenceByRevision = new Map<number, EvidenceView[]>()
  for (const row of evidenceRows.rows) {
    if (!row.id || !row.source_id || !row.source_title || !row.source_revision_id) continue
    const evidence: EvidenceView = {
      id: row.id,
      assertionId,
      sourceId: row.source_id,
      sourceTitle: row.source_title,
      sourceRevisionId: row.source_revision_id,
      excerpt: row.excerpt ?? '',
      start: row.start_offset,
      end: row.end_offset,
      relation: row.relation ?? 'supports',
      createdAt: iso(row.created_at),
    }
    const list = evidenceByRevision.get(row.revision) ?? []
    list.push(evidence)
    evidenceByRevision.set(row.revision, list)
  }

  const revisions: ProvenanceRevision[] = revisionRows.rows.map((row) => {
    const assertedBy = row.asserted_by_id
      ? {
          id: row.asserted_by_id,
          label: labels.get(row.asserted_by_id) ?? 'Someone',
        }
      : undefined
    return {
      revision: row.revision,
      status: row.status,
      basis: row.basis,
      modality: row.modality,
      polarity: row.polarity,
      validity: parseValidity(row),
      ...(assertedBy ? { assertedBy } : {}),
      recordedAt: iso(row.created_at),
      evidence: evidenceByRevision.get(row.revision) ?? [],
    }
  })

  const conflicts: ProvenanceConflict[] = conflictClaims.map((claim) => ({
    assertionId: claim.assertionId,
    revision: claim.revision,
    statement: `${subjectLabel} · ${base.property_label}: ${formatValue(claim.value, formatOptions)}`,
    display: formatValue(claim.value, formatOptions),
    status: claim.status,
    modality: claim.modality,
  }))

  return {
    assertionId,
    statement,
    propositionKind: base.kind,
    ...(base.kind === 'property'
      ? { propertyKey: base.property_key, propertyLabel: base.property_label }
      : {}),
    ...(value ? { value } : {}),
    display,
    ...(base.subject_id
      ? { subject: { id: base.subject_id, label: labels.get(base.subject_id) ?? 'Object' } }
      : {}),
    currentRevision: base.current_revision,
    revisions,
    conflicts,
  }
}
