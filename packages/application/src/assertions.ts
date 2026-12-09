import {
  type AssertionStatus,
  type EpistemicBasis,
  type EvidenceInput,
  type Modality,
  normalizeValidity,
  type Polarity,
  type Validity,
  type Value,
  validitySchema,
  valueSchema,
} from '@datum/contracts'
import type { CatalogSnapshot } from '@datum/database'
import { excerptForSpan, locateQuote, validateSpan } from '@datum/kernel'
import { sql } from 'kysely'
import type { ChangeRecorder, Executor } from './changeset'
import { hashObject, newId } from './ids'
import { insertValue, valueContent } from './values'

export interface AssertionQualifiers {
  basis: EpistemicBasis
  status: AssertionStatus
  modality: Modality
  polarity: Polarity
  validity: Validity
  assertedById?: string | null
  reportedById?: string | null
  contextIds?: string[]
}

export interface ResolvedEvidence {
  sourceRevisionId: string
  start: number | null
  end: number | null
  excerpt: string
  relation: 'supports' | 'contradicts' | 'qualifies'
}

/** Sentinel for evidence that applies to the whole source rather than a span. */
export const WHOLE_SOURCE_EXCERPT = 'Whole source'

export interface RecordAssertionOptions {
  assertionId?: string
  propositionId: string
  qualifiers: AssertionQualifiers
  evidence: ResolvedEvidence[]
  changesetId: string
  recorder: ChangeRecorder
  label?: string
  payload?: unknown
}

export async function prepareEvidence(
  db: Executor,
  inputs: readonly EvidenceInput[],
  defaultSourceRevisionId?: string,
): Promise<ResolvedEvidence[]> {
  const resolved: ResolvedEvidence[] = []
  for (const input of inputs) {
    const sourceRevisionId = input.sourceRevisionId ?? defaultSourceRevisionId
    if (!sourceRevisionId) {
      const error = new Error('Evidence requires a source revision')
      Object.assign(error, { code: 'VALIDATION' })
      throw error
    }
    const source = await db
      .selectFrom('source_revisions')
      .select(['content_text'])
      .where('id', '=', sourceRevisionId)
      .executeTakeFirst()
    if (!source) {
      const error = new Error(`Source revision ${sourceRevisionId} not found`)
      Object.assign(error, { code: 'NOT_FOUND' })
      throw error
    }
    if (input.start !== undefined && input.end !== undefined && source.content_text !== null) {
      if (!validateSpan(source.content_text, input.start, input.end)) {
        const error = new Error('Evidence offsets do not fit the source text')
        Object.assign(error, { code: 'VALIDATION' })
        throw error
      }
      resolved.push({
        sourceRevisionId,
        start: input.start,
        end: input.end,
        excerpt: excerptForSpan(source.content_text, input.start, input.end),
        relation: input.relation ?? 'supports',
      })
      continue
    }
    if (input.excerpt && input.excerpt !== WHOLE_SOURCE_EXCERPT && source.content_text) {
      const located = locateQuote(source.content_text, input.excerpt)
      if (!located) {
        const error = new Error('The evidence quote could not be found in the source')
        Object.assign(error, { code: 'VALIDATION', details: { excerpt: input.excerpt } })
        throw error
      }
      resolved.push({
        sourceRevisionId,
        start: located.start,
        end: located.end,
        excerpt: located.excerpt,
        relation: input.relation ?? 'supports',
      })
      continue
    }
    resolved.push({
      sourceRevisionId,
      start: null,
      end: null,
      excerpt: input.excerpt ?? WHOLE_SOURCE_EXCERPT,
      relation: input.relation ?? 'supports',
    })
  }
  return resolved
}

