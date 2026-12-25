import { type OpenItem, openItems, type ServiceContext } from '@datum/application'
import {
  DatumError,
  type ExtractionRef,
  type ExtractionResult,
  type ExtractionValue,
  extractionResultSchema,
  formatDateValue,
  isBlockingDiagnostic,
  type ProposalDetail,
  type ProposalSummary,
  type ProposalUpdateRequest,
  type SuggestedDefinition,
} from '@datum/contracts'
import { loadCatalog } from '@datum/database'
import { formatValue } from '@datum/kernel'
import { refreshSearchDocuments } from '@datum/query'
import { sql } from 'kysely'
import { reviseExtraction } from './extraction'
import { currentConnections, openItemChange, reviewExtraction } from './extraction-review'
import { refreshFoundationRunStats } from './foundation-consolidate'
import {
  loadRunIdentityOptions,
  mergeDuplicateIdentities,
  prepareFoundationProposal,
} from './foundation-identity'
import { integrateExtraction } from './integrate'
import type { AiProvider } from './provider'
import { pruneInvalidExtraction } from './review-prune'

interface ProposalRow {
  id: string
  source_revision_id: string
  source_id: string
  source_title: string
  status: 'pending' | 'approved' | 'rejected' | 'superseded'
  extraction: unknown
  original_extraction: unknown
  diagnostics: unknown
  review: unknown
  created_at: Date
  reviewed_at: Date | null
  changeset_id: string | null
  auto_integrated: unknown
  ingestion_run_id: string | null
}

function parseJson(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : value
}

async function loadProposals(
  context: ServiceContext,
  id?: string,
  includeSegments = false,
): Promise<ProposalRow[]> {
  const rows = await sql<ProposalRow>`
    SELECT p.id, p.source_revision_id, s.id AS source_id, s.title AS source_title,
           p.status, p.extraction, p.original_extraction, p.diagnostics, p.review,
           p.created_at, p.reviewed_at, p.changeset_id, p.auto_integrated, p.ingestion_run_id
      FROM proposals p
      JOIN source_revisions sr ON sr.id = p.source_revision_id
      JOIN sources s ON s.id = sr.source_id
     WHERE ${id ? sql`p.id = ${id}` : sql`true`}
       ${includeSegments ? sql`` : sql`AND NOT EXISTS (SELECT 1 FROM ingestion_segments seg WHERE seg.proposal_id = p.id)`}
     ORDER BY p.created_at DESC
     LIMIT 200
  `.execute(context.db)
  return rows.rows
}

async function sourceTextFor(context: ServiceContext, sourceRevisionId: string): Promise<string> {
  const rows = await sql<{ content_text: string | null }>`
    SELECT content_text FROM source_revisions WHERE id = ${sourceRevisionId}
  `.execute(context.db)
  return rows.rows[0]?.content_text ?? ''
}

function correctionsOf(row: ProposalRow): string[] {
  const review = parseJson(row.review) as { corrections?: string[] } | null
  return review?.corrections ?? []
}

/** What a quote may be checked against: the original text plus the owner's corrections. */
async function evidenceTextFor(context: ServiceContext, row: ProposalRow): Promise<string> {
  const source = await sourceTextFor(context, row.source_revision_id)
  const corrections = correctionsOf(row)
  return corrections.length ? `${source}\n\n${corrections.join('\n')}` : source
}

function reviewOf(row: ProposalRow): { requiresReview: boolean; reasons: string[] } {
  const review = parseJson(row.review) as { requiresReview?: boolean; reasons?: string[] } | null
  return {
    requiresReview: review?.requiresReview ?? false,
    reasons: review?.reasons ?? [],
  }
}

function isAutoApplying(row: ProposalRow): boolean {
  const review = parseJson(row.review) as { autoApplying?: boolean } | null
  return review?.autoApplying === true
}

function diagnosticsOf(row: ProposalRow): ProposalDetail['diagnostics'] {
  const diagnostics = parseJson(row.diagnostics) as ProposalDetail['diagnostics'] | null
  return Array.isArray(diagnostics) ? diagnostics : []
}

