import {
  getObjectDetail,
  listDefinitions,
  runCommands,
  type ServiceContext,
} from '@datum/application'
import {
  DatumError,
  type KnowledgeCommand,
  ontologyCreateSchema,
  ontologyReviseSchema,
  runCommandsRequestSchema,
} from '@datum/contracts'
import { loadCatalog } from '@datum/database'
import { revalidatePendingProposals } from '@datum/intelligence'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { idempotencyKey, parseBody, requireAuth, requireWrite } from '../http'
import type { ServerServices } from '../service-context'
import { afterWrite, loadServiceContext } from '../service-context'

function commandContext(context: ServiceContext) {
  return context
}

export function registerOntologyRoutes(app: FastifyInstance, services: ServerServices): void {
  app.get('/api/ontology', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    return listDefinitions(context.db)
  })

  app.get('/api/ontology/:id', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const detail = await getObjectDetail(context, params.id)
    if (!detail?.definition) throw new DatumError('NOT_FOUND', 'Definition not found')
    return detail
  })

  app.post('/api/ontology', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const body = parseBody(ontologyCreateSchema, request)
    const command: KnowledgeCommand = {
      kind: 'createDefinition',
      definitionKind: body.definitionKind,
      key: body.key,
      label: body.label,
      description: body.description,
      aliases: body.aliases,
      body: body.body,
      status: body.status,
    }
    const requestBody = runCommandsRequestSchema.parse({
      commands: [command],
      idempotencyKey: idempotencyKey(request),
    })
    const outcome = await runCommands(commandContext(context), requestBody)
    await afterWrite(
      services,
      outcome.affectedObjects.map((object) => object.id),
    )
    await revalidatePendingProposals(context)
    return outcome
  })

  app.put('/api/ontology/:id', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const body = parseBody(ontologyReviseSchema, request)
    const command: KnowledgeCommand = {
      kind: 'reviseDefinition',
      definitionId: params.id,
      expectedRevision: body.expectedRevision,
      label: body.label,
      description: body.description,
      aliases: body.aliases,
      body: body.body,
      status: body.status,
      note: body.note,
    }
    const requestBody = runCommandsRequestSchema.parse({
      commands: [command],
      idempotencyKey: idempotencyKey(request),
    })
    const outcome = await runCommands(commandContext(context), requestBody)
    await afterWrite(
      services,
      outcome.affectedObjects.map((object) => object.id),
    )
    return outcome
  })

  app.post('/api/ontology/:id/status', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const body = (request.body ?? {}) as { status?: string; note?: string }
    if (!body.status || !['provisional', 'active', 'deprecated', 'retired'].includes(body.status)) {
      throw new DatumError('VALIDATION', 'Choose a valid definition status', { status: 422 })
    }
    const catalog = await loadCatalog(context.db)
    const definition = catalog.byId.get(params.id)
    if (!definition) throw new DatumError('NOT_FOUND', 'Definition not found')
    const command: KnowledgeCommand = {
      kind: 'setDefinitionStatus',
      definitionId: params.id,
      expectedRevision: definition.revision,
      status: body.status as 'provisional' | 'active' | 'deprecated' | 'retired',
      ...(body.note ? { note: body.note } : {}),
    }
    const requestBody = runCommandsRequestSchema.parse({
      commands: [command],
      idempotencyKey: idempotencyKey(request),
    })
    const outcome = await runCommands(commandContext(context), requestBody)
    await afterWrite(
      services,
      outcome.affectedObjects.map((object) => object.id),
    )
    return outcome
  })

  app.get('/api/ontology/:id/usage', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const rows = await sql<{ kind: string; count: string }>`
      SELECT p.kind, count(*)::text AS count
        FROM propositions p
       WHERE p.definition_id = ${params.id}
       GROUP BY p.kind
    `.execute(context.db)
    return rows.rows.map((row) => ({ kind: row.kind, count: Number(row.count) }))
  })
}
