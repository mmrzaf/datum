import { buildOwnerDossier } from '@datum/application'
import { DatumError, writingRequestSchema } from '@datum/contracts'
import { generateOwnerArticle } from '@datum/intelligence'
import type { FastifyInstance } from 'fastify'
import { parseBody, requireAuth, requireWrite } from '../http'
import type { ServerServices } from '../service-context'
import { loadServiceContext } from '../service-context'

export function registerWritingRoutes(app: FastifyInstance, services: ServerServices): void {
  app.get('/api/writing/dossier', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    return buildOwnerDossier(context)
  })

  app.post('/api/writing/article', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    if (!services.provider) {
      throw new DatumError(
        'AI_UNAVAILABLE',
        'Writing an article needs the configured model. Set one up in Settings → Model and search.',
        { status: 503 },
      )
    }
    const body = parseBody(writingRequestSchema, request)
    return generateOwnerArticle(context, services.provider, body)
  })
}
