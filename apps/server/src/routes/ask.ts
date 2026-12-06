import { askRequestSchema } from '@datum/contracts'
import { runAsk } from '@datum/intelligence'
import type { FastifyInstance } from 'fastify'
import { openSse, parseBody, requireScope } from '../http'
import type { ServerServices } from '../service-context'
import { afterWrite, loadServiceContext } from '../service-context'

export function registerAskRoutes(app: FastifyInstance, services: ServerServices): void {
  app.post('/api/ask', async (request, reply) => {
    const auth = requireScope(request, 'propose')
    const context = await loadServiceContext(services, auth.userId)
    const body = parseBody(askRequestSchema, request)
    const sse = openSse(reply)
    const controller = new AbortController()
    request.raw.on('close', () => {
      if (!sse.closed()) controller.abort()
    })
    try {
      for await (const event of runAsk(context, services.provider, body, {
        maxSteps: services.config.ai.askMaxSteps,
        signal: controller.signal,
        ...(auth.scopes.includes('write') || auth.scopes.includes('admin')
          ? { write: { afterWrite: (ids: string[]) => afterWrite(services, ids) } }
          : {}),
      })) {
        if (controller.signal.aborted) break
        sse.send(event)
      }
    } catch (error) {
      sse.send({
        type: 'error',
        code: (error as { code?: string }).code ?? 'AI_UNAVAILABLE',
        message: error instanceof Error ? error.message : String(error),
      })
    } finally {
      sse.close()
    }
  })
}
