import {
  type AssertionDetailView,
  type AssertionSummaryView,
  type DefinitionDetailView,
  type EntityDetailView,
  type EvidenceView,
  extractionResultSchema,
  type HistoryEntryView,
  type ObjectDetail,
  type ObjectSummary,
  type PropertyClaimView,
  type RelationAppearanceView,
  type RelationDetailView,
  type RelationRoleView,
  relationTypeBodySchema,
  type SourceDetailView,
  type Validity,
  type Value,
  valueSchema,
} from '@datum/contracts'
import { type CatalogSnapshot, loadCatalog } from '@datum/database'
import { formatValue } from '@datum/kernel'
import { sql } from 'kysely'
import type { ServiceContext } from './context.js'
import { objectLabels } from './labels.js'
import { loadObjectSummaries } from './objects.js'
import {
  currentPropertyClaims,
  currentRelationExistence,
  participantsForRelations,
} from './queries.js'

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

async function evidenceViews(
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

async function currentAssertionRows(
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

async function assertionSummaries(
  db: ServiceContext['db'],
  objectId: string,
  locale: string,
  labels: Map<string, string>,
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
    const subjectLabel = row.subjectId ? (labels.get(row.subjectId) ?? 'Object') : 'Relation'
    const value = row.valuePayload !== null ? parseValue(row.valuePayload) : null
    const summary =
      row.kind === 'classification'
        ? `${subjectLabel} is a ${row.definitionLabel}`
        : row.kind === 'property'
          ? `${subjectLabel} · ${row.definitionLabel}: ${value ? formatValue(value, { locale }) : ''}`
          : `${row.definitionLabel} relation`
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
      ...(row.assertedById ? { assertedBy: labels.get(row.assertedById) ?? 'Someone' } : {}),
      evidenceCount: countMap.get(row.assertionId) ?? 0,
      createdAt: iso(row.createdAt),
    }
  })
}

