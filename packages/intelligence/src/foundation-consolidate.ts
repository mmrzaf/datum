import { findConflicts, type ServiceContext } from '@datum/application'
import type {
  ExtractionResult,
  FoundationReconciliation,
  FoundationStats,
  FoundationSynthesis,
} from '@datum/contracts'
import { foldLabel } from '@datum/kernel'
import { sql } from 'kysely'
import { reviewExtraction } from './extraction-review'
import { loadRunIdentityOptions, mergeDuplicateIdentities } from './foundation-identity'
import {
  batchFoundationExtraction,
  mergeFoundationExtractions,
  mergeSynthesisIntoExtraction,
} from './foundation-plan'
import { autoOf } from './foundation-segment'
import { parseJson, type RunRecord } from './foundation-store'
import { hasReviewableContent } from './split'

export async function refreshFoundationRunStats(
  context: ServiceContext,
  runId: string,
): Promise<FoundationStats> {
  const runRows = await sql<{
    source_id: string
    source_revision_id: string
    stats: unknown
  }>`
    SELECT source_id, source_revision_id, stats
      FROM ingestion_runs
     WHERE id = ${runId}
  `.execute(context.db)
  const run = runRows.rows[0]
  if (!run) throw new Error('Foundation run not found')
  const segments = await context.db
    .selectFrom('ingestion_segments')
    .select(['status'])
    .where('run_id', '=', runId)
    .execute()
  const proposals = await context.db
    .selectFrom('proposals')
    .selectAll()
    .select(
      sql<boolean>`EXISTS (
        SELECT 1 FROM ingestion_segments seg WHERE seg.proposal_id = proposals.id
      )`.as('is_segment'),
    )
    .where('ingestion_run_id', '=', runId)
    .execute()
  let autoEntities = 0
  let autoRelations = 0
  let autoClaims = 0
  const consolidated = proposals.filter((proposal) => !proposal.is_segment)
  const pendingConsolidated = consolidated.filter((proposal) => proposal.status === 'pending')
  const approvedConsolidated = consolidated.filter((proposal) => proposal.status === 'approved')
  const reviewPool = consolidated.length
    ? pendingConsolidated
    : proposals.filter((proposal) => proposal.is_segment && proposal.status === 'pending')
  const recordedReviewPool = consolidated.length ? approvedConsolidated : []
  let reviewEntities = 0
  let reviewRelations = 0
  let reviewClaims = 0
  let recordedEntities = 0
  let recordedRelations = 0
  let recordedClaims = 0
  let unresolved = 0
  let suggestions = 0
  for (const proposal of proposals) {
    const auto = autoOf(proposal.auto_integrated)
    if (auto) {
      autoEntities += Number(auto.entities ?? 0)
      autoRelations += Number(auto.relations ?? 0)
      autoClaims += Number(auto.claims ?? 0)
    }
  }
  for (const proposal of reviewPool) {
    const extraction = parseJson<ExtractionResult>(proposal.extraction)
    if (!extraction) continue
    reviewEntities += extraction.entities.length
    reviewRelations += extraction.relations.length
    reviewClaims += extraction.claims.length
    unresolved += extraction.unresolved.length
    suggestions += extraction.suggestedDefinitions.length
  }
  for (const proposal of recordedReviewPool) {
    const extraction = parseJson<ExtractionResult>(proposal.extraction)
    if (!extraction) continue
    recordedEntities += extraction.entities.length
    recordedRelations += extraction.relations.length
    recordedClaims += extraction.claims.length
  }
  const registry = await context.db
    .selectFrom('ingestion_run_entities')
    .select(({ fn }) => fn.countAll<string>().as('count'))
    .where('run_id', '=', runId)
    .executeTakeFirst()
  const questions = await context.db
    .selectFrom('clarifications')
    .select(({ fn }) => fn.countAll<string>().as('count'))
    .where('ingestion_run_id', '=', runId)
    .where('status', '=', 'open')
    .executeTakeFirst()
  const rangeRows = await sql<{
    from_date: string | null
    to_date: string | null
    approximate: boolean | null
  }>`
    SELECT min(ar.valid_from_date)::text AS from_date,
           max(COALESCE(ar.valid_to_date, ar.valid_from_date))::text AS to_date,
           bool_or(ar.approximate) AS approximate
      FROM evidence e
      JOIN assertion_revisions ar ON ar.id = e.assertion_revision_id
     WHERE e.source_revision_id = ${run.source_revision_id}
  `.execute(context.db)
  const occurrenceRows = await sql<{
    from_date: string | null
    to_date: string | null
  }>`
    SELECT min(COALESCE(v.date_value::text, v.instant_value::date::text))::text AS from_date,
           max(COALESCE(v.date_value::text, v.instant_value::date::text))::text AS to_date
      FROM evidence e
      JOIN assertion_revisions ar ON ar.id = e.assertion_revision_id
      JOIN propositions p ON p.id = ar.proposition_id
      JOIN definitions d ON d.id = p.definition_id
      JOIN values v ON v.id = p.value_id
     WHERE e.source_revision_id = ${run.source_revision_id}
       AND d.key IN (
         'core.occurred_at', 'core.due', 'core.completed_at', 'core.target_date',
         'core.cancelled_at'
       )
  `.execute(context.db)
  const range = rangeRows.rows[0]
  const occurrence = occurrenceRows.rows[0]
  const fromDates = [range?.from_date, occurrence?.from_date].filter(
    (value): value is string => !!value,
  )
  const toDates = [range?.to_date, occurrence?.to_date].filter((value): value is string => !!value)
  const rangeFrom = fromDates.sort()[0] ?? null
  const rangeTo = toDates.sort().at(-1) ?? null
  const previousStats = parseJson<FoundationStats>(run.stats)
  const stats: FoundationStats = {
    characters: previousStats?.characters ?? 0,
    segments: segments.length,
    completedSegments: segments.filter((segment) => segment.status === 'completed').length,
    failedSegments: segments.filter((segment) => segment.status === 'failed').length,
    entities: Number(registry?.count ?? '0') + recordedEntities + reviewEntities,
    relations: autoRelations + recordedRelations + reviewRelations,
    claims: autoClaims + recordedClaims + reviewClaims,
    autoApplied: {
      entities: autoEntities,
      relations: autoRelations,
      claims: autoClaims,
    },
    review: {
      entities: reviewEntities,
      relations: reviewRelations,
      claims: reviewClaims,
    },
    unresolved,
    questions: Number(questions?.count ?? 0),
    suggestions,
    timeRange:
      rangeFrom || rangeTo
        ? {
            from: rangeFrom,
            to: rangeTo,
            approximate: range?.approximate ?? false,
          }
        : null,
  }
  await context.db
    .updateTable('ingestion_runs')
    .set({ stats: JSON.stringify(stats), updated_at: sql`now()` })
    .where('id', '=', runId)
    .execute()
  return stats
}

