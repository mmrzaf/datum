import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import {
  type ApiTokenView,
  apiTokenCreateSchema,
  DatumError,
  loginRequestSchema,
  passwordChangeSchema,
  type SessionInfo,
  type SettingsView,
  settingsUpdateSchema,
  setupRequestSchema,
} from '@datum/contracts'
import { createDatabase, getSetting, setSetting } from '@datum/database'
import { createProvider } from '@datum/intelligence'
import { normalizeLabel } from '@datum/kernel'
import cookie from '@fastify/cookie'
import multipart from '@fastify/multipart'
import rateLimit from '@fastify/rate-limit'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import {
  type AuthInfo,
  authenticate,
  clearSessionCookie,
  hashPassword,
  hashToken,
  SESSION_COOKIE,
  sessionUser,
  setSessionCookie,
  userCount,
  verifyPassword,
} from './auth'
import type { AppConfig } from './config'
import { errorDetails, parseBody, requireAuth, requireWrite } from './http'
import { DurableJobQueue } from './jobs'
import { registerArtifactRoutes } from './routes/artifacts'
import { registerAskRoutes } from './routes/ask'
import { registerCalendarRoutes } from './routes/calendar'
import { registerCaptureRoutes } from './routes/captures'
import { registerCommandRoutes } from './routes/commands'
import { registerDataRoutes } from './routes/data'
import { registerDeskRoutes } from './routes/desk'
import { registerFinanceRoutes } from './routes/finance'
import { registerFoundationRoutes } from './routes/foundation'
import { registerInsightRoutes } from './routes/insight'
import { registerKnowledgeRoutes } from './routes/knowledge'
import { registerOntologyRoutes } from './routes/ontology'
import { registerReviewRoutes } from './routes/review'
import { registerWritingRoutes } from './routes/writing'
import { createOwnerAccount, createSession } from './service'
import { afterWrite, loadServiceContext, type ServerServices } from './service-context'
import { recoverInterruptedWork, registerJobHandlers } from './service-jobs'

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthInfo | null
  }
}

export interface BuiltApp {
  app: FastifyInstance
  services: ServerServices
}

