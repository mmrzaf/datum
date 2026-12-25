import {
  type AssertionSummaryView,
  type EvidenceView,
  type HistoryEntryView,
  type ObjectSummary,
  type PropertyClaimView,
  type RelationAppearanceView,
  type RelationRoleView,
  type Validity,
  type Value,
  valueSchema,
} from '@datum/contracts'
import type { CatalogSnapshot } from '@datum/database'
import { formatValue } from '@datum/kernel'
import { sql } from 'kysely'
import type { ServiceContext } from './context'
import { objectLabels } from './labels'
import { loadObjectSummaries } from './objects'
import {
  currentPropertyClaims,
  currentRelationExistence,
  participantsForRelations,
} from './queries'

export function parseValue(payload: unknown): Value {
  return valueSchema.parse(typeof payload === 'string' ? JSON.parse(payload) : payload)
}

export function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') return new Date(value).toISOString()
  return new Date().toISOString()
}

export function parseValidity(row: {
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

export async function evidenceViews(
  db: ServiceContext['db'],
  assertionIds: string[],
): Promise<EvidenceView[]> {
  if (!assertionIds.length) return []
  const rows = await sql<{
    id: string
    assertion_id: string
    source_id: string
    source_title: string
    source_revision_id: string
    excerpt: string
    start_offset: number | null
    end_offset: number | null
    relation: string
    created_at: Date
  }>`
    SELECT e.id, ar.assertion_id, s.id AS source_id, s.title AS source_title,
           sr.id AS source_revision_id, e.excerpt, e.start_offset, e.end_offset,
           e.relation, e.created_at
      FROM evidence e
      JOIN assertion_revisions ar ON ar.id = e.assertion_revision_id
      JOIN source_revisions sr ON sr.id = e.source_revision_id
      JOIN sources s ON s.id = sr.source_id
     WHERE ar.assertion_id IN (${sql.join(
       assertionIds.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
       AND NOT EXISTS (
         SELECT 1 FROM assertions a2
          WHERE a2.id = ar.assertion_id AND a2.current_revision > ar.revision
       )
     ORDER BY e.created_at DESC
  `.execute(db)
  return rows.rows.map((row) => ({
    id: row.id,
    assertionId: row.assertion_id,
    sourceId: row.source_id,
    sourceTitle: row.source_title,
    sourceRevisionId: row.source_revision_id,
    excerpt: row.excerpt,
    start: row.start_offset,
    end: row.end_offset,
    relation: row.relation,
    createdAt: iso(row.created_at),
  }))
}

export async function currentAssertionRows(
  db: ServiceContext['db'],
  objectId: string,
): Promise<
  Array<{
    assertionId: string
    revisionId: string
    revision: number
    propositionId: string
    kind: 'classification' | 'property' | 'relation'
    definitionKey: string
    definitionLabel: string
    subjectId: string | null
    valuePayload: unknown
    relationId: string | null
    basis: string
    status: string
    modality: string
    polarity: string
    validity: Validity
    assertedById: string | null
    createdAt: Date
  }>
> {
  const rows = await sql<{
    assertion_id: string
    revision_id: string
    revision: number
    proposition_id: string
    kind: 'classification' | 'property' | 'relation'
    definition_key: string
    definition_label: string
    subject_id: string | null
    value_payload: unknown
    relation_id: string | null
    basis: string
    status: string
    modality: string
    polarity: string
    validity_kind: 'atemporal' | 'interval' | 'unknown'
    valid_from: unknown
    valid_to: unknown
    approximate: boolean
    asserted_by_id: string | null
    created_at: Date
  }>`
    SELECT a.id AS assertion_id, ar.id AS revision_id, ar.revision, ar.proposition_id,
           p.kind, d.key AS definition_key, dr.label AS definition_label,
           p.subject_id, v.payload AS value_payload, p.relation_id,
           ar.basis, ar.status, ar.modality, ar.polarity,
           ar.validity_kind, ar.valid_from, ar.valid_to, ar.approximate,
           ar.asserted_by_id, ar.created_at
      FROM assertions a
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN propositions p ON p.id = ar.proposition_id
      JOIN definitions d ON d.id = p.definition_id
      JOIN definition_revisions dr ON dr.definition_id = d.id AND dr.revision = d.current_revision
      LEFT JOIN values v ON v.id = p.value_id
     WHERE p.subject_id = ${objectId} OR p.relation_id = ${objectId}
     ORDER BY ar.created_at DESC
  `.execute(db)
  return rows.rows.map((row) => ({
    assertionId: row.assertion_id,
    revisionId: row.revision_id,
    revision: row.revision,
    propositionId: row.proposition_id,
    kind: row.kind,
    definitionKey: row.definition_key,
    definitionLabel: row.definition_label,
    subjectId: row.subject_id,
    valuePayload: row.value_payload,
    relationId: row.relation_id,
    basis: row.basis,
    status: row.status,
    modality: row.modality,
    polarity: row.polarity,
    validity: parseValidity(row),
    assertedById: row.asserted_by_id,
    createdAt: row.created_at,
  }))
}

export async function assertionSummaries(
  db: ServiceContext['db'],
  objectId: string,
  locale: string,
  labels: Map<string, string>,
  ownerId: string,
): Promise<AssertionSummaryView[]> {
  const rows = await currentAssertionRows(db, objectId)
  if (!rows.length) return []
  const counts = await sql<{ assertion_id: string; count: string }>`
    SELECT ar.assertion_id, count(e.id)::text AS count
      FROM evidence e
      JOIN assertion_revisions ar ON ar.id = e.assertion_revision_id
      JOIN assertions a ON a.id = ar.assertion_id AND a.current_revision = ar.revision
     WHERE ar.assertion_id IN (${sql.join(
       rows.map((row) => sql`${row.assertionId}::uuid`),
       sql`, `,
     )})
     GROUP BY ar.assertion_id
  `.execute(db)
  const countMap = new Map(counts.rows.map((row) => [row.assertion_id, Number(row.count)]))
  return rows.map((row) => {
    const subjectLabel = row.subjectId ? (labels.get(row.subjectId) ?? 'Object') : 'Connection'
    const value = row.valuePayload !== null ? parseValue(row.valuePayload) : null
    const summary =
      row.kind === 'classification'
        ? `${subjectLabel} is a ${row.definitionLabel}`
        : row.kind === 'property'
          ? `${subjectLabel} · ${row.definitionLabel}: ${value ? formatValue(value, { locale }) : ''}`
          : `${row.definitionLabel} connection`
    return {
      id: row.assertionId,
      revision: row.revision,
      summary,
      propositionKind: row.kind,
      basis: row.basis,
      status: row.status,
      modality: row.modality,
      polarity: row.polarity,
      validity: row.validity,
      // The owner's own claims need no name; someone else's say whose they are.
      ...(row.assertedById && row.assertedById !== ownerId
        ? { assertedBy: labels.get(row.assertedById) ?? 'Someone' }
        : {}),
      evidenceCount: countMap.get(row.assertionId) ?? 0,
      createdAt: iso(row.createdAt),
    }
  })
}

export async function propertyClaimViews(
  context: ServiceContext,
  catalog: CatalogSnapshot,
  subjectId: string,
  labels: Map<string, string>,
): Promise<PropertyClaimView[]> {
  const claims = await currentPropertyClaims(context.db, {
    subjectIds: [subjectId],
    statuses: ['accepted', 'unverified', 'disputed'],
    modalities: [
      'actual',
      'possible',
      'intended',
      'desired',
      'hypothetical',
      'normative',
      'counterfactual',
    ],
  })
  if (!claims.length) return []
  const evidenceCounts = await sql<{ assertion_id: string; count: string }>`
    SELECT ar.assertion_id, count(e.id)::text AS count
      FROM evidence e
      JOIN assertion_revisions ar ON ar.id = e.assertion_revision_id
      JOIN assertions a ON a.id = ar.assertion_id AND a.current_revision = ar.revision
     WHERE ar.assertion_id IN (${sql.join(
       claims.map((claim) => sql`${claim.assertionId}::uuid`),
       sql`, `,
     )})
     GROUP BY ar.assertion_id
  `.execute(context.db)
  const countMap = new Map(evidenceCounts.rows.map((row) => [row.assertion_id, Number(row.count)]))
  return claims.map((claim) => {
    const definition = catalog.byKey.get(claim.propertyKey)
    return {
      assertionId: claim.assertionId,
      revision: claim.revision,
      propertyKey: claim.propertyKey,
      propertyLabel: definition?.label ?? claim.propertyKey,
      value: claim.value,
      display: formatValue(claim.value, {
        locale: context.locale,
        timezone: context.timezone,
        resolveReference: (id) => labels.get(id),
      }),
      validity: claim.validity,
      basis: claim.basis,
      status: claim.status,
      modality: claim.modality,
      polarity: claim.polarity,
      ...(claim.assertedById && claim.assertedById !== context.ownerEntityId
        ? {
            assertedBy: {
              id: claim.assertedById,
              label: labels.get(claim.assertedById) ?? 'Someone',
            },
          }
        : {}),
      evidenceCount: countMap.get(claim.assertionId) ?? 0,
    }
  })
}

export async function relationAppearances(
  context: ServiceContext,
  catalog: CatalogSnapshot,
  objectId: string,
  labels: Map<string, string>,
): Promise<RelationAppearanceView[]> {
  const participants = await sql<{ relation_id: string; object_id: string; kind: string }>`
    SELECT DISTINCT r.id AS relation_id, rp.object_id, o.kind
      FROM relations r
      JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
      JOIN relation_participants rp ON rp.relation_revision_id = rr.id
      JOIN objects o ON o.id = rp.object_id
     WHERE rp.object_id = ${objectId}
  `.execute(context.db)
  const relationIds = [...new Set(participants.rows.map((row) => row.relation_id))]
  const participantKinds = new Map(
    participants.rows.map((row) => [row.object_id, row.kind as ObjectSummary['kind']]),
  )
  return appearancesOf(context, catalog, relationIds, objectId, labels, participantKinds)
}

/**
 * The given relations as they appear from `objectId`: who takes part in each, its period, and
 * whose word it is. A connection's own page asks for itself, which it never takes part in.
 */
export async function appearancesOf(
  context: ServiceContext,
  catalog: CatalogSnapshot,
  relationIds: string[],
  objectId: string,
  labels: Map<string, string>,
  participantKinds: Map<string, ObjectSummary['kind']> = new Map(),
): Promise<RelationAppearanceView[]> {
  if (!relationIds.length) return []
  const existence = await currentRelationExistence(context.db, {
    relationIds,
    ownerId: context.ownerEntityId,
    statuses: ['accepted', 'unverified', 'disputed'],
    modalities: [
      'actual',
      'possible',
      'intended',
      'desired',
      'hypothetical',
      'normative',
      'counterfactual',
    ],
  })
  const allParticipants = await participantsForRelations(context.db, relationIds)
  const participantIds = [
    ...allParticipants.map((participant) => participant.objectId),
    ...existence.map((row) => row.assertedById),
  ].filter((id): id is string => !!id && !labels.has(id))
  if (participantIds.length) {
    const participantLabels = await objectLabels(context.db, participantIds)
    for (const [id, label] of participantLabels) labels.set(id, label)
  }
  const participantSummaries = await loadObjectSummaries(
    context.db,
    allParticipants.map((participant) => participant.objectId).filter((id): id is string => !!id),
  )
  const relationDefinitions = await sql<{ id: string; key: string; label: string }>`
    SELECT r.id, d.key, dr.label
      FROM relations r
      JOIN definitions d ON d.id = r.definition_id
      JOIN definition_revisions dr ON dr.definition_id = d.id AND dr.revision = d.current_revision
     WHERE r.id IN (${sql.join(
       relationIds.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
  `.execute(context.db)
  const defMap = new Map(relationDefinitions.rows.map((row) => [row.id, row]))
  const evidenceCounts = await sql<{ assertion_id: string; count: string }>`
    SELECT ar.assertion_id, count(e.id)::text AS count
      FROM evidence e
      JOIN assertion_revisions ar ON ar.id = e.assertion_revision_id
      JOIN assertions a ON a.id = ar.assertion_id AND a.current_revision = ar.revision
     WHERE ar.assertion_id IN (${sql.join(
       existence.map((row) => sql`${row.assertionId}::uuid`),
       sql`, `,
     )})
     GROUP BY ar.assertion_id
  `.execute(context.db)
  const countMap = new Map(evidenceCounts.rows.map((row) => [row.assertion_id, Number(row.count)]))
  const about = await relationWords(context, relationIds)
  return existence.map((row) => {
    const definition = defMap.get(row.relationId)
    const roles = catalog.rolesFor(definition?.key ?? '')
    const roleViews: RelationRoleView[] = allParticipants
      .filter((participant) => participant.relationId === row.relationId)
      .map((participant) => ({
        roleKey: participant.roleKey,
        roleLabel: roles.get(participant.roleKey)?.label ?? participant.roleKey,
        ...(participant.objectId
          ? {
              object: participantSummaries.get(participant.objectId) ?? {
                id: participant.objectId,
                kind: participantKinds.get(participant.objectId) ?? 'entity',
                label: labels.get(participant.objectId) ?? 'Object',
                typeKeys: [],
                typeLabels: [],
                createdAt: new Date().toISOString(),
              },
            }
          : {}),
        ...(participant.value ? { value: participant.value } : {}),
        display: participant.value
          ? formatValue(participant.value, { locale: context.locale })
          : (labels.get(participant.objectId ?? '') ?? 'Object'),
      }))
    return {
      relationId: row.relationId,
      typeKey: definition?.key ?? 'unknown',
      typeLabel: definition?.label ?? 'Connection',
      roles: roleViews,
      validity: row.validity,
      status: row.status,
      modality: row.modality,
      evidenceCount: countMap.get(row.assertionId) ?? 0,
      isSubject: row.relationId === objectId,
      about: about.get(row.relationId) ?? null,
      ...(row.assertedById && row.assertedById !== context.ownerEntityId
        ? { assertedBy: labels.get(row.assertedById) ?? 'Someone' }
        : {}),
    }
  })
}

/** The properties that tell one connection of a kind from another, in the order one would say them. */
const TELLING = [
  'core.action',
  'core.role_title',
  'core.amount',
  'core.due',
  'core.occurred_at',
  'core.completed_at',
  'core.cancelled_at',
]
const BEFORE: Record<string, string> = {
  'core.due': 'due ',
  'core.completed_at': 'done ',
  'core.cancelled_at': 'dropped ',
}

async function relationWords(
  context: ServiceContext,
  relationIds: string[],
): Promise<Map<string, string>> {
  const claims = await currentPropertyClaims(context.db, {
    subjectIds: relationIds,
    propertyKeys: TELLING,
    statuses: ['accepted', 'unverified'],
    modalities: ['actual', 'intended'],
  })
  const words = new Map<string, string>()
  for (const id of relationIds) {
    const said = TELLING.flatMap((key) => {
      const claim = claims.find((item) => item.subjectId === id && item.propertyKey === key)
      return claim
        ? `${BEFORE[key] ?? ''}${formatValue(claim.value, { locale: context.locale })}`
        : []
    })
    if (said.length) words.set(id, said.join(' · '))
  }
  return words
}

export async function historyViews(
  db: ServiceContext['db'],
  objectId: string,
): Promise<HistoryEntryView[]> {
  const rows = await sql<{
    changeset_id: string
    committed_seq: string
    committed_at: Date
    kind: string
    label: string | null
    payload: unknown
  }>`
    SELECT cs.id AS changeset_id, cs.committed_seq::text AS committed_seq, cs.committed_at,
           ci.kind, ci.label, ci.payload
      FROM change_items ci
      JOIN changesets cs ON cs.id = ci.changeset_id
     WHERE ci.object_id = ${objectId}
        OR ci.object_id IN (
          SELECT a.id
            FROM assertions a
            JOIN propositions p ON p.id = a.current_proposition_id
           WHERE p.subject_id = ${objectId} OR p.relation_id = ${objectId}
        )
     ORDER BY cs.committed_seq DESC, ci.ordinal ASC
     LIMIT 100
  `.execute(db)
  return rows.rows.map((row) => ({
    changesetId: row.changeset_id,
    seq: Number(row.committed_seq),
    at: iso(row.committed_at),
    kind: row.kind,
    summary: row.label ?? row.kind,
    ...(row.payload && typeof row.payload === 'object'
      ? { details: row.payload as Record<string, unknown> }
      : {}),
  }))
}
