import {
  addAlias,
  ChangeRecorder,
  changeOpenItem,
  createEntity,
  createRelation,
  currentPropertyClaims,
  currentRelationParticipants,
  type Executor,
  findChangeset,
  finishChangeset,
  loadCatalog,
  type OpenItem,
  openItems,
  recordClassificationClaim,
  recordPropertyClaim,
  reviseAssertion,
  type ServiceContext,
  startChangeset,
} from '@datum/application'
import type {
  DateValue,
  EvidenceInput,
  ExtractedClaim,
  ExtractedEntity,
  ExtractedRelation,
  ExtractedUpdate,
  ExtractionRef,
  ExtractionResult,
  Validity,
  Value,
} from '@datum/contracts'
import { partialDateRange, todayIsoDate } from '@datum/contracts'
import type { CatalogSnapshot } from '@datum/database'
import { foldLabel, labelGroundedIn, locateQuote, nameCorrespondence } from '@datum/kernel'
import { sql } from 'kysely'
import { openItemChange } from './extraction-review'
import { restatedConnection } from './restatement'

export interface IntegrationResult {
  changesetId: string
  committedSeq: string
  affectedObjects: Array<{ id: string; kind: string; label: string }>
  warnings: Array<{ code: string; message: string }>
  resolvedEntities: Record<string, string>
  idempotentReplay: boolean
}

function resolveRef(
  ref: ExtractionRef | undefined,
  temp: Map<string, string>,
  ownerId: string,
): string | null {
  if (!ref) return null
  if (ref.kind === 'me') return ownerId
  if (ref.kind === 'existing') return ref.id
  return temp.get(ref.id) ?? null
}

function resolveValue(
  value: import('@datum/contracts').ExtractionValue,
  temp: Map<string, string>,
  ownerId: string,
): import('@datum/contracts').Value {
  if (value.kind === 'tempReference') {
    const target = value.id === 'me' ? ownerId : temp.get(value.id)
    if (!target) {
      const error = new Error(`Unresolved temporary reference ${value.id}`)
      Object.assign(error, { code: 'UNRESOLVED_REFERENCE' })
      throw error
    }
    return { kind: 'reference', id: target }
  }
  return value
}

function evidenceFor(
  item: {
    evidence: Array<{
      quote: string
      relation: 'supports' | 'contradicts' | 'qualifies'
      start?: number | undefined
      end?: number | undefined
    }>
  },
  sourceRevisionId: string,
  sourceText: string,
): EvidenceInput[] {
  if (item.evidence.length === 0) {
    return [{ sourceRevisionId, relation: 'supports' }]
  }
  return item.evidence.map((evidence) => ({
    sourceRevisionId,
    ...(evidence.start !== undefined && evidence.end !== undefined
      ? { start: evidence.start, end: evidence.end }
      : {}),
    // A quote taken from the owner's own correction is not in the original text; it then
    // points at the whole source rather than failing the approval.
    ...(evidence.start === undefined && !locateQuote(sourceText, evidence.quote)
      ? {}
      : { excerpt: evidence.quote }),
    relation: evidence.relation,
  }))
}

function statusFor(
  basis: string,
  assertedBy: string | null,
  ownerId: string,
): 'accepted' | 'unverified' {
  const ownerAssertion = !assertedBy || assertedBy === ownerId
  return ownerAssertion && (basis === 'observed' || basis === 'stated') ? 'accepted' : 'unverified'
}

async function hasClassification(
  context: ServiceContext,
  entityId: string,
  typeKey: string,
): Promise<boolean> {
  const row = await sql<{ exists: boolean }>`
    SELECT EXISTS (
      SELECT 1
        FROM propositions p
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
        JOIN definitions d ON d.id = p.definition_id
       WHERE p.kind = 'classification' AND p.subject_id = ${entityId}
         AND d.key = ${typeKey}
         AND ar.status = 'accepted' AND ar.polarity = 'positive'
    ) AS exists
  `.execute(context.db)
  return row.rows[0]?.exists ?? false
}