export async function recordAssertion(
  db: Executor,
  options: RecordAssertionOptions,
): Promise<{ assertionId: string; revisionId: string }> {
  const assertionId = options.assertionId ?? newId()
  if (!options.assertionId) {
    await db.insertInto('objects').values({ id: assertionId, kind: 'assertion' }).execute()
    await db.insertInto('assertions').values({ id: assertionId, current_revision: 1 }).execute()
  }
  const existing = await db
    .selectFrom('assertion_revisions')
    .select('revision')
    .where('assertion_id', '=', assertionId)
    .executeTakeFirst()
  if (existing) {
    throw new Error('recordAssertion is only for a new assertion; use reviseAssertion')
  }
  const revision = 1
  const revisionId = newId()
  const validity = validitySchema.parse(options.qualifiers.validity)
  const normalized = normalizeValidity(validity)
  await db
    .insertInto('assertion_revisions')
    .values({
      id: revisionId,
      assertion_id: assertionId,
      revision,
      proposition_id: options.propositionId,
      asserted_by_id: options.qualifiers.assertedById ?? null,
      reported_by_id: options.qualifiers.reportedById ?? null,
      basis: options.qualifiers.basis,
      status: options.qualifiers.status,
      modality: options.qualifiers.modality,
      polarity: options.qualifiers.polarity,
      validity_kind: normalized.kind,
      valid_from: validity.from ? JSON.stringify(validity.from) : null,
      valid_to: validity.to ? JSON.stringify(validity.to) : null,
      valid_from_date: normalized.fromDate,
      valid_to_date: normalized.toDate,
      approximate: normalized.approximate,
      changeset_id: options.changesetId,
    })
    .execute()
  await db
    .updateTable('assertions')
    .set({ current_revision: revision, current_proposition_id: options.propositionId })
    .where('id', '=', assertionId)
    .execute()
  for (const evidence of options.evidence) {
    await db
      .insertInto('evidence')
      .values({
        assertion_revision_id: revisionId,
        source_revision_id: evidence.sourceRevisionId,
        start_offset: evidence.start,
        end_offset: evidence.end,
        excerpt: evidence.excerpt,
        relation: evidence.relation,
        changeset_id: options.changesetId,
      })
      .execute()
  }
  for (const contextId of options.qualifiers.contextIds ?? []) {
    await db
      .insertInto('assertion_contexts')
      .values({ assertion_revision_id: revisionId, object_id: contextId })
      .onConflict((conflict) => conflict.doNothing())
      .execute()
  }
  options.recorder.record({
    kind: 'assertion',
    objectId: assertionId,
    label: options.label,
    payload: options.payload ?? {},
  })
  options.recorder.affect({
    id: assertionId,
    kind: 'assertion',
    label: options.label ?? 'Claim',
  })
  return { assertionId, revisionId }
}

export interface PropositionInput {
  kind: 'classification' | 'property' | 'relation'
  subjectId?: string
  definitionKey: string
  value?: Value
  relationId?: string
  relationRevisionId?: string
}

export async function recordProposition(
  db: Executor,
  catalog: CatalogSnapshot,
  input: PropositionInput,
): Promise<{ propositionId: string; created: boolean }> {
  const definition = catalog.requireKey(input.definitionKey)
  let value: Value | undefined
  let contentHash: string
  if (input.kind === 'classification') {
    if (!input.subjectId) throw new Error('Classification needs a subject')
    contentHash = classificationPropositionHash({
      subjectId: input.subjectId,
      definitionRevisionId: definition.revisionId,
    })
  } else if (input.kind === 'property') {
    if (!input.subjectId || !input.value) throw new Error('Property proposition needs a value')
    value = valueSchema.parse(input.value)
    contentHash = propertyPropositionHash({
      subjectId: input.subjectId,
      definitionRevisionId: definition.revisionId,
      value,
    })
  } else {
    if (!input.relationId || !input.relationRevisionId) {
      throw new Error('Relation proposition needs a relation revision')
    }
    contentHash = hashObject({
      kind: 'relation',
      relationRevisionId: input.relationRevisionId,
      definitionRevisionId: definition.revisionId,
    })
  }

  const existing = await db
    .selectFrom('propositions')
    .select('id')
    .where('content_hash', '=', contentHash)
    .executeTakeFirst()
  if (existing) return { propositionId: existing.id, created: false }

  const propositionId = newId()
  let valueId: string | null = null
  if (value) valueId = await insertValue(db, value)
  await db.insertInto('objects').values({ id: propositionId, kind: 'proposition' }).execute()
  await db
    .insertInto('propositions')
    .values({
      id: propositionId,
      kind: input.kind,
      subject_id: input.subjectId ?? null,
      definition_id: definition.id,
      definition_revision_id: definition.revisionId,
      value_id: valueId,
      relation_id: input.relationId ?? null,
      relation_revision_id: input.relationRevisionId ?? null,
      content_hash: contentHash,
    })
    .execute()
  return { propositionId, created: true }
}