export async function consolidateRun(
  context: ServiceContext,
  run: RunRecord,
  synthesis?: ExtractionResult | null,
): Promise<{
  proposals: number
  duplicateEntities: number
  duplicateClaims: number
  duplicateRelations: number
}> {
  const rows = await sql<{
    id: string
    extraction: unknown
    ordinal: number
  }>`
    SELECT p.id, p.extraction, seg.ordinal
      FROM proposals p
      JOIN ingestion_segments seg ON seg.proposal_id = p.id
     WHERE p.ingestion_run_id = ${run.id} AND p.status = 'pending'
     ORDER BY seg.ordinal
  `.execute(context.db)
  if (!rows.rows.length) {
    return { proposals: 0, duplicateEntities: 0, duplicateClaims: 0, duplicateRelations: 0 }
  }
  const inputs = rows.rows
    .map((row) => {
      const extraction = parseJson<ExtractionResult>(row.extraction)
      return extraction ? { ordinal: row.ordinal, extraction } : null
    })
    .filter((item): item is { ordinal: number; extraction: ExtractionResult } => !!item)
  if (!inputs.length) {
    return { proposals: 0, duplicateEntities: 0, duplicateClaims: 0, duplicateRelations: 0 }
  }
  const merged = mergeFoundationExtractions(inputs)
  let extraction = merged.extraction
  let duplicateEntities = merged.duplicateEntities
  let duplicateClaims = merged.duplicateClaims
  let duplicateRelations = merged.duplicateRelations
  if (synthesis) {
    const synthesized = mergeSynthesisIntoExtraction(extraction, synthesis)
    extraction = synthesized.extraction
    duplicateClaims += synthesized.duplicateClaims
    duplicateRelations += synthesized.duplicateRelations
  }
  const identities = mergeDuplicateIdentities(
    extraction,
    await loadRunIdentityOptions(context, run.id),
  )
  extraction = identities.extraction
  duplicateEntities += identities.duplicateEntities
  duplicateClaims += identities.duplicateClaims
  duplicateRelations += identities.duplicateRelations
  const batches = batchFoundationExtraction(extraction)
  const sourceText = run.content_text ?? ''
  const prepared: Array<{
    extraction: ExtractionResult
    diagnostics: unknown
    review: { requiresReview: boolean; reasons: string[] }
  }> = []
  for (const batch of batches) {
    if (!hasReviewableContent(batch)) continue
    const { review } = await reviewExtraction(context, sourceText, batch)
    prepared.push({
      extraction: batch,
      diagnostics: review.diagnostics,
      review: {
        requiresReview: true,
        reasons: review.reasons,
      },
    })
  }
  if (!prepared.length) {
    await context.db
      .updateTable('proposals')
      .set({
        status: 'superseded',
        reviewed_at: sql`now()`,
        reviewed_by: context.ownerEntityId,
        note: 'Consolidated into the narrative review',
      })
      .where(
        'id',
        'in',
        rows.rows.map((row) => row.id),
      )
      .where('status', '=', 'pending')
      .execute()
    return {
      proposals: 0,
      duplicateEntities,
      duplicateClaims,
      duplicateRelations,
    }
  }
  await context.db.transaction().execute(async (tx) => {
    for (const [index, batch] of prepared.entries()) {
      await tx
        .insertInto('proposals')
        .values({
          source_revision_id: run.source_revision_id,
          attempt_id: null,
          status: 'pending',
          extraction: JSON.stringify(batch.extraction),
          diagnostics: JSON.stringify(batch.diagnostics),
          review: JSON.stringify(batch.review),
          note: `Consolidated from ${rows.rows.length} foundation reading segments${synthesis ? ' and a whole-document synthesis' : ''}${prepared.length > 1 ? ` · part ${index + 1} of ${prepared.length}` : ''}.`,
          ingestion_run_id: run.id,
        })
        .execute()
    }
    await sql`
      UPDATE proposals
         SET status = 'superseded',
             reviewed_at = now(),
             reviewed_by = ${context.ownerEntityId},
             note = COALESCE(note, 'Consolidated into the narrative review')
       WHERE id IN (${sql.join(
         rows.rows.map((row) => sql`${row.id}::uuid`),
         sql`, `,
       )})
         AND status = 'pending'
    `.execute(tx)
  })
  return {
    proposals: prepared.length,
    duplicateEntities,
    duplicateClaims,
    duplicateRelations,
  }
}

