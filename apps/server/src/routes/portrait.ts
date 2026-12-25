import { DatumError, type Portrait } from '@datum/contracts'
import { portraitLines, portraitProgress, rejectPortraitLine } from '@datum/intelligence'
import type { FastifyInstance } from 'fastify'
import { requireAuth, requireWrite } from '../http'
import { loadServiceContext, type ServerServices } from '../service-context'

export function registerPortraitRoutes(app: FastifyInstance, services: ServerServices): void {
  app.get('/api/portrait', async (request): Promise<Portrait> => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const [lines, progress, refreshing] = await Promise.all([
      portraitLines(context.db),
      portraitProgress(context.db),
      services.jobs.isActive('portrait'),
    ])
    return {
      lines,
      unread: progress.unread,
      refreshing,
      updatedAt: progress.updatedAt?.toISOString() ?? null,
    }
  })

  app.post('/api/portrait/refresh', async (request) => {
    requireWrite(request)
    if (!services.provider) throw new DatumError('AI_UNAVAILABLE', 'No model is set up')
    await services.jobs.enqueue({ kind: 'portrait', dedupeKey: 'portrait' })
    return { ok: true as const }
  })

  app.post('/api/portrait/lines/:id/reject', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    if (!(await rejectPortraitLine(context, (request.params as { id: string }).id))) {
      throw new DatumError('NOT_FOUND', 'That line is no longer there')
    }
    return { ok: true as const }
  })
}
