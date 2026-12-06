import { deletionPreview, mergePreview, runCommands } from '@datum/application'
import {
  DatumError,
  deletionObjectRequestSchema,
  type KnowledgeCommand,
  mergePreviewSchema,
  runCommandsRequestSchema,
} from '@datum/contracts'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import { idempotencyKey, parseBody, requireAuth, requireWrite } from '../http'
import type { ServerServices } from '../service-context'
import { afterWrite, loadServiceContext } from '../service-context'

export function registerCommandRoutes(app: FastifyInstance, services: ServerServices): void {
  app.post('/api/commands', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const body = parseBody(runCommandsRequestSchema, request)
    const outcome = await runCommands(context, body)
    await afterWrite(
      services,
      outcome.affectedObjects.map((object) => object.id),
    )
    return outcome
  })

  app.post('/api/merge/preview', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const body = parseBody(mergePreviewSchema, request)
    return mergePreview(context, body.fromId, body.intoId)
  })

  app.get('/api/deletion/:id/preview', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    return deletionPreview(context, params.id)
  })

  app.post('/api/deletion/:id', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const body = parseBody(deletionObjectRequestSchema, request)
    const command: KnowledgeCommand = {
      kind: 'deleteObject',
      objectId: params.id,
      mode: body.mode,
      confirmDependents: body.confirmDependents,
      ...(body.reason ? { reason: body.reason } : {}),
    }
    const requestBody = runCommandsRequestSchema.parse({
      commands: [command],
      idempotencyKey: idempotencyKey(request),
    })
    const outcome = await runCommands(context, requestBody)
    await afterWrite(services, [params.id])
    return outcome
  })

  app.post('/api/merge', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const body = parseBody(mergePreviewSchema, request)
    if (body.fromId === body.intoId) {
      throw new DatumError('VALIDATION', 'Choose two different identities', { status: 422 })
    }
    const command: KnowledgeCommand = {
      kind: 'mergeEntities',
      fromId: body.fromId,
      intoId: body.intoId,
    }
    const requestBody = runCommandsRequestSchema.parse({
      commands: [command],
      idempotencyKey: idempotencyKey(request),
    })
    const outcome = await runCommands(context, requestBody)
    await afterWrite(services, [body.fromId, body.intoId])
    return outcome
  })

  app.get('/api/identity/merges', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const rows = await sql<{
      id: string
      from_id: string
      from_label: string
      to_id: string
      to_label: string
      created_at: Date
      reason: string | null
    }>`
      SELECT m.id, m.from_entity_id AS from_id, f.label AS from_label,
             m.to_entity_id AS to_id, t.label AS to_label, m.created_at,
             NULLIF(m.payload->>'reason', '') AS reason
        FROM identity_mappings m
        JOIN v_object_label f ON f.id = m.from_entity_id
        JOIN v_object_label t ON t.id = m.to_entity_id
       WHERE m.reverted_at IS NULL
       ORDER BY m.created_at DESC
    `.execute(context.db)
    return rows.rows.map((row) => ({
      id: row.id,
      from: { id: row.from_id, label: row.from_label },
      to: { id: row.to_id, label: row.to_label },
      createdAt: row.created_at.toISOString(),
      reason: row.reason,
    }))
  })

  app.post('/api/entities/:id/split', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const body = parseBody(
      z.object({
        label: z.string().trim().min(1).max(300),
        typeKeys: z.array(z.string()).max(20).default([]),
        assertionIds: z.array(z.uuid()).max(500).default([]),
        participantIds: z.array(z.uuid()).max(500).default([]),
        reason: z.string().max(2_000).optional(),
      }),
      request,
    )
    const command: KnowledgeCommand = {
      kind: 'splitEntity',
      sourceId: params.id,
      label: body.label,
      typeKeys: body.typeKeys,
      assertionIds: body.assertionIds,
      participantIds: body.participantIds,
      ...(body.reason ? { reason: body.reason } : {}),
    }
    const outcome = await runCommands(context, {
      commands: [command],
      idempotencyKey: idempotencyKey(request),
    })
    await afterWrite(
      services,
      outcome.affectedObjects.map((object) => object.id),
    )
    return outcome
  })

  app.post('/api/unmerge/:mappingId', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { mappingId: string }
    const command: KnowledgeCommand = {
      kind: 'unmergeEntities',
      mappingId: params.mappingId,
    }
    const requestBody = runCommandsRequestSchema.parse({
      commands: [command],
      idempotencyKey: idempotencyKey(request),
    })
    const outcome = await runCommands(context, requestBody)
    await afterWrite(
      services,
      outcome.affectedObjects.map((object) => object.id),
    )
    return outcome
  })
}
