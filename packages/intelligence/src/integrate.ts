import {
  addAlias,
  ChangeRecorder,
  createEntity,
  createRelation,
  findChangeset,
  finishChangeset,
  loadCatalog,
  recordClassificationClaim,
  recordPropertyClaim,
  reviseAssertion,
  type ServiceContext,
  startChangeset,
} from '@datum/application'
import type {
  EvidenceInput,
  ExtractedClaim,
  ExtractedEntity,
  ExtractedRelation,
  ExtractionRef,
  ExtractionResult,
  Validity,
} from '@datum/contracts'
import type { CatalogSnapshot } from '@datum/database'
import { locateQuote } from '@datum/kernel'
import { sql } from 'kysely'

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

/**
 * A repeated capture often states the same relation again. Return the existing relation when
 * every role is bound to the same object and neither side carries a temporal distinction.
 */
async function findDuplicateRelation(
  context: ServiceContext,
  typeKey: string,
  objectRoles: Record<string, string>,
  validity: Validity | undefined,
): Promise<string | null> {
  const roles = Object.entries(objectRoles)
  if (!roles.length) return null
  if (validity && validity.kind !== 'unknown') return null
  const wanted = roles.map(([roleKey, objectId]) => sql`(${roleKey}::text, ${objectId}::uuid)`)
  const row = await sql<{ id: string }>`
    SELECT r.id
      FROM relations r
      JOIN definitions d ON d.id = r.definition_id
      JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
      JOIN propositions p ON p.relation_revision_id = rr.id AND p.kind = 'relation'
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
     WHERE d.key = ${typeKey}
       AND ar.validity_kind = 'unknown'
       AND ar.status <> 'retracted'
       AND ar.polarity = 'positive'
       AND (SELECT count(*) FROM relation_participants rp WHERE rp.relation_revision_id = rr.id) = ${roles.length}
       AND NOT EXISTS (
         SELECT 1
           FROM (VALUES ${sql.join(wanted, sql`, `)}) AS wanted(role_key, object_id)
          WHERE NOT EXISTS (
            SELECT 1
              FROM relation_participants rp
             WHERE rp.relation_revision_id = rr.id
               AND rp.role_key = wanted.role_key
               AND rp.object_id = wanted.object_id
          )
       )
     ORDER BY r.created_at
     LIMIT 1
  `.execute(context.db)
  return row.rows[0]?.id ?? null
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
} | null> {
  const row = await sql<{
    assertion_id: string
    revision: number
    status: string
    basis: string
  }>`
    SELECT a.id AS assertion_id, a.current_revision AS revision, ar.status, ar.basis
      FROM relations r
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
      }
    : null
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
    const sourceText =
      (
        await sql<{ content_text: string | null }>`
          SELECT content_text FROM source_revisions WHERE id = ${options.sourceRevisionId}
        `.execute(tx)
      ).rows[0]?.content_text ?? ''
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
        if (entity.label) {
          const current = await sql<{ label: string | null }>`
            SELECT label FROM v_object_label WHERE id = ${entity.existingId}
          `.execute(tx)
          const label = current.rows[0]?.label
          if (label && label !== entity.label) {
            await addAlias(tx, recorder, {
              entityId: entity.existingId,
              label: entity.label,
              kind: 'alias',
              changesetId: started.changesetId,
            })
          }
        }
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
        const entityId = await createEntity(tx, txContext, catalog, recorder, {
          label: entity.label,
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
        const duplicate = await findDuplicateRelation(
          txContext,
          relation.type,
          objectRoles,
          relation.validity,
        )
        if (duplicate) {
          const existing = await relationExistence(txContext, duplicate)
          if (existing) {
            const nextStatus = statusFor(relation.basis, assertedBy, context.ownerEntityId)
            const stronger =
              strongerBasis(relation.basis, existing.basis) ||
              (existing.status !== 'accepted' && nextStatus === 'accepted')
            await reviseAssertion(tx, catalog, recorder, {
              assertionId: existing.assertionId,
              expectedRevision: existing.revision,
              ...(stronger
                ? {
                    basis: relation.basis,
                    status: nextStatus,
                    modality: relation.modality,
                    polarity: relation.polarity,
                    ...(relation.validity ? { validity: relation.validity } : {}),
                  }
                : {}),
              evidence: evidenceFor(relation, options.sourceRevisionId, sourceText),
              appendEvidence: true,
              changesetId: started.changesetId,
              note: stronger
                ? 'Merged a stronger statement into the existing relation'
                : 'Added evidence to the existing relation',
            })
            for (const property of relation.properties) {
              await recordPropertyClaim(tx, txContext, catalog, recorder, {
                changesetId: started.changesetId,
                subjectId: duplicate,
                propertyKey: property.property,
                value: resolveValue(property.value, temp, context.ownerEntityId),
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
      await recordPropertyClaim(tx, txContext, catalog, recorder, {
        changesetId: started.changesetId,
        subjectId,
        propertyKey: claim.property,
        value: resolveValue(claim.value, temp, context.ownerEntityId),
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