async function existingEntity(context: ServiceContext, id: string): Promise<boolean> {
  const row = await context.db
    .selectFrom('entities')
    .select('id')
    .where('id', '=', id)
    .executeTakeFirst()
  return !!row
}

const BASIS_RANK: Record<string, number> = {
  observed: 6,
  stated: 5,
  imported: 4,
  reported: 3,
  inferred: 2,
  assumed: 1,
}

async function relationExistence(
  context: ServiceContext,
  relationId: string,
): Promise<{
  assertionId: string
  revision: number
  status: string
  basis: string
  from: DateValue | null
  to: DateValue | null
  typeKey: string
  /** Whose word it is; the owner's when no one else is named. */
  assertedBy: string
} | null> {
  const row = await sql<{
    assertion_id: string
    revision: number
    status: string
    basis: string
    valid_from: DateValue | null
    valid_to: DateValue | null
    type_key: string
    asserted_by: string
  }>`
    SELECT a.id AS assertion_id, a.current_revision AS revision, ar.status, ar.basis,
           ar.valid_from, ar.valid_to, d.key AS type_key,
           COALESCE(ar.asserted_by_id, ${context.ownerEntityId}) AS asserted_by
      FROM relations r
      JOIN definitions d ON d.id = r.definition_id
      JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
      JOIN propositions p ON p.relation_revision_id = rr.id AND p.kind = 'relation'
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
     WHERE r.id = ${relationId}
     LIMIT 1
  `.execute(context.db)
  const found = row.rows[0]
  return found
    ? {
        assertionId: found.assertion_id,
        revision: found.revision,
        status: found.status,
        basis: found.basis,
        from: found.valid_from,
        to: found.valid_to,
        typeKey: found.type_key,
        assertedBy: found.asserted_by,
      }
    : null
}

const CHANGE_NOTES: Partial<Record<ExtractedUpdate['change'], string>> = {
  ended: 'Ended, as a later note says',
  corrected: 'Corrected by a later note',
  started: 'Came true, as a later note says',
}

/**
 * The validity a connection has after a change read from a later note. An end the note gives no
 * date for ("Tomas left the ferry yard") is taken as the month the note was written, marked
 * approximate: the note says it has ended by then, not on which day. A plan that has come true
 * keeps the day it was planned for only when that day has been.
 */
function changedValidity(
  update: ExtractedUpdate,
  current: { from: DateValue | null; to: DateValue | null },
  written: string,
): Validity {
  const month = {
    kind: 'date' as const,
    value: written.slice(0, 7),
    precision: 'month' as const,
    approximate: true,
  }
  const planned =
    update.change === 'started' &&
    current.from !== null &&
    partialDateRange(current.from.value).start > written
  const from =
    update.change === 'ended' ? current.from : (update.from ?? (planned ? month : current.from))
  // An end already on record stands unless the note dates it; the note only confirms it.
  const to = update.to ?? current.to ?? (update.change === 'ended' ? month : null)
  return { kind: 'interval', ...(from ? { from } : {}), ...(to ? { to } : {}) }
}

/**
 * What a correction puts right: the one value this person holds of a property that has only one.
 * With several, or someone else's, it is not plain which is meant, and the new one stands beside.
 */
async function correctedClaim(
  context: ServiceContext,
  subjectId: string,
  propertyKey: string,
  assertedBy: string | null,
): Promise<{ assertionId: string; revision: number } | null> {
  const by = assertedBy ?? context.ownerEntityId
  const held = (
    await currentPropertyClaims(context.db, {
      subjectIds: [subjectId],
      propertyKeys: [propertyKey],
      statuses: ['accepted', 'unverified'],
      modalities: ['actual', 'intended'],
    })
  ).filter((item) => (item.assertedById ?? context.ownerEntityId) === by)
  return held.length === 1 ? (held[0] ?? null) : null
}

