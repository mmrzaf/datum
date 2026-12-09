import {
  confirmDerivation,
  listPossibleConnections,
  postponeDerivation,
  rejectDerivation,
} from '@datum/intelligence'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { requireAuth } from '../http'
import { afterWrite, loadServiceContext, type ServerServices } from '../service-context'

const idParams = z.object({ id: z.uuid() })
const OBJECT_LIMIT = 10

/** What Datum worked out from what the owner holds, and the owner's answers to it. */
export function registerUnderstandingRoutes(app: FastifyInstance, services: ServerServices): void {
  app.get('/api/objects/:id/possible-connections', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const { id } = idParams.parse(request.params)
    return listPossibleConnections(context.db, context.ownerEntityId, {
      objectId: id,
      limit: OBJECT_LIMIT,
    })
  })

  app.post('/api/possible-connections/:id/confirm', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const { id } = idParams.parse(request.params)
    await confirmDerivation(context, id)
    await afterWrite(services, [])
    return { ok: true }
  })

  app.post('/api/possible-connections/:id/reject', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const { id } = idParams.parse(request.params)
    await rejectDerivation(context, id)
    await afterWrite(services, [])
    return { ok: true }
  })

  app.post('/api/possible-connections/:id/later', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const { id } = idParams.parse(request.params)
    await postponeDerivation(context, id)
    return { ok: true }
  })

  app.post('/api/reflect', async (request) => {
    requireAuth(request)
    const job = await services.jobs.enqueue({
      kind: 'understand',
      dedupeKey: 'understand:reflect',
      payload: { reach: 'everything' },
      maxAttempts: 1,
    })
    return { jobId: job.id }
  })
}