/** What a proposal's automatic integration recorded, as stored with it. */
export function autoAppliedCounts(
  stored: unknown,
): { entities: number; relations: number; claims: number; updates: number } | undefined {
  const value = parseJson(stored) as {
    entities?: number
    relations?: number
    claims?: number
    updates?: number
  } | null
  if (!value) return undefined
  return {
    entities: Number(value.entities ?? 0),
    relations: Number(value.relations ?? 0),
    claims: Number(value.claims ?? 0),
    updates: Number(value.updates ?? 0),
  }
}

export async function listProposals(context: ServiceContext): Promise<ProposalSummary[]> {
  const rows = await loadProposals(context)
  return rows.map((row) => {
    const extraction = extractionResultSchema.parse(parseJson(row.extraction))
    const review = reviewOf(row)
    const autoApplied = autoAppliedCounts(row.auto_integrated)
    return {
      id: row.id,
      sourceId: row.source_id,
      sourceTitle: row.source_title,
      status: row.status,
      summary: extraction.summary,
      entityCount: extraction.entities.length,
      relationCount: extraction.relations.length,
      claimCount: extraction.claims.length,
      updateCount: extraction.updates.length,
      unresolvedCount: extraction.unresolved.length,
      requiresReview: review.requiresReview || row.status === 'pending',
      reviewReasons: review.reasons,
      createdAt: row.created_at.toISOString(),
      reviewedAt: row.reviewed_at?.toISOString() ?? null,
      ...(autoApplied ? { autoApplied } : {}),
      ...(row.ingestion_run_id ? { ingestionRunId: row.ingestion_run_id } : {}),
    }
  })
}

function valueText(
  value: ExtractionValue,
  entities: ReadonlyMap<string, { label: string }>,
  options: { locale: string; timezone: string; labels: ReadonlyMap<string, string> },
): string {
  if (value.kind === 'tempReference') return entities.get(value.id)?.label ?? value.id
  return formatValue(value, {
    locale: options.locale,
    timezone: options.timezone,
    resolveReference: (id) => options.labels.get(id),
  })
}

/** Display names of the established objects a proposal points at. */
async function existingObjectLabels(
  context: ServiceContext,
  extraction: ExtractionResult,
): Promise<Map<string, string>> {
  const ids = new Set<string>()
  for (const entity of extraction.entities) if (entity.existingId) ids.add(entity.existingId)
  const add = (ref: ExtractionRef | undefined) => {
    if (ref?.kind === 'existing') ids.add(ref.id)
  }
  for (const relation of extraction.relations) {
    for (const term of Object.values(relation.roles)) {
      if ('value' in term) {
        if (term.value.kind === 'reference') ids.add(term.value.id)
      } else {
        add(term)
      }
    }
    for (const property of relation.properties) {
      if (property.value.kind === 'reference') ids.add(property.value.id)
    }
  }
  for (const claim of extraction.claims) {
    add(claim.subject)
    if (claim.value.kind === 'reference') ids.add(claim.value.id)
  }
  if (ids.size === 0) return new Map()
  const rows = await sql<{ id: string; label: string }>`
    SELECT id, label FROM v_object_label
     WHERE id IN (${sql.join(
       [...ids].map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
  `.execute(context.db)
  return new Map(rows.rows.map((row) => [row.id, row.label]))
}