async function propertyClaimViews(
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
      ...(claim.assertedById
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

async function relationAppearances(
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
  if (!relationIds.length) return []
  const participantKinds = new Map(
    participants.rows.map((row) => [row.object_id, row.kind as ObjectSummary['kind']]),
  )
  const existence = await currentRelationExistence(context.db, {
    relationIds,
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
  const participantIds = allParticipants
    .map((participant) => participant.objectId)
    .filter((id): id is string => !!id && !labels.has(id))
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
      typeLabel: definition?.label ?? 'Relation',
      roles: roleViews,
      validity: row.validity,
      status: row.status,
      modality: row.modality,
      evidenceCount: countMap.get(row.assertionId) ?? 0,
      isSubject: row.relationId === objectId,
    }
  })
}

async function historyViews(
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

async function definitionDetail(
  db: ServiceContext['db'],
  catalog: CatalogSnapshot,
  objectId: string,
  usage: number,
): Promise<DefinitionDetailView | undefined> {
  const definition = catalog.byId.get(objectId)
  if (!definition) return undefined
  const revisions = await db
    .selectFrom('definition_revisions')
    .select(['id', 'revision', 'label', 'description', 'status', 'note', 'created_at'])
    .where('definition_id', '=', objectId)
    .orderBy('revision', 'desc')
    .execute()
  const body = typeof definition.body === 'string' ? JSON.parse(definition.body) : definition.body
  const roleDescriptions =
    definition.kind === 'relation_type'
      ? Object.entries(relationTypeBodySchema.parse(body).roles).map(([key, role]) => ({
          key,
          label: role.label,
          ...(role.description ? { description: role.description } : {}),
          cardinality: role.cardinality,
          accepts: role.accepts ?? [],
        }))
      : []
  const propertySuggestions =
    body && typeof body === 'object' && 'properties' in body && body.properties
      ? Object.keys(body.properties as Record<string, unknown>).map((key) => {
          const property = catalog.byKey.get(key)
          return {
            key,
            label: property?.label ?? key,
            valueKinds: property ? catalog.propertyDefinitionBody(key).valueKinds : [],
            cardinality: property ? catalog.propertyDefinitionBody(key).cardinality : 'one',
          }
        })
      : []
  return {
    id: objectId,
    key: definition.key,
    kind: definition.kind,
    label: definition.label,
    description: definition.description,
    status: definition.status,
    revision: definition.revision,
    aliases: definition.aliases,
    parents:
      body && typeof body === 'object' && 'parents' in body && Array.isArray(body.parents)
        ? (body.parents as string[])
        : [],
    usedBy: usage,
    updatedAt: revisions[0] ? iso(revisions[0].created_at) : new Date().toISOString(),
    body,
    bodyDisplay: body,
    revisions: revisions.map((revision) => ({
      id: revision.id,
      revision: revision.revision,
      label: revision.label,
      description: revision.description,
      status: revision.status,
      changedAt: iso(revision.created_at),
      note: revision.note,
    })),
    roleDescriptions,
    propertySuggestions,
  }
}

async function sourceDetail(
  db: ServiceContext['db'],
  objectId: string,
): Promise<SourceDetailView | undefined> {
  const row = await db
    .selectFrom('sources')
    .innerJoin('source_revisions', (join) =>
      join
        .onRef('source_revisions.source_id', '=', 'sources.id')
        .onRef('source_revisions.revision', '=', 'sources.current_revision'),
    )
    .select([
      'sources.kind',
      'sources.title',
      'sources.created_at',
      'source_revisions.id as revision_id',
      'source_revisions.content_text',
      'source_revisions.content_hash',
      'source_revisions.media_type',
    ])
    .where('sources.id', '=', objectId)
    .executeTakeFirst()
  if (!row) return undefined
  const attempts = await db
    .selectFrom('interpretation_attempts')
    .innerJoin(
      'source_revisions',
      'source_revisions.id',
      'interpretation_attempts.source_revision_id',
    )
    .select([
      'interpretation_attempts.id',
      'interpretation_attempts.status',
      'interpretation_attempts.provider',
      'interpretation_attempts.model',
      'interpretation_attempts.started_at',
      'interpretation_attempts.completed_at',
      'interpretation_attempts.error_code',
      'interpretation_attempts.error_message',
      'interpretation_attempts.proposal_id',
    ])
    .where('source_revisions.source_id', '=', objectId)
    .orderBy('interpretation_attempts.created_at', 'desc')
    .execute()
  const attachments = await db
    .selectFrom('artifacts')
    .select(['id', 'filename', 'media_type', 'byte_size', 'sha256'])
    .where('source_revision_id', '=', row.revision_id)
    .where('status', '=', 'ready')
    .orderBy('created_at', 'asc')
    .execute()
  const proposal = attempts.find((attempt) => attempt.proposal_id)
  const proposalRow = proposal
    ? await db
        .selectFrom('proposals')
        .select(['id', 'status', 'extraction', 'review', 'created_at', 'reviewed_at'])
        .where('id', '=', proposal.proposal_id)
        .executeTakeFirst()
    : undefined
  const proposalExtraction = proposalRow
    ? extractionResultSchema.parse(
        typeof proposalRow.extraction === 'string'
          ? JSON.parse(proposalRow.extraction)
          : proposalRow.extraction,
      )
    : undefined
  const proposalReview = proposalRow
    ? ((typeof proposalRow.review === 'string'
        ? JSON.parse(proposalRow.review)
        : proposalRow.review) as { requiresReview?: boolean; reasons?: string[] } | null)
    : null
  return {
    kind: row.kind,
    title: row.title,
    content: row.content_text ?? '',
    contentHash: row.content_hash,
    mediaType: row.media_type,
    recordedAt: iso(row.created_at),
    attachments: attachments.map((attachment) => ({
      id: attachment.id,
      filename: attachment.filename,
      mediaType: attachment.media_type,
      size: Number(attachment.byte_size),
      sha256: attachment.sha256,
    })),
    attempts: attempts.map((attempt) => ({
      id: attempt.id,
      sourceId: objectId,
      status: attempt.status,
      provider: attempt.provider,
      model: attempt.model,
      startedAt: attempt.started_at ? iso(attempt.started_at) : null,
      completedAt: attempt.completed_at ? iso(attempt.completed_at) : null,
      errorCode: attempt.error_code,
      errorMessage: attempt.error_message,
      proposalId: attempt.proposal_id,
    })),
    ...(proposalRow && proposalExtraction
      ? {
          proposal: {
            id: proposalRow.id,
            sourceId: objectId,
            sourceTitle: row.title,
            status: proposalRow.status,
            summary: proposalExtraction.summary,
            entityCount: proposalExtraction.entities.length,
            relationCount: proposalExtraction.relations.length,
            claimCount: proposalExtraction.claims.length,
            unresolvedCount: proposalExtraction.unresolved.length,
            requiresReview: proposalReview?.requiresReview ?? proposalRow.status === 'pending',
            reviewReasons: proposalReview?.reasons ?? [],
            createdAt: iso(proposalRow.created_at),
            reviewedAt: proposalRow.reviewed_at ? iso(proposalRow.reviewed_at) : null,
          },
        }
      : {}),
  }
}

async function assertionDetail(
  context: ServiceContext,
  objectId: string,
  labels: Map<string, string>,
): Promise<AssertionDetailView | undefined> {
  const rows = await sql<{
    assertion_id: string
    revision: number
    status: string
    basis: string
    modality: string
    polarity: string
    validity_kind: 'atemporal' | 'interval' | 'unknown'
    valid_from: unknown
    valid_to: unknown
    approximate: boolean
    created_at: Date
    proposition_kind: string
    definition_label: string
    subject_id: string | null
    value_payload: unknown
  }>`
    SELECT a.id AS assertion_id, ar.revision, ar.status, ar.basis, ar.modality, ar.polarity,
           ar.validity_kind, ar.valid_from, ar.valid_to, ar.approximate, ar.created_at,
           p.kind AS proposition_kind, dr.label AS definition_label, p.subject_id, v.payload AS value_payload
      FROM assertions a
      JOIN assertion_revisions ar ON ar.assertion_id = a.id
      JOIN propositions p ON p.id = ar.proposition_id
      JOIN definitions d ON d.id = p.definition_id
      JOIN definition_revisions dr ON dr.definition_id = d.id AND dr.revision = d.current_revision
      LEFT JOIN values v ON v.id = p.value_id
     WHERE a.id = ${objectId}
     ORDER BY ar.revision DESC
  `.execute(context.db)
  if (!rows.rows.length) return undefined
  const current = rows.rows[0]
  if (!current) return undefined
  const evidence = await evidenceViews(context.db, [objectId])
  const subjectLabel = current.subject_id
    ? (labels.get(current.subject_id) ?? 'Object')
    : 'Relation'
  const value = current.value_payload !== null ? parseValue(current.value_payload) : null
  return {
    summary:
      current.proposition_kind === 'classification'
        ? `${subjectLabel} is a ${current.definition_label}`
        : current.proposition_kind === 'property'
          ? `${subjectLabel} · ${current.definition_label}: ${value ? formatValue(value, { locale: context.locale }) : ''}`
          : `${current.definition_label} relation`,
    propositionKind: current.proposition_kind,
    revision: current.revision,
    revisions: rows.rows.map((row) => ({
      id: `${objectId}:${row.revision}`,
      revision: row.revision,
      summary: `${row.proposition_kind} · ${row.definition_label}`,
      propositionKind: row.proposition_kind,
      basis: row.basis,
      status: row.status,
      modality: row.modality,
      polarity: row.polarity,
      validity: parseValidity(row),
      evidenceCount: row.revision === current.revision ? evidence.length : 0,
      createdAt: iso(row.created_at),
    })),
    evidence,
  }
}

export async function getObjectDetail(
  context: ServiceContext,
  objectId: string,
): Promise<ObjectDetail | null> {
  const object = await context.db
    .selectFrom('objects')
    .select(['id', 'kind', 'created_at'])
    .where('id', '=', objectId)
    .executeTakeFirst()
  if (!object) return null
  const catalog = await loadCatalog(context.db)
  const summaries = await loadObjectSummaries(context.db, [objectId])
  const summary: ObjectSummary = summaries.get(objectId) ?? {
    id: objectId,
    kind: object.kind,
    label: 'Object',
    typeKeys: [],
    typeLabels: [],
    createdAt: iso(object.created_at),
  }
  const propertyClaims = await propertyClaimViews(
    context,
    catalog,
    objectId,
    await objectLabels(context.db, [objectId]),
  )
  const assertionRows = await currentAssertionRows(context.db, objectId)
  const referenced = new Set<string>()
  for (const claim of propertyClaims) {
    if (claim.value.kind === 'reference') referenced.add(claim.value.id)
    if (claim.assertedBy) referenced.add(claim.assertedBy.id)
  }
  for (const row of assertionRows) {
    if (row.subjectId) referenced.add(row.subjectId)
    if (row.assertedById) referenced.add(row.assertedById)
    if (row.valuePayload) {
      const value = parseValue(row.valuePayload)
      if (value.kind === 'reference') referenced.add(value.id)
    }
  }
  referenced.add(context.ownerEntityId)
  referenced.delete(objectId)
  const labels = await objectLabels(context.db, [...referenced])
  labels.set(objectId, summary.label)
  const assertions = await assertionSummaries(context.db, objectId, context.locale, labels)
  const relations = await relationAppearances(context, catalog, objectId, labels)
  const evidence = await evidenceViews(
    context.db,
    assertionRows.map((row) => row.assertionId),
  )
  const history = await historyViews(context.db, objectId)

  let entity: EntityDetailView | undefined
  if (object.kind === 'entity') {
    const aliases = await context.db
      .selectFrom('identity_aliases')
      .select(['label', 'kind', 'is_preferred'])
      .where('entity_id', '=', objectId)
      .orderBy('is_preferred', 'desc')
      .orderBy('created_at', 'asc')
      .execute()
    const merge = await sql<{ to_id: string; label: string }>`
      SELECT m.to_entity_id AS to_id, vol.label
        FROM identity_mappings m
        JOIN v_object_label vol ON vol.id = m.to_entity_id
       WHERE m.from_entity_id = ${objectId} AND m.reverted_at IS NULL
       LIMIT 1
    `.execute(context.db)
    const merged = merge.rows[0]
    entity = {
      typeKeys: summary.typeKeys,
      typeLabels: summary.typeLabels,
      aliases: aliases.map((alias) => ({
        label: alias.label,
        kind: alias.kind,
        isPreferred: alias.is_preferred,
      })),
      names: aliases.map((alias) => alias.label),
      ...(merged ? { mergedInto: { id: merged.to_id, label: merged.label } } : {}),
      ...(propertyClaims.find((claim) => claim.propertyKey === 'core.description')
        ? {
            description: propertyClaims
              .filter(
                (claim) => claim.propertyKey === 'core.description' && claim.value.kind === 'text',
              )
              .map((claim) => (claim.value.kind === 'text' ? claim.value.value : ''))
              .join('\n\n'),
          }
        : {}),
      counts: {
        assertions: assertions.length,
        relations: relations.length,
        sources: new Set(evidence.map((item) => item.sourceId)).size,
      },
    }
  }

  let relation: RelationDetailView | undefined
  if (object.kind === 'relation') {
    const relationRow = await sql<{
      key: string
      label: string
      revision: number
      relation_revision: number
    }>`
      SELECT d.key, dr.label, dr.revision, r.current_revision AS relation_revision
        FROM relations r
        JOIN definitions d ON d.id = r.definition_id
        JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
        JOIN definition_revisions dr ON dr.id = rr.definition_revision_id
       WHERE r.id = ${objectId}
    `.execute(context.db)
    const info = relationRow.rows[0]
    if (info) {
      const existence = relations.find((appearance) => appearance.isSubject)
      const existenceAssertion = assertions.find(
        (assertion) => assertion.propositionKind === 'relation',
      )
      relation = {
        typeKey: info.key,
        typeLabel: info.label,
        definitionRevision: info.revision,
        relationRevision: info.relation_revision,
        roles: existence?.roles ?? [],
        properties: propertyClaims,
        ...(existenceAssertion ? { existence: existenceAssertion } : {}),
      }
    }
  }

  const definition = await definitionDetail(
    context.db,
    catalog,
    objectId,
    catalog.byId.has(objectId) ? await countDefinitionUsage(context, objectId) : 0,
  )
  const source = object.kind === 'source' ? await sourceDetail(context.db, objectId) : undefined
  const assertion =
    object.kind === 'assertion' ? await assertionDetail(context, objectId, labels) : undefined

  return {
    object: summary,
    ...(entity ? { entity } : {}),
    ...(relation ? { relation } : {}),
    ...(definition ? { definition } : {}),
    ...(source ? { source } : {}),
    ...(assertion ? { assertion } : {}),
    properties: propertyClaims,
    relations,
    assertions,
    evidence,
    history,
    graphStats: {
      nodes: new Set(relations.map((relation) => relation.relationId)).size + 1,
      edges: relations.length,
    },
  }
}

async function countDefinitionUsage(
  context: ServiceContext,
  definitionId: string,
): Promise<number> {
  const row = await context.db
    .selectFrom('propositions')
    .select(({ fn }) => fn.countAll<string>().as('count'))
    .where('definition_id', '=', definitionId)
    .executeTakeFirst()
  return Number(row?.count ?? '0')
}