/**
 * A label without a trailing qualifier: "Daniel (neighbour)" is named Daniel. The qualifier is a
 * way to tell namesakes apart, which belongs to what is known about him, not to his name. "My mum"
 * is the owner speaking; on her own page she is Mum.
 */
function withoutQualifier(label: string): { name: string; qualified: boolean } {
  const name = label
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/^(?:my|our)\s+(\p{L})/iu, (_, first: string) => first.toLocaleUpperCase())
    .trim()
  return name && name !== label.trim()
    ? { name, qualified: true }
    : { name: label.trim(), qualified: false }
}

/**
 * Names a note gives for an identity it is linked to. Only a name the note itself uses is
 * learned, so the reader cannot rename anything on its own say-so, and a description of the
 * identity ("my neighbour") is never taken for a name. A real name replaces a descriptive label,
 * and a fuller name replaces the part of it the owner used before (Daniel becomes Daniel Weber).
 */
async function learnNames(
  tx: Executor,
  recorder: ChangeRecorder,
  options: { entityId: string; entity: ExtractedEntity; sourceText: string; changesetId: string },
): Promise<void> {
  if (options.entity.labelKind === 'description') return
  const known = await tx
    .selectFrom('identity_aliases')
    .select(['label', 'kind', 'is_preferred'])
    .where('entity_id', '=', options.entityId)
    .orderBy('is_preferred', 'desc')
    .orderBy('created_at')
    .execute()
  const preferred = known[0]
  const foldedSource = foldLabel(options.sourceText)
  for (const offered of [options.entity.label, ...(options.entity.aliases ?? [])]) {
    const { name } = withoutQualifier(offered)
    if (!labelGroundedIn(foldedSource, name)) continue
    if (known.some((alias) => nameCorrespondence(name, alias.label) !== null)) continue
    const promote =
      !preferred ||
      preferred.kind === 'description' ||
      nameCorrespondence(withoutQualifier(preferred.label).name, name) === 'part'
    await addAlias(tx, recorder, {
      entityId: options.entityId,
      label: name,
      kind: 'name',
      changesetId: options.changesetId,
      preferred: promote,
    })
    known.push({ label: name, kind: 'name', is_preferred: promote })
  }
}

/** The owner's local date on which a note was written. */
function writtenDate(context: ServiceContext, metadata: Record<string, unknown>): string {
  const recorded =
    typeof metadata.recordedAt === 'string' ? new Date(metadata.recordedAt) : new Date(Number.NaN)
  const instant = Number.isNaN(recorded.getTime()) ? new Date() : recorded
  const timezone = typeof metadata.timezone === 'string' ? metadata.timezone : context.timezone
  return todayIsoDate(timezone, instant)
}

function strongerBasis(next: string, current: string): boolean {
  return (BASIS_RANK[next] ?? 0) > (BASIS_RANK[current] ?? 0)
}

