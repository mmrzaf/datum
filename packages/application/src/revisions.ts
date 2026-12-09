import {
  type AssertionStatus,
  type EpistemicBasis,
  type EvidenceInput,
  type Modality,
  normalizeValidity,
  type Polarity,
  type Validity,
  valueSchema,
} from '@datum/contracts'
import type { CatalogSnapshot } from '@datum/database'
import { sql } from 'kysely'
import {
  loadCurrentAssertions,
  prepareEvidence,
  recordAssertion,
  recordProposition,
  validityFromCurrent,
} from './assertions'
import type { ChangeRecorder, Executor } from './changeset'
import { newId } from './ids'

export interface ReviseAssertionOptions {
  assertionId: string
  expectedRevision: number
  note?: string
  replacementValue?: unknown
  status?: AssertionStatus
  basis?: EpistemicBasis
  modality?: Modality
  polarity?: Polarity
  validity?: Validity
  evidence?: EvidenceInput[]
  /** Keep the evidence already on the current revision and add the new rows after it. */
  appendEvidence?: boolean
  changesetId: string
}

export async function reviseAssertion(
  db: Executor,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  options: ReviseAssertionOptions,
): Promise<{ assertionId: string; revision: number; revisionId: string }> {
  const current = (await loadCurrentAssertions(db, [options.assertionId])).get(options.assertionId)
  if (!current) {
    const error = new Error('Assertion not found')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  if (current.revision !== options.expectedRevision) {
    const error = new Error(
      `Claim changed since it was opened (expected revision ${options.expectedRevision}, current ${current.revision})`,
    )
    Object.assign(error, {
      code: 'REVISION_CONFLICT',
      details: { currentRevision: current.revision },
    })
    throw error
  }
  const proposition = await db
    .selectFrom('propositions')
    .selectAll()
    .where('id', '=', current.propositionId)
    .executeTakeFirstOrThrow()

  let propositionId = current.propositionId
  if (options.replacementValue !== undefined) {
    if (proposition.kind !== 'property') {
      const error = new Error('Only a property claim can replace its value directly')
      Object.assign(error, { code: 'UNSUPPORTED' })
      throw error
    }
    const definition = catalog.requireId(proposition.definition_id)
    const value = valueSchema.parse(options.replacementValue)
    if (!proposition.subject_id) {
      const error = new Error('Property claim has no subject')
      Object.assign(error, { code: 'INVALID_STATE' })
      throw error
    }
    const replacement = await recordProposition(db, catalog, {
      kind: 'property',
      subjectId: proposition.subject_id,
      definitionKey: definition.key,
      value,
    })
    propositionId = replacement.propositionId
  }

  const revision = current.revision + 1
  const revisionId = newId()
  const validity = options.validity ?? validityFromCurrent(current)
  const normalized = normalizeValidity(validity)
  await db
    .insertInto('assertion_revisions')
    .values({
      id: revisionId,
      assertion_id: options.assertionId,
      revision,
      proposition_id: propositionId,
      asserted_by_id: current.assertedById,
      reported_by_id: current.reportedById,
      basis: options.basis ?? current.basis,
      status: options.status ?? current.status,
      modality: options.modality ?? current.modality,
      polarity: options.polarity ?? current.polarity,
      validity_kind: normalized.kind,
      valid_from: validity.from ? JSON.stringify(validity.from) : null,
      valid_to: validity.to ? JSON.stringify(validity.to) : null,
      valid_from_date: normalized.fromDate,
      valid_to_date: normalized.toDate,
      approximate: normalized.approximate,
      changeset_id: options.changesetId,
    })
    .execute()

  if (options.evidence && options.evidence.length > 0) {
    if (options.appendEvidence) {
      await sql`
        INSERT INTO evidence (assertion_revision_id, source_revision_id, start_offset, end_offset, excerpt, relation, changeset_id)
        SELECT ${revisionId}::uuid, source_revision_id, start_offset, end_offset, excerpt, relation, ${options.changesetId}::uuid
          FROM evidence
         WHERE assertion_revision_id = ${current.revisionId}
      `.execute(db)
    }
    const evidence = await prepareEvidence(db, options.evidence)
    for (const item of evidence) {
      await db
        .insertInto('evidence')
        .values({
          assertion_revision_id: revisionId,
          source_revision_id: item.sourceRevisionId,
          start_offset: item.start,
          end_offset: item.end,
          excerpt: item.excerpt,
          relation: item.relation,
          changeset_id: options.changesetId,
        })
        .execute()
    }
  } else {
    await sql`
      INSERT INTO evidence (assertion_revision_id, source_revision_id, start_offset, end_offset, excerpt, relation, changeset_id)
      SELECT ${revisionId}::uuid, source_revision_id, start_offset, end_offset, excerpt, relation, ${options.changesetId}::uuid
        FROM evidence
       WHERE assertion_revision_id = ${current.revisionId}
    `.execute(db)
  }
  const contexts = await db
    .selectFrom('assertion_contexts')
    .select('object_id')
    .where('assertion_revision_id', '=', current.revisionId)
    .execute()
  for (const contextRow of contexts) {
    await db
      .insertInto('assertion_contexts')
      .values({ assertion_revision_id: revisionId, object_id: contextRow.object_id })
      .execute()
  }
  await db
    .updateTable('assertions')
    .set({ current_revision: revision, current_proposition_id: propositionId })
    .where('id', '=', options.assertionId)
    .execute()
  recorder.record({
    kind: 'assertion-revision',
    objectId: options.assertionId,
    payload: { revision, note: options.note ?? null, status: options.status ?? current.status },
  })
  recorder.affect({ id: options.assertionId, kind: 'assertion', label: 'Claim' })
  return { assertionId: options.assertionId, revision, revisionId }
}

export async function retractAssertion(
  db: Executor,
  recorder: ChangeRecorder,
  options: {
    assertionId: string
    expectedRevision: number
    reason?: string
    changesetId: string
  },
): Promise<void> {
  const current = (await loadCurrentAssertions(db, [options.assertionId])).get(options.assertionId)
  if (!current) {
    const error = new Error('Assertion not found')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  if (current.revision !== options.expectedRevision) {
    const error = new Error('Claim changed since it was opened')
    Object.assign(error, { code: 'REVISION_CONFLICT' })
    throw error
  }
  const revision = current.revision + 1
  const revisionId = newId()
  const normalized = normalizeValidity(validityFromCurrent(current))
  await db
    .insertInto('assertion_revisions')
    .values({
      id: revisionId,
      assertion_id: options.assertionId,
      revision,
      proposition_id: current.propositionId,
      asserted_by_id: current.assertedById,
      reported_by_id: current.reportedById,
      basis: current.basis,
      status: 'retracted',
      modality: current.modality,
      polarity: current.polarity,
      validity_kind: current.validityKind,
      valid_from: current.validFrom ? JSON.stringify(current.validFrom) : null,
      valid_to: current.validTo ? JSON.stringify(current.validTo) : null,
      valid_from_date: normalized.fromDate,
      valid_to_date: normalized.toDate,
      approximate: current.approximate,
      changeset_id: options.changesetId,
    })
    .execute()
  await db
    .updateTable('assertions')
    .set({ current_revision: revision })
    .where('id', '=', options.assertionId)
    .execute()
  await sql`
    INSERT INTO evidence (assertion_revision_id, source_revision_id, start_offset, end_offset, excerpt, relation, changeset_id)
    SELECT ${revisionId}::uuid, source_revision_id, start_offset, end_offset, excerpt, relation, ${options.changesetId}::uuid
      FROM evidence
     WHERE assertion_revision_id = ${current.revisionId}
  `.execute(db)
  recorder.record({
    kind: 'retract',
    objectId: options.assertionId,
    payload: { revision, reason: options.reason ?? null },
  })
  recorder.affect({ id: options.assertionId, kind: 'assertion', label: 'Retracted claim' })
}

/**
 * The owner takes someone else's claim as their own. A new claim of the same proposition is
 * recorded, asserted by the owner and reported by whoever said it, with the same period, contexts
 * and evidence; the original stays theirs. Adopting what the owner already holds changes nothing.
 */
/**
 * The owner's own current claim of the same proposition, polarity and modality, if they hold one.
 * A claim with no asserter is the owner's.
 */
export async function ownerClaimOf(
  db: Executor,
  ownerId: string,
  claim: { propositionId: string; polarity: string; modality: string },
): Promise<string | null> {
  const held = await sql<{ id: string }>`
    SELECT a.id FROM assertions a
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
     WHERE ar.proposition_id = ${claim.propositionId}
       AND (ar.asserted_by_id IS NULL OR ar.asserted_by_id = ${ownerId})
       AND ar.status <> 'retracted'
       AND ar.polarity = ${claim.polarity} AND ar.modality = ${claim.modality}
     ORDER BY a.created_at, a.id
     LIMIT 1
  `.execute(db)
  return held.rows[0]?.id ?? null
}

export async function adoptAssertion(
  db: Executor,
  ownerId: string,
  recorder: ChangeRecorder,
  options: { assertionId: string; expectedRevision: number; changesetId: string },
): Promise<{ assertionId: string }> {
  const current = (await loadCurrentAssertions(db, [options.assertionId])).get(options.assertionId)
  if (!current) {
    const error = new Error('Assertion not found')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  if (current.revision !== options.expectedRevision) {
    const error = new Error(
      `Claim changed since it was opened (expected revision ${options.expectedRevision}, found ${current.revision})`,
    )
    Object.assign(error, { code: 'REVISION_CONFLICT' })
    throw error
  }
  if (current.status === 'retracted') {
    const error = new Error('A removed claim cannot be adopted')
    Object.assign(error, { code: 'INVALID_VALUE' })
    throw error
  }
  if (current.assertedById === null || current.assertedById === ownerId) {
    return { assertionId: current.assertionId }
  }
  const held = await ownerClaimOf(db, ownerId, current)
  if (held) return { assertionId: held }
  const contexts = await db
    .selectFrom('assertion_contexts')
    .select('object_id')
    .where('assertion_revision_id', '=', current.revisionId)
    .orderBy('object_id')
    .execute()
  const evidence = await db
    .selectFrom('evidence')
    .select(['source_revision_id', 'start_offset', 'end_offset', 'excerpt', 'relation'])
    .where('assertion_revision_id', '=', current.revisionId)
    .orderBy('created_at')
    .orderBy('id')
    .execute()
  const adopted = await recordAssertion(db, {
    propositionId: current.propositionId,
    qualifiers: {
      basis: 'reported',
      status: 'accepted',
      modality: current.modality,
      polarity: current.polarity,
      validity: validityFromCurrent(current),
      assertedById: ownerId,
      reportedById: current.assertedById,
      contextIds: contexts.map((row) => row.object_id),
    },
    evidence: evidence.map((row) => ({
      sourceRevisionId: row.source_revision_id,
      start: row.start_offset,
      end: row.end_offset,
      excerpt: row.excerpt,
      relation: row.relation,
    })),
    changesetId: options.changesetId,
    recorder,
    payload: { adoptedFrom: current.assertionId },
  })
  return { assertionId: adopted.assertionId }
}
