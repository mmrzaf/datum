import {
  type CommandOutcome,
  type RunCommandsRequest,
  runCommandsRequestSchema,
  type Value,
} from '@datum/contracts'
import { loadCatalog } from '@datum/database'
import {
  assertIdempotencyPayload,
  ChangeRecorder,
  findChangeset,
  finishChangeset,
  startChangeset,
} from './changeset'
import { recordClassificationClaim, recordPropertyClaim } from './claims'
import { completeCommitment, createTask } from './commitments'
import type { ServiceContext } from './context'
import { createDefinition, reviseDefinition } from './definitions'
import { cleanupDeletedArtifacts, deleteObject } from './deletion'
import { createEntity, removeAlias } from './entities'
import { markDistinct, mergeEntities, splitEntity, unmergeEntities } from './entity-merge'
import { recordPayment } from './finance'
import { hashObject } from './ids'
import { createRelation, reviseRelation } from './relations'
import { adoptAssertion, retractAssertion, reviseAssertion } from './revisions'

export async function runCommands(
  context: ServiceContext,
  rawRequest: RunCommandsRequest,
): Promise<CommandOutcome> {
  const request = runCommandsRequestSchema.parse(rawRequest)
  const requestHash = hashObject(request)
  const existing = await findChangeset(context.db, context.actorId, request.idempotencyKey)
  if (existing) {
    assertIdempotencyPayload(existing, requestHash)
    const result = existing.result as {
      committedSeq?: string
      affectedObjects?: CommandOutcome['affectedObjects']
      warnings?: CommandOutcome['warnings']
    } | null
    return {
      status: 'committed',
      changesetId: existing.id,
      committedSeq: result?.committedSeq ?? '0',
      affectedObjects: result?.affectedObjects ?? [],
      warnings: result?.warnings ?? [],
      idempotentReplay: true,
    }
  }

  const artifactStorageKeys: string[] = []
  try {
    const outcome: CommandOutcome = await context.db.transaction().execute(async (tx) => {
      const started = await startChangeset(tx, {
        actorId: context.actorId,
        kind: 'command',
        idempotencyKey: request.idempotencyKey,
        request,
        ...(request.note ? { note: request.note } : {}),
      })
      const changesetId = started.changesetId
      const txContext = { ...context, db: tx }
      let catalog = await loadCatalog(tx)
      const recorder = new ChangeRecorder()

      for (const command of request.commands) {
        switch (command.kind) {
          case 'createEntity': {
            await createEntity(tx, context, catalog, recorder, {
              label: command.label,
              typeKeys: command.typeKeys,
              ...(command.aliases ? { aliases: command.aliases } : {}),
              ...(command.description ? { description: command.description } : {}),
              ...(command.evidence ? { evidence: command.evidence } : {}),
              changesetId,
            })
            break
          }
          case 'classifyEntity': {
            await recordClassificationClaim(tx, txContext, catalog, recorder, {
              changesetId,
              subjectId: command.subjectId,
              typeKey: command.typeKey,
              qualifiers: {
                basis: command.basis,
                status: command.status,
                modality: command.modality,
                polarity: command.polarity,
                ...(command.validity ? { validity: command.validity } : {}),
                ...(command.assertedById !== undefined
                  ? { assertedById: command.assertedById }
                  : {}),
                ...(command.reportedById !== undefined
                  ? { reportedById: command.reportedById }
                  : {}),
                ...(command.contextIds ? { contextIds: command.contextIds } : {}),
                ...(command.evidence ? { evidence: command.evidence } : {}),
              },
            })
            break
          }
          case 'recordProperty': {
            const qualifiers = {
              basis: command.basis,
              status: command.status,
              modality: command.modality,
              polarity: command.polarity,
              ...(command.validity ? { validity: command.validity } : {}),
              ...(command.assertedById !== undefined ? { assertedById: command.assertedById } : {}),
              ...(command.reportedById !== undefined ? { reportedById: command.reportedById } : {}),
              ...(command.contextIds ? { contextIds: command.contextIds } : {}),
              ...(command.evidence ? { evidence: command.evidence } : {}),
            }
            await recordPropertyClaim(tx, context, catalog, recorder, {
              changesetId,
              subjectId: command.subjectId,
              propertyKey: command.propertyKey,
              value: command.value,
              qualifiers,
            })
            break
          }
          case 'recordRelation': {
            const qualifiers = {
              basis: command.basis,
              status: command.status,
              modality: command.modality,
              polarity: command.polarity,
              ...(command.validity ? { validity: command.validity } : {}),
              ...(command.assertedById !== undefined ? { assertedById: command.assertedById } : {}),
              ...(command.reportedById !== undefined ? { reportedById: command.reportedById } : {}),
              ...(command.contextIds ? { contextIds: command.contextIds } : {}),
              ...(command.evidence ? { evidence: command.evidence } : {}),
            }
            await createRelation(tx, context, catalog, recorder, {
              typeKey: command.typeKey,
              roles: command.roles,
              ...(command.properties ? { properties: command.properties } : {}),
              qualifiers,
              changesetId,
            })
            break
          }
          case 'reviseRelation': {
            await reviseRelation(tx, context, catalog, recorder, {
              relationId: command.relationId,
              expectedRevision: command.expectedRevision,
              roles: command.roles,
              ...(command.note ? { note: command.note } : {}),
              changesetId,
            })
            break
          }
          case 'reviseAssertion': {
            await reviseAssertion(tx, catalog, recorder, {
              assertionId: command.assertionId,
              expectedRevision: command.expectedRevision,
              ...(command.note ? { note: command.note } : {}),
              ...(command.replacementValue ? { replacementValue: command.replacementValue } : {}),
              ...(command.status ? { status: command.status } : {}),
              ...(command.basis ? { basis: command.basis } : {}),
              ...(command.modality ? { modality: command.modality } : {}),
              ...(command.polarity ? { polarity: command.polarity } : {}),
              ...(command.validity ? { validity: command.validity } : {}),
              ...(command.evidence ? { evidence: command.evidence } : {}),
              changesetId,
            })
            break
          }
          case 'adoptAssertion': {
            await adoptAssertion(tx, context.ownerEntityId, recorder, {
              assertionId: command.assertionId,
              expectedRevision: command.expectedRevision,
              changesetId,
            })
            break
          }
          case 'retractAssertion': {
            await retractAssertion(tx, recorder, {
              assertionId: command.assertionId,
              expectedRevision: command.expectedRevision,
              ...(command.reason ? { reason: command.reason } : {}),
              changesetId,
            })
            break
          }
          case 'mergeEntities': {
            if (command.fromId === context.ownerEntityId) {
              const error = new Error('The owner identity cannot be merged away')
              Object.assign(error, { code: 'FORBIDDEN' })
              throw error
            }
            await mergeEntities(tx, txContext, catalog, recorder, {
              changesetId,
              fromId: command.fromId,
              intoId: command.intoId,
              ...(command.reason ? { reason: command.reason } : {}),
            })
            break
          }
          case 'removeAlias': {
            await removeAlias(tx, recorder, {
              entityId: command.entityId,
              label: command.label,
              ...(command.reason ? { reason: command.reason } : {}),
            })
            break
          }
          case 'unmergeEntities': {
            await unmergeEntities(tx, txContext, catalog, recorder, {
              changesetId,
              mappingId: command.mappingId,
              ...(command.reason ? { reason: command.reason } : {}),
            })
            break
          }
          case 'markDistinct': {
            await markDistinct(tx, recorder, {
              changesetId,
              firstId: command.firstId,
              secondId: command.secondId,
              ...(command.reason ? { reason: command.reason } : {}),
            })
            break
          }
          case 'splitEntity': {
            await splitEntity(tx, txContext, catalog, recorder, {
              changesetId,
              sourceId: command.sourceId,
              label: command.label,
              typeKeys: command.typeKeys,
              assertionIds: command.assertionIds,
              participantIds: command.participantIds,
              ...(command.reason ? { reason: command.reason } : {}),
            })
            break
          }
          case 'createDefinition': {
            await createDefinition(tx, context, catalog, recorder, {
              changesetId,
              definitionKind: command.definitionKind,
              key: command.key,
              label: command.label,
              description: command.description,
              ...(command.aliases ? { aliases: command.aliases } : {}),
              body: command.body,
              status: command.status,
              ...(command.note ? { note: command.note } : {}),
            })
            catalog = await loadCatalog(tx)
            break
          }
          case 'reviseDefinition': {
            const current = await getCurrentDefinition(tx, command.definitionId)
            await reviseDefinition(tx, context, catalog, recorder, {
              changesetId,
              definitionId: command.definitionId,
              expectedRevision: command.expectedRevision,
              label: command.label ?? current.label,
              description: command.description ?? current.description,
              ...(command.aliases ? { aliases: command.aliases } : { aliases: current.aliases }),
              body: command.body ?? current.body,
              status: command.status ?? current.status,
              note: command.note,
            })
            catalog = await loadCatalog(tx)
            break
          }
          case 'setDefinitionStatus': {
            const current = await getCurrentDefinition(tx, command.definitionId)
            await reviseDefinition(tx, context, catalog, recorder, {
              changesetId,
              definitionId: command.definitionId,
              expectedRevision: command.expectedRevision,
              label: current.label,
              description: current.description,
              aliases: current.aliases,
              body: current.body,
              status: command.status,
              note: command.note ?? `Status changed to ${command.status}`,
            })
            break
          }
          case 'deleteObject': {
            const deletion = await deleteObject(txContext, catalog, recorder, {
              changesetId,
              objectId: command.objectId,
              mode: command.mode,
              confirmDependents: command.confirmDependents,
              ...(command.reason ? { reason: command.reason } : {}),
            })
            artifactStorageKeys.push(...deletion.artifactStorageKeys)
            break
          }
          case 'completeCommitment': {
            await completeCommitment(txContext, catalog, recorder, {
              changesetId,
              commitmentId: command.commitmentId,
              completedAt: command.completedAt,
              ...(command.evidence ? { evidence: command.evidence } : {}),
              ...(command.note ? { note: command.note } : {}),
            })
            break
          }
          case 'recordPayment': {
            const amount = command.amount as Value
            if (amount.kind !== 'money') throw new Error('Payment amount must be money')
            await recordPayment(txContext, catalog, recorder, {
              changesetId,
              obligationId: command.obligationId,
              amount,
              paidAt: command.paidAt,
              ...(command.evidence ? { evidence: command.evidence } : {}),
              ...(command.note ? { note: command.note } : {}),
            })
            break
          }
          case 'createTask': {
            await createTask(txContext, catalog, recorder, {
              changesetId,
              label: command.label,
              ...(command.description ? { description: command.description } : {}),
              ...(command.due ? { due: command.due } : {}),
              ...(command.projectIds ? { projectIds: command.projectIds } : {}),
              ...(command.evidence ? { evidence: command.evidence } : {}),
            })
            break
          }
        }
      }

      const committed = await finishChangeset(tx, started, recorder)
      return {
        status: 'committed',
        changesetId: committed.changesetId,
        committedSeq: committed.committedSeq,
        affectedObjects: committed.affectedObjects,
        warnings: committed.warnings,
        idempotentReplay: false,
      }
    })
    await cleanupDeletedArtifacts(context, artifactStorageKeys)
    return outcome
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === '23505') {
      const raced = await findChangeset(context.db, context.actorId, request.idempotencyKey)
      if (raced) {
        assertIdempotencyPayload(raced, requestHash)
        const result = raced.result as {
          committedSeq?: string
          affectedObjects?: CommandOutcome['affectedObjects']
          warnings?: CommandOutcome['warnings']
        } | null
        return {
          status: 'committed',
          changesetId: raced.id,
          committedSeq: result?.committedSeq ?? '0',
          affectedObjects: result?.affectedObjects ?? [],
          warnings: result?.warnings ?? [],
          idempotentReplay: true,
        }
      }
    }
    throw error
  }
}

async function getCurrentDefinition(
  db: Parameters<typeof loadCatalog>[0],
  definitionId: string,
): Promise<{
  label: string
  description: string
  aliases: string[]
  body: unknown
  status: 'provisional' | 'active' | 'deprecated' | 'retired'
}> {
  const rows = await db
    .selectFrom('definitions')
    .innerJoin('definition_revisions', (join) =>
      join
        .onRef('definition_revisions.definition_id', '=', 'definitions.id')
        .onRef('definition_revisions.revision', '=', 'definitions.current_revision'),
    )
    .select([
      'definition_revisions.label',
      'definition_revisions.description',
      'definition_revisions.aliases',
      'definition_revisions.body',
      'definition_revisions.status',
    ])
    .where('definitions.id', '=', definitionId)
    .executeTakeFirst()
  if (!rows) {
    const error = new Error('Definition not found')
    Object.assign(error, { code: 'DEFINITION_NOT_FOUND' })
    throw error
  }
  return {
    label: rows.label,
    description: rows.description,
    aliases: rows.aliases,
    body: typeof rows.body === 'string' ? JSON.parse(rows.body) : rows.body,
    status: rows.status,
  }
}