export async function reconcileRun(
  context: ServiceContext,
  run: RunRecord,
  duplicates: { duplicateClaims: number; duplicateRelations: number },
  synthesis?: FoundationSynthesis | null,
): Promise<FoundationReconciliation> {
  const entities = await context.db
    .selectFrom('ingestion_run_entities')
    .select(['entity_id', 'label', 'aliases', 'type_keys'])
    .where('run_id', '=', run.id)
    .orderBy('label')
    .execute()
  const groups = new Map<string, Set<string>>()
  for (const entity of entities) {
    for (const value of [entity.label, ...entity.aliases]) {
      const key = foldLabel(value)
      if (key.length < 2) continue
      const group = groups.get(key) ?? new Set<string>()
      group.add(entity.entity_id)
      groups.set(key, group)
    }
  }
  const seen = new Set<string>()
  const byId = new Map(entities.map((entity) => [entity.entity_id, entity]))
  const candidates: FoundationReconciliation['identityCandidates'] = []
  for (const [key, ids] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (ids.size < 2) continue
    const sorted = [...ids].sort()
    const signature = sorted.join(':')
    if (seen.has(signature)) continue
    seen.add(signature)
    const members = sorted
      .map((id) => byId.get(id))
      .filter((item): item is NonNullable<typeof item> => !!item)
    if (!members.length) continue
    candidates.push({
      label: members[0]?.label ?? key,
      reason:
        'The same name or alias appears on more than one imported identity. Datum kept them separate; confirm whether they are the same.',
      entities: members.map((member) => ({
        id: member.entity_id,
        label: member.label,
        typeLabels: member.type_keys.map((item) =>
          item.replace(/^core\./, '').replaceAll('_', ' '),
        ),
      })),
    })
    if (candidates.length >= 8) break
  }
  const allConflicts = await findConflicts(context)
  const conflicts = allConflicts.filter(
    (group) =>
      group.kind === 'conflict' &&
      group.claims.some((claim) =>
        claim.evidence.some((evidence) => evidence.sourceId === run.source_id),
      ),
  )
  for (const candidate of candidates.slice(0, 3)) {
    const question = `Are the “${candidate.label}” entries the same identity or different?`
    const existing = await context.db
      .selectFrom('clarifications')
      .select('id')
      .where('ingestion_run_id', '=', run.id)
      .where(sql<boolean>`lower(question) = lower(${question})`)
      .executeTakeFirst()
    if (existing) continue
    await context.db
      .insertInto('clarifications')
      .values({
        source_id: run.source_id,
        source_revision_id: run.source_revision_id,
        proposal_id: null,
        question,
        rationale: candidate.reason,
        candidates: JSON.stringify(['Same identity', 'Different identities', 'Not sure yet']),
        ingestion_run_id: run.id,
        status: 'open',
      })
      .execute()
  }
  const reconciliation: FoundationReconciliation = {
    identityCandidates: candidates,
    conflictCount: conflicts.length,
    duplicateClaims: duplicates.duplicateClaims,
    duplicateRelations: duplicates.duplicateRelations,
    notes: [
      ...(synthesis ? [`Whole-document synthesis: ${synthesis.summary.slice(0, 1_000)}`] : []),
      candidates.length
        ? `${candidates.length} possible identity overlap(s) were kept separate rather than merged by name.`
        : 'No duplicate names required a separate identity decision.',
      conflicts.length
        ? `${conflicts.length} disagreement(s) are visible as conflicts rather than silently resolved.`
        : 'No accepted claims in this narrative conflict directly.',
    ],
    synthesis: synthesis ?? null,
  }
  await context.db
    .updateTable('ingestion_runs')
    .set({ reconciliation: JSON.stringify(reconciliation), updated_at: sql`now()` })
    .where('id', '=', run.id)
    .execute()
  return reconciliation
}