export async function getProposal(
  context: ServiceContext,
  proposalId: string,
): Promise<ProposalDetail | null> {
  const rows = await loadProposals(context, proposalId)
  const row = rows[0]
  if (!row) return null
  const extraction = extractionResultSchema.parse(parseJson(row.extraction))
  const catalog = await loadCatalog(context.db)
  const labels = new Map<string, string>(
    [...catalog.byKey.entries()].map(([key, value]) => [key, value.label]),
  )
  const review = reviewOf(row)
  const entityMap = new Map(extraction.entities.map((entity) => [entity.tempId, entity]))
  const propertyLabels = (key: string) => labels.get(key) ?? key
  const existingLabels = await existingObjectLabels(context, extraction)
  const [connections, items] = extraction.updates.length
    ? await Promise.all([
        currentConnections(
          context,
          extraction.updates.map((item) => item.relation),
        ),
        openItems(context),
      ])
    : [new Map() as Awaited<ReturnType<typeof currentConnections>>, new Map<string, OpenItem>()]
  const valueOptions = {
    locale: context.locale,
    timezone: context.timezone,
    labels: existingLabels,
  }
  const refLabel = (ref: ExtractionRef): string =>
    ref.kind === 'me'
      ? 'You'
      : ref.kind === 'existing'
        ? (existingLabels.get(ref.id) ?? 'an unavailable record')
        : (entityMap.get(ref.id)?.label ?? ref.id)
  const preview = {
    entities: extraction.entities.map((entity) => ({
      tempId: entity.tempId,
      label: entity.label,
      typeLabels: entity.types.map(propertyLabels),
      ...(entity.existingId ? { existingId: entity.existingId } : {}),
      isNew: !entity.existingId,
    })),
    relations: extraction.relations.map((relation) => ({
      typeKey: relation.type,
      typeLabel: propertyLabels(relation.type),
      roles: Object.entries(relation.roles).map(([role, target]) => ({
        role,
        label:
          'value' in target ? valueText(target.value, entityMap, valueOptions) : refLabel(target),
      })),
    })),
    claims: extraction.claims.map((claim) => ({
      subjectLabel: refLabel(claim.subject),
      propertyLabel: propertyLabels(claim.property),
      valueLabel: valueText(claim.value, entityMap, valueOptions),
    })),
    updates: extraction.updates.map((item) => {
      const connection = connections.get(item.relation)
      const open = items.get(item.relation)
      const quote = item.evidence[0]?.quote
      return {
        change: openItemChange(item, open) ?? item.change,
        connectionLabel: open
          ? open.label.replaceAll('the owner', 'you').replace(/^you/, 'You')
          : connection
            ? `${propertyLabels(connection.type)}${connection.who ? ` · ${connection.who}` : ''}`
            : 'A connection that no longer exists',
        ...(item.from ? { fromLabel: formatDateValue(item.from, context.locale) } : {}),
        ...(item.to ? { toLabel: formatDateValue(item.to, context.locale) } : {}),
        ...(item.amount ? { amountLabel: `${item.amount.amount} ${item.amount.currency}` } : {}),
        ...(quote ? { quote } : {}),
      }
    }),
    suggestedDefinitions: extraction.suggestedDefinitions as SuggestedDefinition[],
    warnings: extraction.warnings,
  }
  const autoApplied = autoAppliedCounts(row.auto_integrated)
  return {
    id: row.id,
    sourceId: row.source_id,
    sourceTitle: row.source_title,
    status: row.status,
    summary: extraction.summary,
    entityCount: extraction.entities.length,
    relationCount: extraction.relations.length,
    claimCount: extraction.claims.length,
    updateCount: extraction.updates.length,
    unresolvedCount: extraction.unresolved.length,
    requiresReview: review.requiresReview || row.status === 'pending',
    reviewReasons: review.reasons,
    createdAt: row.created_at.toISOString(),
    reviewedAt: row.reviewed_at?.toISOString() ?? null,
    ...(autoApplied ? { autoApplied } : {}),
    ...(row.ingestion_run_id ? { ingestionRunId: row.ingestion_run_id } : {}),
    extraction,
    edited: row.original_extraction !== null,
    preview,
    diagnostics: diagnosticsOf(row),
  }
}

