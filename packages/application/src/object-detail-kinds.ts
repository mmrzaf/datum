import {
  type AssertionDetailView,
  type DefinitionDetailView,
  extractionResultSchema,
  relationTypeBodySchema,
  type SourceDetailView,
} from '@datum/contracts'
import type { CatalogSnapshot } from '@datum/database'
import { formatValue } from '@datum/kernel'
import { sql } from 'kysely'
import type { ServiceContext } from './context'
import { evidenceViews, iso, parseValidity, parseValue } from './object-detail-parts'
import { ownerClaimOf } from './revisions'

export async function definitionDetail(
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

export async function sourceDetail(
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
            updateCount: proposalExtraction.updates?.length ?? 0,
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

export async function assertionDetail(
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
    asserted_by_id: string | null
    asserted_by_label: string | null
    proposition_id: string
  }>`
    SELECT a.id AS assertion_id, ar.revision, ar.status, ar.basis, ar.modality, ar.polarity,
           ar.proposition_id,
           ar.asserted_by_id, ol.label AS asserted_by_label,
           ar.validity_kind, ar.valid_from, ar.valid_to, ar.approximate, ar.created_at,
           p.kind AS proposition_kind, dr.label AS definition_label, p.subject_id, v.payload AS value_payload
      FROM assertions a
      JOIN assertion_revisions ar ON ar.assertion_id = a.id
      JOIN propositions p ON p.id = ar.proposition_id
      JOIN definitions d ON d.id = p.definition_id
      JOIN definition_revisions dr ON dr.definition_id = d.id AND dr.revision = d.current_revision
      LEFT JOIN values v ON v.id = p.value_id
      LEFT JOIN v_object_label ol ON ol.id = ar.asserted_by_id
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
  const theirs = !!current.asserted_by_id && current.asserted_by_id !== context.ownerEntityId
  const agreed = theirs
    ? await ownerClaimOf(context.db, context.ownerEntityId, {
        propositionId: current.proposition_id,
        polarity: current.polarity,
        modality: current.modality,
      })
    : null
  return {
    summary:
      current.proposition_kind === 'classification'
        ? `${subjectLabel} is a ${current.definition_label}`
        : current.proposition_kind === 'property'
          ? `${subjectLabel} · ${current.definition_label}: ${value ? formatValue(value, { locale: context.locale }) : ''}`
          : `${current.definition_label} connection`,
    propositionKind: current.proposition_kind,
    revision: current.revision,
    ...(theirs && current.asserted_by_id
      ? {
          assertedBy: {
            id: current.asserted_by_id,
            label: current.asserted_by_label ?? 'Someone',
          },
        }
      : {}),
    ...(agreed ? { agreedAs: agreed } : {}),
    ...(value && current.proposition_kind === 'property' ? { value } : {}),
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

export async function countDefinitionUsage(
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