export async function integrateExtraction(
  context: ServiceContext,
  options: {
    proposalId: string
    sourceRevisionId: string
    extraction: ExtractionResult
    finalize?: boolean
  },
): Promise<IntegrationResult> {
  return context.db.transaction().execute(async (tx) => {
    const locked = await sql<{ status: string }>`
      SELECT status FROM proposals WHERE id = ${options.proposalId} FOR UPDATE
    `.execute(tx)
    const proposal = locked.rows[0]
    if (!proposal) {
      const error = new Error('Proposal not found')
      Object.assign(error, { code: 'NOT_FOUND' })
      throw error
    }
    const finalize = options.finalize ?? true
    const source = (
      await sql<{ content_text: string | null; metadata: Record<string, unknown> | null }>`
        SELECT content_text, metadata FROM source_revisions WHERE id = ${options.sourceRevisionId}
      `.execute(tx)
    ).rows[0]
    const sourceText = source?.content_text ?? ''
    const written = writtenDate(context, source?.metadata ?? {})
    const idempotencyKey = finalize
      ? `proposal:${options.proposalId}`
      : `proposal:${options.proposalId}:auto`
    if (proposal.status === 'approved' || !finalize) {
      const existing = await findChangeset(tx, context.actorId, idempotencyKey)
      if (existing) {
        const result = existing.result as {
          committedSeq?: string
          affectedObjects?: IntegrationResult['affectedObjects']
          warnings?: IntegrationResult['warnings']
          resolvedEntities?: Record<string, string>
        } | null
        return {
          changesetId: existing.id,
          committedSeq: result?.committedSeq ?? '0',
          affectedObjects: result?.affectedObjects ?? [],
          warnings: result?.warnings ?? [],
          resolvedEntities: result?.resolvedEntities ?? {},
          idempotentReplay: true,
        }
      }
      if (proposal.status === 'approved') {
        const error = new Error('The proposal is approved but its changeset is missing')
        Object.assign(error, { code: 'INVALID_STATE' })
        throw error
      }
    }
    if (proposal.status !== 'pending') {
      const error = new Error(`Proposal is already ${proposal.status}`)
      Object.assign(error, { code: 'CONFLICT' })
      throw error
    }
    const started = await startChangeset(tx, {
      actorId: context.actorId,
      kind: finalize ? 'interpretation' : 'interpretation_auto',
      idempotencyKey,
      request: options,
      metadata: {
        proposalId: options.proposalId,
        sourceRevisionId: options.sourceRevisionId,
        finalize,
      },
    })
    const txContext: ServiceContext = { ...context, db: tx }
    const catalog = await loadCatalog(tx)
    const recorder = new ChangeRecorder()
    const temp = new Map<string, string>()
    const wholeSourceEvidence: EvidenceInput[] = [
      { sourceRevisionId: options.sourceRevisionId, relation: 'supports' },
    ]

    for (const entity of options.extraction.entities) {
      if (entity.existingId) {
        if (!(await existingEntity(txContext, entity.existingId))) {
          recorder.warn(
            'UNKNOWN_EXISTING_ENTITY',
            `The model referenced an existing entity that does not exist: ${entity.existingId}`,
          )
          continue
        }
        temp.set(entity.tempId, entity.existingId)
        await learnNames(tx, recorder, {
          entityId: entity.existingId,
          entity,
          sourceText,
          changesetId: started.changesetId,
        })
        for (const typeKey of entity.types) {
          if (!(await hasClassification(txContext, entity.existingId, typeKey))) {
            await recordClassificationClaim(tx, txContext, catalog, recorder, {
              changesetId: started.changesetId,
              subjectId: entity.existingId,
              typeKey,
              qualifiers: {
                basis: 'reported',
                status: 'accepted',
                modality: 'actual',
                polarity: 'positive',
                evidence: wholeSourceEvidence,
              },
              defaultSourceRevisionId: options.sourceRevisionId,
            })
          }
        }
        if (entity.description) {
          const existing = await sql<{ exists: boolean }>`
            SELECT EXISTS (
              SELECT 1 FROM propositions p
              JOIN assertions a ON a.current_proposition_id = p.id
              JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
              JOIN definitions d ON d.id = p.definition_id
              JOIN values v ON v.id = p.value_id
             WHERE p.kind='property' AND p.subject_id=${entity.existingId}
               AND d.key='core.description' AND v.text_value=${entity.description}
               AND ar.status='accepted'
            ) AS exists
          `.execute(tx)
          if (!existing.rows[0]?.exists) {
            await recordPropertyClaim(tx, txContext, catalog, recorder, {
              changesetId: started.changesetId,
              subjectId: entity.existingId,
              propertyKey: 'core.description',
              value: { kind: 'text', value: entity.description },
              qualifiers: {
                basis: 'reported',
                status: 'accepted',
                modality: 'actual',
                evidence: wholeSourceEvidence,
              },
            })
          }
        }
      } else {
        const { name, qualified } = withoutQualifier(entity.label)
        const entityId = await createEntity(tx, txContext, catalog, recorder, {
          label: name,
          ...(entity.labelKind ? { labelKind: entity.labelKind } : {}),
          typeKeys: entity.types,
          aliases: entity.aliases ?? [],
          ...(entity.description ? { description: entity.description } : {}),
          evidence: wholeSourceEvidence,
          qualifiers: {
            basis: 'reported',
            status: 'accepted',
            modality: 'actual',
            evidence: wholeSourceEvidence,
          },
          changesetId: started.changesetId,
          defaultSourceRevisionId: options.sourceRevisionId,
        })
        if (qualified) {
          // The qualifier tells two namesakes apart; it stays findable without being the name.
          await addAlias(tx, recorder, {
            entityId,
            label: entity.label,
            kind: 'description',
            changesetId: started.changesetId,
          })
        }
        temp.set(entity.tempId, entityId)
      }
    }

    for (const relation of options.extraction.relations) {
      const roles: Record<
        string,
        { entityId: string } | { value: import('@datum/contracts').Value }
      > = {}
      let unresolvedRole = false
      for (const [roleKey, target] of Object.entries(relation.roles)) {
        if ('value' in target) {
          roles[roleKey] = { value: resolveValue(target.value, temp, context.ownerEntityId) }
          continue
        }
        const entityId = resolveRef(target, temp, context.ownerEntityId)
        if (!entityId) {
          unresolvedRole = true
          break
        }
        roles[roleKey] = { entityId }
      }
      if (unresolvedRole) {
        recorder.warn(
          'UNRESOLVED_ROLE',
          `Skipped a ${relation.type} relation with an unresolved role`,
        )
        continue
      }
      const assertedBy = resolveRef(relation.assertedBy, temp, context.ownerEntityId)
      const contextId = resolveRef(relation.context, temp, context.ownerEntityId)
      const objectRoles: Record<string, string> = {}
      let allObjectRoles = true
      for (const [roleKey, target] of Object.entries(roles)) {
        if ('value' in target) {
          allObjectRoles = false
          break
        }
        objectRoles[roleKey] = target.entityId
      }
      if (allObjectRoles) {
        const properties = relation.properties.map((property) => ({
          propertyKey: property.property,
          value: resolveValue(property.value, temp, context.ownerEntityId),
        }))
        const held = await restatedConnection(txContext, catalog, {
          typeKey: relation.type,
          roles: objectRoles,
          properties,
          modality: relation.modality,
          validity: relation.validity,
          assertedBy: assertedBy ?? context.ownerEntityId,
        })
        if (held && relation.polarity === 'positive') {
          const nextStatus = statusFor(relation.basis, assertedBy, context.ownerEntityId)
          const stronger =
            strongerBasis(relation.basis, held.basis) ||
            (held.status !== 'accepted' && nextStatus === 'accepted')
          // What is held as fact is dated only by another plain statement, never by a guess.
          const plain = nextStatus === 'accepted' || held.status !== 'accepted'
          await reviseAssertion(tx, catalog, recorder, {
            assertionId: held.assertionId,
            expectedRevision: held.revision,
            ...(stronger ? { basis: relation.basis, status: nextStatus } : {}),
            ...(plain ? { modality: relation.modality } : {}),
            ...(plain && held.validity ? { validity: held.validity } : {}),
            evidence: evidenceFor(relation, options.sourceRevisionId, sourceText),
            appendEvidence: true,
            changesetId: started.changesetId,
            note: held.validity
              ? 'Dated by a later note'
              : stronger
                ? 'Merged a stronger statement into the existing relation'
                : 'Added evidence to the existing relation',
          })
          const described = await currentPropertyClaims(tx, {
            subjectIds: [held.relationId],
            propertyKeys: ['core.description'],
            statuses: ['accepted', 'unverified'],
            modalities: ['actual', 'intended'],
          })
          for (const property of properties) {
            // Said again, a connection is not described again: "mother" and "my mum" are one gloss.
            if (property.propertyKey === 'core.description' && described.length) continue
            await recordPropertyClaim(tx, txContext, catalog, recorder, {
              changesetId: started.changesetId,
              subjectId: held.relationId,
              propertyKey: property.propertyKey,
              value: property.value,
              dedupe: true,
              qualifiers: {
                basis: relation.basis,
                status: nextStatus,
                modality: relation.modality,
                polarity: relation.polarity,
                ...(assertedBy ? { assertedById: assertedBy } : {}),
                ...(contextId ? { contextIds: [contextId] } : {}),
                evidence: evidenceFor(relation, options.sourceRevisionId, sourceText),
              },
              defaultSourceRevisionId: options.sourceRevisionId,
            })
          }
          recorder.warn(
            'DUPLICATE_RELATION',
            `Merged a repeated ${relation.type} relation into the existing one; no duplicate was added.`,
          )
          continue
        }
      }
      await createRelation(tx, txContext, catalog, recorder, {
        typeKey: relation.type,
        roles,
        properties: relation.properties.map((property) => ({
          propertyKey: property.property,
          value: resolveValue(property.value, temp, context.ownerEntityId),
        })),
        qualifiers: {
          basis: relation.basis,
          status: statusFor(relation.basis, assertedBy, context.ownerEntityId),
          modality: relation.modality,
          polarity: relation.polarity,
          ...(relation.validity ? { validity: relation.validity } : {}),
          ...(assertedBy ? { assertedById: assertedBy } : {}),
          ...(contextId ? { contextIds: [contextId] } : {}),
          evidence: evidenceFor(relation, options.sourceRevisionId, sourceText),
        },
        changesetId: started.changesetId,
        defaultSourceRevisionId: options.sourceRevisionId,
      })
    }

    for (const claim of options.extraction.claims) {
      const subjectId = resolveRef(claim.subject, temp, context.ownerEntityId)
      if (!subjectId) {
        recorder.warn('UNRESOLVED_SUBJECT', `Skipped ${claim.property} with an unresolved subject`)
        continue
      }
      const assertedBy = resolveRef(claim.assertedBy, temp, context.ownerEntityId)
      const contextId = resolveRef(claim.context, temp, context.ownerEntityId)
      const value = resolveValue(claim.value, temp, context.ownerEntityId)
      const wrong = claim.corrects
        ? await correctedClaim(txContext, subjectId, claim.property, assertedBy)
        : null
      if (wrong) {
        await reviseAssertion(tx, catalog, recorder, {
          assertionId: wrong.assertionId,
          expectedRevision: wrong.revision,
          replacementValue: value,
          evidence: evidenceFor(claim, options.sourceRevisionId, sourceText),
          note: CHANGE_NOTES.corrected ?? '',
          changesetId: started.changesetId,
        })
        continue
      }
      await recordPropertyClaim(tx, txContext, catalog, recorder, {
        changesetId: started.changesetId,
        subjectId,
        propertyKey: claim.property,
        value,
        dedupe: true,
        qualifiers: {
          basis: claim.basis,
          status: statusFor(claim.basis, assertedBy, context.ownerEntityId),
          modality: claim.modality,
          polarity: claim.polarity,
          ...(claim.validity ? { validity: claim.validity } : {}),
          ...(assertedBy ? { assertedById: assertedBy } : {}),
          ...(contextId ? { contextIds: [contextId] } : {}),
          evidence: evidenceFor(claim, options.sourceRevisionId, sourceText),
        },
        defaultSourceRevisionId: options.sourceRevisionId,
      })
    }

    const items = options.extraction.updates.length
      ? await openItems(txContext)
      : new Map<string, OpenItem>()
    for (const update of options.extraction.updates) {
      const item = items.get(update.relation)
      const change = openItemChange(update, item)
      if (change) {
        if (!item) {
          recorder.warn('ALREADY_SETTLED', `Skipped a change to something that is no longer open`)
          continue
        }
        const assertedBy = resolveRef(update.assertedBy, temp, context.ownerEntityId)
        await changeOpenItem(txContext, catalog, recorder, {
          item,
          change,
          on: update.to?.precision === 'day' && change !== 'moved' ? update.to.value : written,
          ...(change === 'moved' && update.to
            ? { due: update.to.value, duePrecision: update.to.precision }
            : {}),
          ...(update.amount ? { amount: update.amount } : {}),
          basis: update.basis,
          status: statusFor(update.basis, assertedBy, context.ownerEntityId),
          ...(assertedBy ? { assertedById: assertedBy } : {}),
          evidence: evidenceFor(update, options.sourceRevisionId, sourceText),
          changesetId: started.changesetId,
        })
        continue
      }
      const current = await relationExistence(txContext, update.relation)
      if (!current || current.status === 'retracted') {
        recorder.warn(
          'UNKNOWN_CONNECTION',
          `Skipped a change to connection ${update.relation}, which no longer exists`,
        )
        continue
      }
      const updater =
        resolveRef(update.assertedBy, temp, context.ownerEntityId) ?? context.ownerEntityId
      if (updater !== current.assertedBy) {
        // Someone else's word on a connection is theirs, not a revision of whoever said it first:
        // Ines saying she stays does not change what Sam said; it stands beside it.
        const { participants } = await currentRelationParticipants(tx, update.relation)
        const roles: Record<string, { entityId: string } | { value: Value }> = {}
        for (const participant of participants) {
          if (participant.objectId) roles[participant.roleKey] = { entityId: participant.objectId }
          else if (participant.value) roles[participant.roleKey] = { value: participant.value }
        }
        await createRelation(tx, txContext, catalog, recorder, {
          typeKey: current.typeKey,
          roles,
          properties: [],
          qualifiers: {
            basis: update.basis,
            status: statusFor(update.basis, updater, context.ownerEntityId),
            // An update dates a connection that held; whether the first person was sure of it is
            // theirs too.
            modality: 'actual',
            polarity: 'positive',
            // Only the dates this person gives: the first claim's other dates are not theirs.
            validity: changedValidity(update, { from: null, to: null }, written),
            ...(updater !== context.ownerEntityId ? { assertedById: updater } : {}),
            evidence: evidenceFor(update, options.sourceRevisionId, sourceText),
          },
          changesetId: started.changesetId,
          defaultSourceRevisionId: options.sourceRevisionId,
        })
        continue
      }
      await reviseAssertion(tx, catalog, recorder, {
        assertionId: current.assertionId,
        expectedRevision: current.revision,
        validity: changedValidity(update, current, written),
        ...(update.change === 'started'
          ? {
              modality: 'actual' as const,
              basis: update.basis,
              status: statusFor(update.basis, updater, context.ownerEntityId),
            }
          : {}),
        evidence: evidenceFor(update, options.sourceRevisionId, sourceText),
        appendEvidence: true,
        note: CHANGE_NOTES[update.change] ?? 'Changed by a later note',
        changesetId: started.changesetId,
      })
    }

    const resolvedEntities = Object.fromEntries(temp)
    const committed = await finishChangeset(tx, started, recorder, {
      proposalId: options.proposalId,
      sourceRevisionId: options.sourceRevisionId,
      resolvedEntities,
    })
    if (finalize) {
      await tx
        .updateTable('proposals')
        .set({
          status: 'approved',
          reviewed_at: sql`now()`,
          reviewed_by: context.ownerEntityId,
          changeset_id: committed.changesetId,
        })
        .where('id', '=', options.proposalId)
        .execute()
    }
    return {
      changesetId: committed.changesetId,
      committedSeq: committed.committedSeq,
      affectedObjects: committed.affectedObjects,
      warnings: committed.warnings,
      resolvedEntities,
      idempotentReplay: false,
    }
  })
}

export type { CatalogSnapshot, ExtractedClaim, ExtractedEntity, ExtractedRelation, Validity }