export interface AppendAssertionRevisionOptions {
  assertionId: string
  propositionId: string
  changesetId: string
  recorder: ChangeRecorder
  note?: string
  expectedRevision?: number
  label?: string
  payload?: unknown
  /** Who asserted and reported the claim, and its contexts, when this revision changes them. */
  perspective?: { assertedById: string | null; reportedById: string | null; contextIds: string[] }
}

/**
 * Append a revision to an existing assertion, preserving its epistemic
 * qualifiers and copying evidence and context unless the caller supplies new
 * evidence for the revision. Used when a relation revision, an identity merge
 * or a split changes the proposition supported by the same claim.
 */
export async function appendAssertionRevision(
  db: Executor,
  options: AppendAssertionRevisionOptions,
): Promise<{ revision: number; revisionId: string }> {
  const current = (await loadCurrentAssertions(db, [options.assertionId])).get(options.assertionId)
  if (!current) {
    const error = new Error('Assertion not found')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  if (options.expectedRevision !== undefined && current.revision !== options.expectedRevision) {
    const error = new Error(
      `Claim changed since it was opened (expected revision ${options.expectedRevision}, current ${current.revision})`,
    )
    Object.assign(error, {
      code: 'REVISION_CONFLICT',
      details: { currentRevision: current.revision },
    })
    throw error
  }
  const revision = current.revision + 1
  const revisionId = newId()
  const validity = validityFromCurrent(current)
  const normalized = normalizeValidity(validity)
  await db
    .insertInto('assertion_revisions')
    .values({
      id: revisionId,
      assertion_id: options.assertionId,
      revision,
      proposition_id: options.propositionId,
      asserted_by_id: options.perspective ? options.perspective.assertedById : current.assertedById,
      reported_by_id: options.perspective ? options.perspective.reportedById : current.reportedById,
      basis: current.basis,
      status: current.status,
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
  await sql`
    INSERT INTO evidence (assertion_revision_id, source_revision_id, start_offset, end_offset, excerpt, relation, changeset_id)
    SELECT ${revisionId}::uuid, source_revision_id, start_offset, end_offset, excerpt, relation, ${options.changesetId}::uuid
      FROM evidence
     WHERE assertion_revision_id = ${current.revisionId}
  `.execute(db)
  const contextIds =
    options.perspective?.contextIds ??
    (
      await db
        .selectFrom('assertion_contexts')
        .select('object_id')
        .where('assertion_revision_id', '=', current.revisionId)
        .execute()
    ).map((row) => row.object_id)
  for (const objectId of new Set(contextIds)) {
    await db
      .insertInto('assertion_contexts')
      .values({ assertion_revision_id: revisionId, object_id: objectId })
      .onConflict((conflict) => conflict.doNothing())
      .execute()
  }
  await db
    .updateTable('assertions')
    .set({ current_revision: revision, current_proposition_id: options.propositionId })
    .where('id', '=', options.assertionId)
    .execute()
  options.recorder.record({
    kind: 'assertion-revision',
    objectId: options.assertionId,
    label: options.label,
    payload: { revision, note: options.note ?? null, ...(options.payload as object) },
  })
  options.recorder.affect({
    id: options.assertionId,
    kind: 'assertion',
    label: options.label ?? 'Claim',
  })
  return { revision, revisionId }
}

export interface CurrentAssertion {
  assertionId: string
  revisionId: string
  revision: number
  propositionId: string
  basis: EpistemicBasis
  status: AssertionStatus
  modality: Modality
  polarity: Polarity
  validityKind: 'atemporal' | 'interval' | 'unknown'
  validFrom: Validity['from'] | undefined
  validTo: Validity['to'] | undefined
  approximate: boolean
  assertedById: string | null
  reportedById: string | null
  changesetId: string | null
  createdAt: Date
}

export async function loadCurrentAssertions(
  db: Executor,
  assertionIds: readonly string[],
): Promise<Map<string, CurrentAssertion>> {
  if (assertionIds.length === 0) return new Map()
  const rows = await sql<{
    assertion_id: string
    revision_id: string
    revision: number
    proposition_id: string
    basis: EpistemicBasis
    status: AssertionStatus
    modality: Modality
    polarity: Polarity
    validity_kind: 'atemporal' | 'interval' | 'unknown'
    valid_from: unknown
    valid_to: unknown
    approximate: boolean
    asserted_by_id: string | null
    reported_by_id: string | null
    changeset_id: string | null
    created_at: Date
  }>`
    SELECT ar.assertion_id, ar.id AS revision_id, ar.revision, ar.proposition_id,
           ar.basis, ar.status, ar.modality, ar.polarity, ar.validity_kind,
           ar.valid_from, ar.valid_to, ar.approximate,
           ar.asserted_by_id, ar.reported_by_id, ar.changeset_id, ar.created_at
      FROM assertion_revisions ar
      JOIN assertions a ON a.id = ar.assertion_id AND a.current_revision = ar.revision
     WHERE ar.assertion_id IN (${sql.join(
       assertionIds.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
  `.execute(db)
  return new Map(
    rows.rows.map((row) => [
      row.assertion_id,
      {
        assertionId: row.assertion_id,
        revisionId: row.revision_id,
        revision: row.revision,
        propositionId: row.proposition_id,
        basis: row.basis,
        status: row.status,
        modality: row.modality,
        polarity: row.polarity,
        validityKind: row.validity_kind,
        validFrom:
          row.valid_from && typeof row.valid_from === 'object'
            ? (JSON.parse(JSON.stringify(row.valid_from)) as Validity['from'])
            : undefined,
        validTo:
          row.valid_to && typeof row.valid_to === 'object'
            ? (JSON.parse(JSON.stringify(row.valid_to)) as Validity['to'])
            : undefined,
        approximate: row.approximate,
        assertedById: row.asserted_by_id,
        reportedById: row.reported_by_id,
        changesetId: row.changeset_id,
        createdAt: row.created_at,
      },
    ]),
  )
}

export function validityFromCurrent(assertion: CurrentAssertion): Validity {
  if (assertion.validityKind === 'atemporal') return { kind: 'atemporal' }
  if (assertion.validityKind === 'unknown') return { kind: 'unknown' }
  return {
    kind: 'interval',
    ...(assertion.validFrom ? { from: assertion.validFrom } : {}),
    ...(assertion.validTo ? { to: assertion.validTo } : {}),
    ...(assertion.approximate ? { approximate: true } : {}),
  }
}

export async function entityTypeKeys(db: Executor, entityId: string): Promise<string[]> {
  const rows = await sql<{ key: string }>`
    SELECT DISTINCT d.key
      FROM assertions a
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN propositions p ON p.id = ar.proposition_id
      JOIN definitions d ON d.id = p.definition_id
     WHERE p.kind = 'classification'
       AND p.subject_id = ${entityId}
       AND ar.status = 'accepted'
       AND ar.polarity = 'positive'
  `.execute(db)
  return rows.rows.map((row) => row.key)
}

/**
 * The identity of a classification's content. Every writer (recording, merge) must use this, so
 * the same statement about the same subject is always recognised as one proposition.
 */
export function classificationPropositionHash(input: {
  subjectId: string
  definitionRevisionId: string
}): string {
  return hashObject({
    kind: 'classification',
    subject: input.subjectId,
    definitionRevisionId: input.definitionRevisionId,
  })
}

/** The identity of a property's content; see `classificationPropositionHash`. */
export function propertyPropositionHash(input: {
  subjectId: string
  definitionRevisionId: string
  value: Value
}): string {
  return hashObject({
    kind: 'property',
    subject: input.subjectId,
    definitionRevisionId: input.definitionRevisionId,
    value: valueContent(input.value),
  })
}
