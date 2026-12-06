import { randomBytes } from 'node:crypto'
import { calendarFeed } from '@datum/application'
import { type CalendarFeedToken, DatumError } from '@datum/contracts'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { authenticateCalendarToken, hashToken } from '../auth'
import { requireWrite } from '../http'
import type { ServerServices } from '../service-context'
import { loadServiceContext } from '../service-context'

export function registerCalendarRoutes(app: FastifyInstance, services: ServerServices): void {
  // Calendar clients cannot send an owner session or custom headers, so the
  // feed uses an unguessable URL-specific credential. It is scoped to the
  // calendar only; it cannot read or write anything else through the API.
  app.get('/api/calendar.ics', async (request, reply) => {
    const query = request.query as { token?: string }
    const token = typeof query.token === 'string' ? query.token.trim() : ''
    const auth = token ? await authenticateCalendarToken(services.database.db, token) : request.auth
    if (!auth) {
      throw new DatumError('UNAUTHENTICATED', 'Calendar feed token is missing, invalid or revoked')
    }
    const context = await loadServiceContext(services, auth.userId)
    const feed = await calendarFeed(context, services.config.appOrigin)
    return reply
      .type('text/calendar; charset=utf-8')
      .header('content-disposition', 'inline; filename="datum.ics"')
      .send(feed)
  })

  app.post('/api/calendar/token', async (request) => {
    const auth = requireWrite(request)
    await services.database.db
      .updateTable('api_tokens')
      .set({ revoked_at: sql`now()` })
      .where('user_id', '=', auth.userId)
      .where('name', '=', 'Calendar feed')
      .where('revoked_at', 'is', null)
      .execute()
    const plaintext = `datum_cal_${randomBytes(32).toString('base64url')}`
    const row = await services.database.db
      .insertInto('api_tokens')
      .values({
        user_id: auth.userId,
        name: 'Calendar feed',
        token_hash: hashToken(plaintext),
        scopes: ['calendar'],
        expires_at: null,
      })
      .returning(['id', 'created_at'])
      .executeTakeFirstOrThrow()
    return {
      id: row.id,
      token: plaintext,
      url: `${services.config.appOrigin}/api/calendar.ics?token=${encodeURIComponent(plaintext)}`,
      createdAt: new Date(row.created_at as unknown as string).toISOString(),
    } satisfies CalendarFeedToken
  })
}