export async function buildApp(config: AppConfig): Promise<BuiltApp> {
  await mkdir(path.resolve(config.artifactRoot), { recursive: true, mode: 0o700 })
  const database = createDatabase({
    connectionString: config.databaseUrl,
    applicationName: 'datum',
    statementTimeoutMs: 30_000,
  })
  const provider = createProvider({
    provider: config.ai.provider,
    baseUrl: config.ai.baseUrl,
    ...(config.ai.apiKey ? { apiKey: config.ai.apiKey } : {}),
    ...(Object.keys(config.ai.headers).length > 0 ? { headers: config.ai.headers } : {}),
    model: config.ai.model,
    ...(config.ai.embeddingModel ? { embeddingModel: config.ai.embeddingModel } : {}),
    timeoutMs: config.ai.timeoutMs,
    temperature: config.ai.extractionTemperature,
  })
  const jobs = new DurableJobQueue(database.db, {
    lanes: {
      'interpret.source': { concurrency: 1, maxAttempts: 3 },
      'foundation.run': { concurrency: 1, maxAttempts: 5 },
      'embeddings.refresh': { concurrency: 1, maxAttempts: 3 },
    },
    leaseMs: 45_000,
    stopGraceMs: 10_000,
  })
  const services: ServerServices = { config, database, provider, jobs }
  // Register handlers before recovery: a job that used its final attempt and
  // was orphaned by a killed worker must mark its attempt or run failed.
  registerJobHandlers(services)

  await recoverInterruptedWork(services)

  const app = Fastify({
    logger: {
      level: config.logLevel,
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'req.headers["idempotency-key"]',
          'res.headers["set-cookie"]',
        ],
        censor: '[redacted]',
      },
    },
    bodyLimit: config.maxRequestBytes,
    trustProxy: config.trustProxy,
    requestTimeout: 0,
  })
  jobs.setLogger(app.log)

  await app.register(cookie)
  await app.register(multipart, {
    limits: {
      fileSize: 25 * 1024 * 1024,
      files: 10,
      fields: 20,
    },
  })
  await app.register(rateLimit, {
    global: true,
    max: 1_200,
    timeWindow: '1 minute',
    // The limit guards the API. The application's own scripts and styles are
    // many small requests that must never lock the owner out of the interface.
    allowList: (request) => !request.url.startsWith('/api/'),
    // Keep the plugin's key generator: it normalizes IPv6 clients to their /64
    // so one subscriber cannot rotate addresses to bypass the login limit.
    errorResponseBuilder: (_request, context) =>
      new DatumError('RATE_LIMITED', `Too many requests. Try again in ${context.after}.`, {
        status: 429,
      }),
  })

  app.decorateRequest('auth', null)

  const allowedOrigins = new Set<string>([config.appOrigin])
  if (config.nodeEnv !== 'production') {
    allowedOrigins.add('http://127.0.0.1:5173')
    allowedOrigins.add('http://localhost:5173')
  }

  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-content-type-options', 'nosniff')
    reply.header('x-frame-options', 'DENY')
    reply.header('referrer-policy', 'no-referrer')
    reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=()')
    reply.header('cross-origin-opener-policy', 'same-origin')
    reply.header('x-permitted-cross-domain-policies', 'none')
    if (request.url.startsWith('/api')) {
      reply.header('cache-control', 'no-store')
    }
    if (config.nodeEnv === 'production') {
      reply.header(
        'content-security-policy',
        "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      )
      if (config.cookieSecure) {
        reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains')
      }
    }
    const method = request.method.toUpperCase()
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      const authorization = request.headers.authorization
      if (!authorization) {
        const origin = request.headers.origin
        if (!origin || !allowedOrigins.has(origin)) {
          throw new DatumError('FORBIDDEN', 'This request did not come from the Datum application')
        }
      }
    }
  })

  app.addHook('preHandler', async (request) => {
    if (!request.url.startsWith('/api')) return
    request.auth = await authenticate(request, database.db)
  })

  app.setErrorHandler((error, request, reply) => {
    const details = errorDetails(error)
    if (details.status >= 500) {
      request.log.error(
        { err: error, correlationId: request.id, url: request.url, method: request.method },
        'request failed',
      )
    }
    reply.status(details.status).send({
      error: {
        code: details.code,
        message:
          details.status >= 500 && config.nodeEnv === 'production'
            ? 'An unexpected internal error occurred'
            : details.message,
        ...(details.details !== undefined ? { details: details.details } : {}),
        correlationId: request.id,
      },
    })
  })

  app.get('/healthz', { config: { rateLimit: false } }, async () => {
    await sql`SELECT 1`.execute(database.db)
    return { ok: true, version: config.version }
  })

  const sessionInfo = async (auth: AuthInfo): Promise<SessionInfo> => {
    const user = await sessionUser(database.db, auth.userId)
    const owner = await getSetting<string>(database, 'owner_entity_id')
    if (!user || !owner) throw new DatumError('SETUP_REQUIRED', 'Datum has not been set up')
    return {
      authenticated: true,
      needsSetup: false,
      user: {
        id: user.id,
        displayName: user.displayName,
        username: user.username,
        timezone: user.timezone,
        locale: user.locale,
        baseCurrency: user.baseCurrency,
        ownerEntityId: owner,
      },
    }
  }

  app.get('/api/session', async (request) => {
    if (request.auth) {
      try {
        return await sessionInfo(request.auth)
      } catch {
        // Fall through to the unauthenticated state if setup is incomplete.
      }
    }
    return {
      authenticated: false,
      needsSetup: (await userCount(database.db)) === 0,
    } satisfies SessionInfo
  })

  app.post('/api/setup', async (request, reply) => {
    if ((await userCount(database.db)) > 0) {
      throw new DatumError('SETUP_COMPLETE', 'Datum already has an owner', { status: 409 })
    }
    const body = parseBody(setupRequestSchema, request)
    try {
      new Intl.DateTimeFormat('en', { timeZone: body.timezone })
    } catch {
      throw new DatumError('VALIDATION', 'The timezone is not recognized', { status: 422 })
    }
    const created = await createOwnerAccount(services, {
      displayName: body.displayName,
      password: body.password,
      timezone: body.timezone,
      locale: body.locale,
      baseCurrency: body.baseCurrency,
    })
    setSessionCookie(reply, created.sessionToken, config)
    await afterWrite(services, [created.ownerEntityId])
    const user = await sessionUser(database.db, created.userId)
    if (!user) throw new DatumError('INTERNAL', 'The owner account could not be loaded')
    return {
      authenticated: true,
      needsSetup: false,
      user: {
        id: user.id,
        displayName: user.displayName,
        username: user.username,
        timezone: user.timezone,
        locale: user.locale,
        baseCurrency: user.baseCurrency,
        ownerEntityId: created.ownerEntityId,
      },
    } satisfies SessionInfo
  })

  app.post(
    '/api/login',
    { config: { rateLimit: { max: 6, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      const body = parseBody(loginRequestSchema, request)
      if ((await userCount(database.db)) === 0) {
        throw new DatumError('SETUP_REQUIRED', 'Datum has not been set up')
      }
      const user = await database.db
        .selectFrom('users')
        .select(['id', 'password_hash'])
        .where('username', '=', 'owner')
        .executeTakeFirst()
      const valid = user ? await verifyPassword(body.password, user.password_hash) : false
      if (!user || !valid) {
        throw new DatumError('UNAUTHENTICATED', 'The password is not correct', { status: 401 })
      }
      const token = await createSession(services, user.id)
      setSessionCookie(reply, token, config)
      await database.db
        .updateTable('users')
        .set({ last_login_at: sql`now()` })
        .where('id', '=', user.id)
        .execute()
      const authenticated = await sessionInfo({
        userId: user.id,
        displayName: '',
        via: 'session',
        scopes: ['read', 'propose', 'write', 'admin'],
      })
      return authenticated
    },
  )

  app.post('/api/logout', async (request, reply) => {
    const cookie = request.cookies[SESSION_COOKIE]
    if (cookie) {
      await database.db.deleteFrom('sessions').where('token_hash', '=', hashToken(cookie)).execute()
    }
    clearSessionCookie(reply)
    return { ok: true }
  })

  app.post('/api/password', async (request) => {
    const auth = requireAuth(request)
    if (auth.via !== 'session') {
      throw new DatumError(
        'FORBIDDEN',
        'Change the owner password from an authenticated browser session',
      )
    }
    const body = parseBody(passwordChangeSchema, request)
    const user = await database.db
      .selectFrom('users')
      .select(['id', 'password_hash'])
      .where('id', '=', auth.userId)
      .executeTakeFirst()
    if (!user) throw new DatumError('UNAUTHENTICATED', 'Owner account not found')
    if (!(await verifyPassword(body.currentPassword, user.password_hash))) {
      throw new DatumError('UNAUTHENTICATED', 'The current password is not correct', {
        status: 401,
      })
    }
    const passwordHash = await hashPassword(body.newPassword)
    await database.db
      .updateTable('users')
      .set({ password_hash: passwordHash, updated_at: sql`now()` })
      .where('id', '=', user.id)
      .execute()
    if (auth.sessionId) {
      await database.db
        .deleteFrom('sessions')
        .where('user_id', '=', user.id)
        .where('id', '!=', auth.sessionId)
        .execute()
    }
    await database.db
      .updateTable('api_tokens')
      .set({ revoked_at: sql`now()` })
      .where('user_id', '=', user.id)
      .where('revoked_at', 'is', null)
      .execute()
    return { ok: true }
  })

  app.get('/api/settings', async (request) => {
    const auth = requireAuth(request)
    const user = await sessionUser(database.db, auth.userId)
    const owner = await getSetting<string>(database, 'owner_entity_id')
    if (!user || !owner) throw new DatumError('SETUP_REQUIRED', 'Datum has not been set up')
    return {
      displayName: user.displayName,
      username: user.username,
      timezone: user.timezone,
      locale: user.locale,
      baseCurrency: user.baseCurrency,
      autoIntegrate: (await getSetting<boolean>(database, 'auto_integrate')) ?? true,
      confidenceThreshold: (await getSetting<number>(database, 'confidence_threshold')) ?? 0.55,
      ownerEntityId: owner,
      webOrigin: config.appOrigin,
    } satisfies SettingsView
  })

  app.put('/api/settings', async (request) => {
    const auth = requireWrite(request)
    const body = parseBody(settingsUpdateSchema, request)
    if (body.timezone) {
      try {
        new Intl.DateTimeFormat('en', { timeZone: body.timezone })
      } catch {
        throw new DatumError('VALIDATION', 'The timezone is not recognized', { status: 422 })
      }
    }
    await database.db
      .updateTable('users')
      .set({
        ...(body.displayName ? { display_name: body.displayName } : {}),
        ...(body.timezone ? { timezone: body.timezone } : {}),
        ...(body.locale ? { locale: body.locale } : {}),
        ...(body.baseCurrency ? { base_currency: body.baseCurrency.toUpperCase() } : {}),
        updated_at: sql`now()`,
      })
      .where('id', '=', auth.userId)
      .execute()
    if (body.displayName) {
      const owner = await getSetting<string>(database, 'owner_entity_id')
      if (owner) {
        await database.db
          .updateTable('identity_aliases')
          .set({ label: body.displayName, normalized: normalizeLabel(body.displayName) })
          .where('entity_id', '=', owner)
          .where('is_preferred', '=', true)
          .execute()
        await afterWrite(services, [owner])
      }
    }
    if (body.autoIntegrate !== undefined) {
      await setSetting(database, 'auto_integrate', body.autoIntegrate)
    }
    if (body.confidenceThreshold !== undefined) {
      await setSetting(database, 'confidence_threshold', body.confidenceThreshold)
    }
    const user = await sessionUser(database.db, auth.userId)
    const owner = await getSetting<string>(database, 'owner_entity_id')
    if (!user || !owner) throw new DatumError('INTERNAL', 'Settings could not be loaded')
    return {
      displayName: user.displayName,
      username: user.username,
      timezone: user.timezone,
      locale: user.locale,
      baseCurrency: user.baseCurrency,
      autoIntegrate: (await getSetting<boolean>(database, 'auto_integrate')) ?? true,
      confidenceThreshold: (await getSetting<number>(database, 'confidence_threshold')) ?? 0.55,
      ownerEntityId: owner,
      webOrigin: config.appOrigin,
    } satisfies SettingsView
  })

  app.get('/api/tokens', async (request) => {
    const auth = requireAuth(request)
    const rows = await database.db
      .selectFrom('api_tokens')
      .select(['id', 'name', 'scopes', 'created_at', 'last_used_at', 'expires_at', 'revoked_at'])
      .where('user_id', '=', auth.userId)
      .orderBy('created_at', 'desc')
      .execute()
    return rows.map(
      (row): ApiTokenView => ({
        id: row.id,
        name: row.name,
        scopes: row.scopes,
        createdAt: new Date(row.created_at as unknown as string).toISOString(),
        lastUsedAt: row.last_used_at?.toISOString() ?? null,
        expiresAt: row.expires_at?.toISOString() ?? null,
        revokedAt: row.revoked_at?.toISOString() ?? null,
      }),
    )
  })

  app.post('/api/tokens', async (request) => {
    const auth = requireWrite(request)
    const body = parseBody(apiTokenCreateSchema, request)
    const plaintext = `datum_${randomBytes(32).toString('base64url')}`
    const expiresAt = body.expiresInDays
      ? new Date(Date.now() + body.expiresInDays * 24 * 60 * 60 * 1000)
      : null
    const row = await database.db
      .insertInto('api_tokens')
      .values({
        user_id: auth.userId,
        name: body.name,
        token_hash: hashToken(plaintext),
        scopes: body.scopes,
        expires_at: expiresAt,
      })
      .returning(['id', 'name', 'scopes', 'created_at', 'expires_at'])
      .executeTakeFirstOrThrow()
    return {
      plaintextToken: plaintext,
      token: {
        id: row.id,
        name: row.name,
        scopes: row.scopes,
        createdAt: new Date(row.created_at as unknown as string).toISOString(),
        lastUsedAt: null,
        expiresAt: row.expires_at?.toISOString() ?? null,
        revokedAt: null,
      } satisfies ApiTokenView,
    }
  })

  app.delete('/api/tokens/:id', async (request) => {
    const auth = requireWrite(request)
    const params = request.params as { id: string }
    await database.db
      .updateTable('api_tokens')
      .set({ revoked_at: sql`now()` })
      .where('id', '=', params.id)
      .where('user_id', '=', auth.userId)
      .execute()
    return { ok: true }
  })

  registerCaptureRoutes(app, services)
  registerDeskRoutes(app, services)
  registerFoundationRoutes(app, services)
  registerKnowledgeRoutes(app, services)
  registerOntologyRoutes(app, services)
  registerReviewRoutes(app, services)
  registerFinanceRoutes(app, services)
  registerCommandRoutes(app, services)
  registerAskRoutes(app, services)
  registerArtifactRoutes(app, services)
  registerDataRoutes(app, services)
  registerInsightRoutes(app, services)
  registerCalendarRoutes(app, services)
  registerWritingRoutes(app, services)

  await services.jobs.start()
  await services.jobs.cleanup()

  const webDist = config.webDist
  if (existsSync(path.join(webDist, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: webDist,
      prefix: '/',
      wildcard: false,
      index: false,
      cacheControl: false,
      setHeaders: (reply, filePath) => {
        const relative = path.relative(webDist, filePath)
        const immutable = relative.startsWith(`assets${path.sep}`)
        reply.header(
          'cache-control',
          immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        )
      },
    })
  }
  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api') || !existsSync(path.join(webDist, 'index.html'))) {
      reply.status(404).send({
        error: { code: 'NOT_FOUND', message: 'Not found', correlationId: request.id },
      })
      return
    }
    if (request.method !== 'GET') {
      reply.status(405).send({ error: { code: 'NOT_FOUND', message: 'Not found' } })
      return
    }
    reply.type('text/html').header('cache-control', 'no-cache').sendFile('index.html')
  })

  app.addHook('onClose', async () => {
    await jobs.stop()
    await database.close()
  })

  return { app, services }
}

export async function createServiceContextForAuth(services: ServerServices, auth: AuthInfo) {
  return loadServiceContext(services, auth.userId)
}