export async function updateProposal(
  context: ServiceContext,
  proposalId: string,
  input: ProposalUpdateRequest,
): Promise<ProposalDetail> {
  const rows = await loadProposals(context, proposalId)
  const row = rows[0]
  if (!row) {
    const error = new Error('Proposal not found')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  if (row.status !== 'pending') {
    const error = new Error(`Proposal is already ${row.status}`)
    Object.assign(error, { code: 'CONFLICT' })
    throw error
  }
  const extraction = extractionResultSchema.parse(input.extraction)
  const { review } = await reviewExtraction(
    context,
    await evidenceTextFor(context, row),
    extraction,
  )
  // Keep the first model output once the owner changes the proposal.
  const original = parseJson(row.original_extraction ?? row.extraction)
  const updated = await context.db
    .updateTable('proposals')
    .set({
      extraction: JSON.stringify(extraction),
      original_extraction: JSON.stringify(original),
      diagnostics: JSON.stringify(review.diagnostics),
      review: JSON.stringify({
        requiresReview: review.requiresReview,
        reasons: review.reasons,
        ...(correctionsOf(row).length ? { corrections: correctionsOf(row) } : {}),
      }),
      ...(input.note ? { note: input.note } : {}),
    })
    .where('id', '=', proposalId)
    .where('status', '=', 'pending')
    .executeTakeFirst()
  if (Number(updated.numUpdatedRows) === 0) {
    const error = new Error('Proposal is no longer pending')
    Object.assign(error, { code: 'CONFLICT' })
    throw error
  }
  const proposal = await getProposal(context, proposalId)
  if (!proposal) {
    const error = new Error('Proposal not found')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  return proposal
}

const looseKey = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/** A suggestion the owner has since created is done, and so is the mention that asked for it. */
async function withoutCreatedSuggestions(
  context: ServiceContext,
  extraction: ExtractionResult,
): Promise<ExtractionResult> {
  if (!extraction.suggestedDefinitions.length) return extraction
  const catalog = await loadCatalog(context.db)
  const created = extraction.suggestedDefinitions.filter((item) => catalog.byKey.has(item.key))
  if (!created.length) return extraction
  const labels = created.map((item) => looseKey(item.label))
  return {
    ...extraction,
    suggestedDefinitions: extraction.suggestedDefinitions.filter(
      (item) => !catalog.byKey.has(item.key),
    ),
    unresolved: extraction.unresolved.filter((item) => {
      const mention = looseKey(item.mention)
      return !labels.some((label) => mention.includes(label) || label.includes(mention))
    }),
  }
}

/** Re-checks every open proposal against the current catalog, e.g. after a type is created. */
export async function revalidatePendingProposals(context: ServiceContext): Promise<void> {
  const rows = (await loadProposals(context)).filter((row) => row.status === 'pending')
  for (const row of rows) {
    if (isAutoApplying(row)) continue
    const before = extractionResultSchema.parse(parseJson(row.extraction))
    const extraction = await withoutCreatedSuggestions(context, before)
    const { review } = await reviewExtraction(
      context,
      await evidenceTextFor(context, row),
      extraction,
    )
    await context.db
      .updateTable('proposals')
      .set({
        extraction: JSON.stringify(extraction),
        diagnostics: JSON.stringify(review.diagnostics),
        review: JSON.stringify({
          requiresReview: review.requiresReview,
          reasons: review.reasons,
          ...(correctionsOf(row).length ? { corrections: correctionsOf(row) } : {}),
        }),
      })
      .where('id', '=', row.id)
      .where('status', '=', 'pending')
      .execute()
  }
}

/**
 * Applies the owner's plain-language correction to a pending proposal in place. The original
 * source is untouched, no new capture or finding is created, and no questions come back.
 */
export async function reviseProposal(
  context: ServiceContext,
  provider: AiProvider,
  proposalId: string,
  instruction: string,
  options: { signal?: AbortSignal } = {},
): Promise<ProposalDetail> {
  const row = (await loadProposals(context, proposalId))[0]
  if (!row) {
    const error = new Error('Proposal not found')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  if (row.status !== 'pending' || isAutoApplying(row)) {
    const error = new Error(`Proposal is already ${row.status}`)
    Object.assign(error, { code: 'CONFLICT' })
    throw error
  }
  const corrections = [...correctionsOf(row), instruction]
  const sourceText = await sourceTextFor(context, row.source_revision_id)
  const revised = await reviseExtraction(context, provider, {
    sourceText: correctionsOf(row).length
      ? `${sourceText}\n\n${correctionsOf(row).join('\n')}`
      : sourceText,
    current: extractionResultSchema.parse(parseJson(row.extraction)),
    instruction,
    problems: diagnosticsOf(row)
      .filter((item) => isBlockingDiagnostic(item.code))
      .map((item) => `${item.code}: ${item.message}${item.item ? ` (${item.item})` : ''}`),
    ...(options.signal ? { signal: options.signal } : {}),
  })
  const extraction = await withoutCreatedSuggestions(context, revised)
  const { review } = await reviewExtraction(
    context,
    `${sourceText}\n\n${corrections.join('\n')}`,
    extraction,
  )
  const original = parseJson(row.original_extraction ?? row.extraction)
  await context.db
    .updateTable('proposals')
    .set({
      extraction: JSON.stringify(extraction),
      original_extraction: JSON.stringify(original),
      diagnostics: JSON.stringify(review.diagnostics),
      review: JSON.stringify({
        requiresReview: review.requiresReview,
        reasons: review.reasons,
        corrections,
      }),
    })
    .where('id', '=', proposalId)
    .where('status', '=', 'pending')
    .execute()
  const proposal = await getProposal(context, proposalId)
  if (!proposal) {
    const error = new Error('Proposal not found')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  return proposal
}

/**
 * Removes every blocking item from a pending proposal without inventing replacements. Dropped items
 * remain visible as non-blocking diagnostics, and the original extraction is retained for recovery.
 */
export async function pruneInvalidProposal(
  context: ServiceContext,
  proposalId: string,
): Promise<ProposalDetail> {
  const row = (await loadProposals(context, proposalId))[0]
  if (!row) throw new DatumError('NOT_FOUND', 'Proposal not found')
  if (row.status !== 'pending' || isAutoApplying(row)) {
    throw new DatumError('CONFLICT', `Proposal is already ${row.status}`)
  }
  const extraction = extractionResultSchema.parse(parseJson(row.extraction))
  const sourceText = await evidenceTextFor(context, row)
  const pruned = await pruneInvalidExtraction(context, sourceText, extraction)
  if (pruned.remainingBlocking.length) {
    throw new DatumError('CONFLICT', 'Some blocking items could not be removed automatically', {
      details: pruned.remainingBlocking,
    })
  }
  const { review } = await reviewExtraction(context, sourceText, pruned.extraction)
  const totalRemoved =
    pruned.removed.entities +
    pruned.removed.relations +
    pruned.removed.claims +
    pruned.removed.updates
  const original = parseJson(row.original_extraction ?? row.extraction)
  await context.db
    .updateTable('proposals')
    .set({
      extraction: JSON.stringify(pruned.extraction),
      original_extraction: JSON.stringify(original),
      diagnostics: JSON.stringify([...review.diagnostics, ...pruned.removedItems]),
      review: JSON.stringify({
        requiresReview: review.requiresReview,
        reasons: [
          ...review.reasons,
          ...(totalRemoved
            ? [
                `Datum removed ${totalRemoved} malformed item(s) before approval; the source is unchanged.`,
              ]
            : []),
        ],
        ...(correctionsOf(row).length ? { corrections: correctionsOf(row) } : {}),
      }),
    })
    .where('id', '=', proposalId)
    .where('status', '=', 'pending')
    .execute()
  const proposal = await getProposal(context, proposalId)
  if (!proposal) throw new DatumError('NOT_FOUND', 'Proposal not found')
  return proposal
}

/** Whether everything in a pending finding is clear enough to add without asking the owner. */
export async function isClear(context: ServiceContext, proposalId: string): Promise<boolean> {
  const row = (await loadProposals(context, proposalId))[0]
  if (row?.status !== 'pending' || isAutoApplying(row)) return false
  const review = parseJson(row.review) as { requiresReview?: boolean } | null
  return review?.requiresReview === false
}

export async function approveProposal(
  context: ServiceContext,
  proposalId: string,
): Promise<{
  changesetId: string
  affectedObjects: Array<{ id: string; kind: string; label: string }>
  warnings: Array<{ code: string; message: string }>
}> {
  const rows = await loadProposals(context, proposalId)
  const row = rows[0]
  if (!row) {
    const error = new Error('Proposal not found')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  if (row.status !== 'pending') {
    const error = new Error(`Proposal is already ${row.status}`)
    Object.assign(error, { code: 'CONFLICT' })
    throw error
  }
  if (isAutoApplying(row)) {
    const error = new Error('Datum is still applying the safe part of this interpretation')
    Object.assign(error, { code: 'CONFLICT' })
    throw error
  }
  const cleaned = await withoutCreatedSuggestions(
    context,
    extractionResultSchema.parse(parseJson(row.extraction)),
  )
  const extraction = row.ingestion_run_id
    ? mergeDuplicateIdentities(cleaned, await loadRunIdentityOptions(context, row.ingestion_run_id))
        .extraction
    : cleaned
  const prepared = row.ingestion_run_id
    ? await prepareFoundationProposal(context, extraction, {
        runId: row.ingestion_run_id,
        sourceRevisionId: row.source_revision_id,
      })
    : extraction
  // Revalidate against the current catalog and source, so a correction that
  // fixed an issue (or a newly created definition) is reflected immediately.
  const { review } = await reviewExtraction(context, await evidenceTextFor(context, row), prepared)
  await context.db
    .updateTable('proposals')
    .set({
      ...(prepared !== extraction ? { extraction: JSON.stringify(prepared) } : {}),
      diagnostics: JSON.stringify(review.diagnostics),
      review: JSON.stringify({
        requiresReview: review.requiresReview,
        reasons: review.reasons,
        ...(correctionsOf(row).length ? { corrections: correctionsOf(row) } : {}),
      }),
    })
    .where('id', '=', proposalId)
    .execute()
  if (
    prepared.entities.length +
      prepared.relations.length +
      prepared.claims.length +
      prepared.updates.length ===
    0
  ) {
    const error = new Error('The proposal has no records to integrate; reject it instead')
    Object.assign(error, { code: 'CONFLICT' })
    throw error
  }
  const blocking = review.diagnostics.filter((diagnostic) => isBlockingDiagnostic(diagnostic.code))
  if (blocking.length) {
    const error = new Error('The proposal has validation errors that need correction')
    Object.assign(error, { code: 'CONFLICT', details: blocking })
    throw error
  }
  const integrated = await integrateExtraction(context, {
    proposalId,
    sourceRevisionId: row.source_revision_id,
    extraction: prepared,
  })
  if (row.ingestion_run_id) {
    await refreshFoundationRunStats(context, row.ingestion_run_id).catch(() => undefined)
    // The run creates most identities before the consolidated review exists; a
    // full refresh makes every one of them discoverable, not only the final batch.
    await refreshSearchDocuments(context.db).catch(() => undefined)
  }
  return {
    changesetId: integrated.changesetId,
    affectedObjects: integrated.affectedObjects,
    warnings: integrated.warnings,
  }
}

export async function rejectProposal(
  context: ServiceContext,
  proposalId: string,
  note?: string,
): Promise<void> {
  const rows = await loadProposals(context, proposalId)
  if (!rows[0]) {
    const error = new Error('Pending proposal not found')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  if (isAutoApplying(rows[0])) {
    const error = new Error('Datum is still applying the safe part of this interpretation')
    Object.assign(error, { code: 'CONFLICT' })
    throw error
  }
  const runId = rows[0].ingestion_run_id
  const updated = await context.db
    .updateTable('proposals')
    .set({
      status: 'rejected',
      reviewed_at: sql`now()`,
      reviewed_by: context.ownerEntityId,
      note: note ?? null,
    })
    .where('id', '=', proposalId)
    .where('status', '=', 'pending')
    .executeTakeFirst()
  if (Number(updated.numUpdatedRows) === 0) {
    const error = new Error('Pending proposal not found')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  if (runId) await refreshFoundationRunStats(context, runId).catch(() => undefined)
}

export async function pendingProposalCount(context: ServiceContext): Promise<number> {
  const row = await context.db
    .selectFrom('proposals')
    .select(({ fn }) => fn.countAll<string>().as('count'))
    .where('status', '=', 'pending')
    .where(sql<boolean>`NOT EXISTS (
      SELECT 1 FROM ingestion_segments seg WHERE seg.proposal_id = proposals.id
    )`)
    .executeTakeFirst()
  return Number(row?.count ?? '0')
}
