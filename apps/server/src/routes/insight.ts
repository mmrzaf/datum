import { buildBrief, objectDossier, provenanceForAssertion } from '@datum/application'
import { briefQuerySchema, DatumError } from '@datum/contracts'
import type { FastifyInstance } from 'fastify'
import { parseQuery, requireAuth } from '../http'
import type { ServerServices } from '../service-context'
import { loadServiceContext } from '../service-context'

export function registerInsightRoutes(app: FastifyInstance, services: ServerServices): void {
  app.get('/api/brief', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const query = parseQuery(briefQuerySchema, request)
    return buildBrief(context, query.window)
  })

  app.get('/api/objects/:id/dossier', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const dossier = await objectDossier(context, params.id)
    if (!dossier) throw new DatumError('NOT_FOUND', 'Object not found')
    return dossier
  })

  app.get('/api/assertions/:id/provenance', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const provenance = await provenanceForAssertion(context, params.id)
    if (!provenance) throw new DatumError('NOT_FOUND', 'Claim not found')
    return provenance
  })
}
