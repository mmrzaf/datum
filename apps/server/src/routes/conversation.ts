import {
  conversationBefore,
  objectLabels,
  replyTo,
  type StoredMessage,
  sayToDatum,
} from '@datum/application'
import {
  type ConversationMessage,
  type ConversationPage,
  conversationKeepRequestSchema,
  conversationQuerySchema,
  conversationSayRequestSchema,
  conversationStopRequestSchema,
  DatumError,
} from '@datum/contracts'
import type { FastifyInstance, FastifyReply } from 'fastify'
import {
  type ConversationTurns,
  decideKeeping,
  keepMessage,
  letPass,
  plainlyANote,
  presentMessages,
  removeMessage,
  requireMessage,
} from '../conversation'
import { openSse, parseBody, parseQuery, requireAuth, requireScope, requireWrite } from '../http'
import { loadServiceContext, type ServerServices } from '../service-context'

export function registerConversationRoutes(
  app: FastifyInstance,
  services: ServerServices,
  turns: ConversationTurns,
): void {
  app.get('/api/conversation', async (request): Promise<ConversationPage> => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const query = parseQuery(conversationQuerySchema, request)
    const messages = await conversationBefore(context, {
      limit: query.limit + 1,
      ...(query.before ? { before: query.before } : {}),
    })
    const page = messages.slice(-query.limit)
    return {
      messages: await presentMessages(context, page),
      before: messages.length > query.limit ? (page[0]?.id ?? null) : null,
    }
  })

  app.post('/api/conversation/messages', async (request, reply) => {
    const auth = requireScope(request, 'propose')
    const context = await loadServiceContext(services, auth.userId)
    const body = parseBody(conversationSayRequestSchema, request)
    if (body.aboutId && !(await objectLabels(context.db, [body.aboutId])).has(body.aboutId)) {
      throw new DatumError('NOT_FOUND', 'The item this is about no longer exists')
    }
    const canSettle = auth.scopes.includes('write') || auth.scopes.includes('admin')
    let said: StoredMessage | null = null
    await stream(reply, async (emit) => {
      const exchange = turns.exchange(
        context,
        async () => {
          said = await sayToDatum(context, {
            text: body.text,
            ...(body.aboutId ? { aboutId: body.aboutId } : {}),
          })
          if (!services.provider || plainlyANote(body)) {
            await keepMessage(services, context, said, {
              ...(body.title ? { title: body.title } : {}),
              ...(body.attachmentIds ? { attachmentIds: body.attachmentIds } : {}),
            })
            said = await requireMessage(context, said.id)
          }
          const [message] = await presentMessages(context, [said])
          if (message) emit({ type: 'said', message })
          return said
        },
        emit,
        { canSettle, ...(body.findingId && canSettle ? { findingId: body.findingId } : {}) },
      )
      // Whatever came of the reply, what was said is dealt with before the exchange is over.
      await exchange.finally(async () => {
        if (said) await decideKeeping(services, context, said)
      })
    })
  })

  app.post('/api/conversation/messages/:id/again', async (request, reply) => {
    const auth = requireScope(request, 'propose')
    const context = await loadServiceContext(services, auth.userId)
    const message = await requireMessage(context, (request.params as { id: string }).id, 'owner')
    const [last] = (await conversationBefore(context, { limit: 2 }))
      .filter((item) => item.role === 'owner')
      .slice(-1)
    if (last?.id !== message.id) {
      throw new DatumError('CONFLICT', 'Only the last thing you said can be answered again')
    }
    const earlier = await replyTo(context, message.id)
    if (earlier?.details.changes?.length || earlier?.details.served) {
      throw new DatumError('CONFLICT', 'That reply changed something, so it stays as it is')
    }
    await stream(reply, (emit) =>
      turns.exchange(context, async () => message, emit, {
        canSettle: auth.scopes.includes('write') || auth.scopes.includes('admin'),
      }),
    )
  })

  app.post('/api/conversation/stop', async (request) => {
    requireScope(request, 'propose')
    return { stopped: turns.stop(parseBody(conversationStopRequestSchema, request).messageId) }
  })

  app.post(
    '/api/conversation/open',
    async (request): Promise<{ message: ConversationMessage | null }> => {
      const auth = requireWrite(request)
      const context = await loadServiceContext(services, auth.userId)
      const opening = await turns.open(context).catch((error: unknown) => {
        // Nobody asked for this, so there is nobody to tell.
        request.log.warn({ err: error }, 'Opening failed')
        return null
      })
      return {
        message: opening ? ((await presentMessages(context, [opening]))[0] ?? null) : null,
      }
    },
  )

  app.post('/api/conversation/messages/:id/keep', async (request): Promise<ConversationMessage> => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const message = await requireMessage(context, (request.params as { id: string }).id, 'owner')
    if (parseBody(conversationKeepRequestSchema, request).keep) {
      await keepMessage(services, context, message)
    } else {
      await letPass(services, context, message)
    }
    const [shown] = await presentMessages(context, [await requireMessage(context, message.id)])
    if (!shown) throw new DatumError('NOT_FOUND', 'Message not found')
    return shown
  })

  app.delete('/api/conversation/messages/:id', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    await removeMessage(
      services,
      context,
      await requireMessage(context, (request.params as { id: string }).id),
    )
    return { ok: true as const }
  })
}

/**
 * Streams an exchange. The response opens with its first event, so what fails before then is an
 * ordinary error; after it, the reply itself says what went wrong.
 */
async function stream(
  reply: FastifyReply,
  run: (emit: Parameters<ConversationTurns['exchange']>[2]) => Promise<void>,
): Promise<void> {
  let sse: ReturnType<typeof openSse> | null = null
  try {
    await run((event) => {
      sse ??= openSse(reply)
      sse.send(event)
    })
  } finally {
    ;(sse as ReturnType<typeof openSse> | null)?.close()
  }
}
