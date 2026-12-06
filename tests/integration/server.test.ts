import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  createDatabase,
  type DatabaseHandle,
  migrateToLatest,
  resetSchemaForTests,
  seedCoreOntology,
} from '@datum/database'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type BuiltApp, buildApp } from '../../apps/server/src/app'
import type { AppConfig } from '../../apps/server/src/config'
import { TEST_DATABASE_URL } from '../helpers/testdb'

let built: BuiltApp
let resetHandle: DatabaseHandle
let cookie = ''
const origin = 'http://127.0.0.1:3000'

async function freshServerDatabase(): Promise<void> {
  resetHandle = createDatabase({ connectionString: TEST_DATABASE_URL, maxConnections: 2 })
  await resetSchemaForTests(resetHandle.db)
  const migration = await migrateToLatest(resetHandle.db)
  if (!migration.ok) throw migration.error
  await seedCoreOntology(resetHandle)
}

beforeAll(async () => {
  await freshServerDatabase()
  const artifactRoot = await mkdtemp(path.join(tmpdir(), 'datum-server-test-'))
  const config: AppConfig = {
    nodeEnv: 'test',
    databaseUrl: TEST_DATABASE_URL,
    appOrigin: origin,
    host: '127.0.0.1',
    port: 3101,
    timezone: 'Europe/Berlin',
    locale: 'en',
    baseCurrency: 'EUR',
    artifactRoot,
    ai: {
      provider: 'none',
      baseUrl: 'http://127.0.0.1:11434/v1',
      location: 'local',
      model: '',
      apiKey: '',
      headers: {},
      embeddingModel: '',
      timeoutMs: 10_000,
      extractionTemperature: 0.1,
      askMaxSteps: 8,
    },
    maxRequestBytes: 1_000_000,
    queryTimeoutMs: 15_000,
    queryMaxRows: 500,
    graphMaxNodes: 150,
    logLevel: 'silent',
    cookieSecure: false,
    trustProxy: false,
    autoMigrate: false,
    version: '1.0.0',
    webDist: path.join(artifactRoot, 'no-web'),
  }
  built = await buildApp(config)
})

afterAll(async () => {
  await built.app.close()
  await resetHandle.close()
})

describe('HTTP application boundary', () => {
  it('requires first-run setup and protects unsafe requests by origin', async () => {
    const session = await built.app.inject({ method: 'GET', url: '/api/session' })
    expect(session.statusCode).toBe(200)
    expect(session.json()).toMatchObject({ authenticated: false, needsSetup: true })

    const noOrigin = await built.app.inject({
      method: 'POST',
      url: '/api/setup',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        displayName: 'Owner',
        password: 'correct-horse-battery-staple',
        timezone: 'Europe/Berlin',
        locale: 'en',
        baseCurrency: 'EUR',
      }),
    })
    expect(noOrigin.statusCode).toBe(403)
  })

  it('sets up the owner, authenticates, captures and queries', async () => {
    const setup = await built.app.inject({
      method: 'POST',
      url: '/api/setup',
      headers: { origin, 'content-type': 'application/json' },
      payload: JSON.stringify({
        displayName: 'Owner',
        password: 'correct-horse-battery-staple',
        timezone: 'Europe/Berlin',
        locale: 'en',
        baseCurrency: 'EUR',
      }),
    })
    expect(setup.statusCode).toBe(200)
    const setCookie = setup.headers['set-cookie']
    const rawCookie = Array.isArray(setCookie) ? setCookie[0] : setCookie
    cookie = rawCookie?.split(';')[0] ?? ''
    expect(cookie).toContain('datum_session=')

    const session = await built.app.inject({
      method: 'GET',
      url: '/api/session',
      headers: { cookie },
    })
    expect(session.json()).toMatchObject({ authenticated: true, needsSetup: false })

    const capture = await built.app.inject({
      method: 'POST',
      url: '/api/captures',
      headers: {
        origin,
        cookie,
        'content-type': 'application/json',
        'idempotency-key': 'server-capture-1',
      },
      payload: JSON.stringify({
        text: 'Met Daniel today. He develops embedded systems.',
        sourceKind: 'capture',
        interpret: false,
      }),
    })
    expect(capture.statusCode).toBe(200)
    const captureBody = capture.json() as { sourceId: string }

    const commands = await built.app.inject({
      method: 'POST',
      url: '/api/commands',
      headers: { origin, cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({
        idempotencyKey: 'server-command-1',
        commands: [
          { kind: 'createEntity', label: 'Daniel', typeKeys: ['core.person'] },
          { kind: 'createTask', label: 'Renew passport' },
        ],
      }),
    })
    expect(commands.statusCode).toBe(200)
    const commandBody = commands.json() as {
      status: string
      affectedObjects: Array<{ id: string; label: string }>
    }
    expect(commandBody.status).toBe('committed')

    const query = await built.app.inject({
      method: 'POST',
      url: '/api/query',
      headers: { origin, cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({
        query: {
          version: 1,
          patterns: [{ kind: 'entity', bind: 'p', types: ['core.person'] }],
          select: [{ kind: 'object', term: { kind: 'var', name: 'p' }, as: 'p' }],
        },
      }),
    })
    expect(query.statusCode).toBe(200)
    expect((query.json() as { data: unknown[] }).data.length).toBeGreaterThan(0)

    const search = await built.app.inject({
      method: 'POST',
      url: '/api/search',
      headers: { origin, cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ query: 'Daniel', mode: 'lexical' }),
    })
    expect(search.statusCode).toBe(200)
    expect(
      (search.json() as { hits: Array<{ label: string }> }).hits.some(
        (hit) => hit.label === 'Daniel',
      ),
    ).toBe(true)

    const object = await built.app.inject({
      method: 'GET',
      url: `/api/objects/${captureBody.sourceId}`,
      headers: { cookie },
    })
    expect(object.statusCode).toBe(200)
    expect((object.json() as { source?: { content: string } }).source?.content).toContain(
      'Met Daniel',
    )
  })

  it('issues scoped API tokens that cannot write', async () => {
    const tokenResponse = await built.app.inject({
      method: 'POST',
      url: '/api/tokens',
      headers: { origin, cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ name: 'CLI test', scopes: ['read'], expiresInDays: 1 }),
    })
    expect(tokenResponse.statusCode).toBe(200)
    const token = (tokenResponse.json() as { plaintextToken: string }).plaintextToken
    expect(token).toMatch(/^datum_/)
    const status = await built.app.inject({
      method: 'GET',
      url: '/api/status',
      headers: { authorization: `Bearer ${token}` },
    })
    expect(status.statusCode).toBe(200)
    const write = await built.app.inject({
      method: 'POST',
      url: '/api/commands',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: JSON.stringify({
        idempotencyKey: 'token-write-1',
        commands: [{ kind: 'createEntity', label: 'Nope', typeKeys: ['core.person'] }],
      }),
    })
    expect(write.statusCode).toBe(403)
    const exported = await built.app.inject({
      method: 'GET',
      url: '/api/export',
      headers: { authorization: `Bearer ${token}` },
    })
    expect(exported.statusCode).toBe(200)
    expect(exported.headers['content-type']).toBe('application/zip')
  })

  it('issues a proposal token that can capture but cannot mutate canonical data', async () => {
    const tokenResponse = await built.app.inject({
      method: 'POST',
      url: '/api/tokens',
      headers: { origin, cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({
        name: 'Proposal test',
        scopes: ['read', 'propose'],
        expiresInDays: 1,
      }),
    })
    expect(tokenResponse.statusCode).toBe(200)
    const token = (tokenResponse.json() as { plaintextToken: string }).plaintextToken
    const capture = await built.app.inject({
      method: 'POST',
      url: '/api/captures',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'idempotency-key': 'proposal-token-capture',
      },
      payload: JSON.stringify({ text: 'A proposal-token capture.', interpret: false }),
    })
    expect(capture.statusCode).toBe(200)
    const commands = await built.app.inject({
      method: 'POST',
      url: '/api/commands',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: JSON.stringify({
        idempotencyKey: 'proposal-token-write',
        commands: [{ kind: 'createEntity', label: 'Nope', typeKeys: ['core.person'] }],
      }),
    })
    expect(commands.statusCode).toBe(403)
    const approve = await built.app.inject({
      method: 'POST',
      url: `/api/proposals/${crypto.randomUUID()}/approve`,
      headers: { authorization: `Bearer ${token}` },
    })
    expect(approve.statusCode).toBe(403)
    const deletion = await built.app.inject({
      method: 'POST',
      url: `/api/deletion/${crypto.randomUUID()}`,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: JSON.stringify({ mode: 'cascade', confirmDependents: true }),
    })
    expect(deletion.statusCode).toBe(403)
  })

  it('serves a brief, marks a source opened and protects a calendar-only feed', async () => {
    const due = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/commands',
      headers: { origin, cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({
        idempotencyKey: 'calendar-task-1',
        commands: [{ kind: 'createTask', label: 'Calendar task', due }],
      }),
    })
    expect(created.statusCode).toBe(200)

    const brief = await built.app.inject({
      method: 'GET',
      url: '/api/brief?window=week',
      headers: { cookie },
    })
    expect(brief.statusCode).toBe(200)
    expect(
      (brief.json() as { due: Array<{ label: string }> }).due.some(
        (item) => item.label === 'Calendar task',
      ),
    ).toBe(true)

    const sources = await built.app.inject({
      method: 'GET',
      url: '/api/sources?limit=1',
      headers: { cookie },
    })
    const sourceId = (sources.json() as Array<{ id: string }>)[0]?.id
    expect(sourceId).toBeTruthy()
    if (sourceId) {
      const opened = await built.app.inject({
        method: 'POST',
        url: `/api/sources/${sourceId}/opened`,
        headers: { origin, cookie },
      })
      expect(opened.statusCode).toBe(200)
      const row = await resetHandle.db
        .selectFrom('sources')
        .select('last_opened_at')
        .where('id', '=', sourceId)
        .executeTakeFirstOrThrow()
      expect(row.last_opened_at).not.toBeNull()
    }

    const feedToken = await built.app.inject({
      method: 'POST',
      url: '/api/calendar/token',
      headers: { origin, cookie },
    })
    expect(feedToken.statusCode).toBe(200)
    const token = (feedToken.json() as { token: string }).token
    expect(token).toMatch(/^datum_cal_/)
    const feed = await built.app.inject({
      method: 'GET',
      url: `/api/calendar.ics?token=${encodeURIComponent(token)}`,
    })
    expect(feed.statusCode).toBe(200)
    expect(feed.headers['content-type']).toContain('text/calendar')
    expect(feed.body).toContain('SUMMARY:Task: Calendar task')
    expect(feed.body).toContain('DTSTART;VALUE=DATE:')

    const apiAccess = await built.app.inject({
      method: 'GET',
      url: '/api/status',
      headers: { authorization: `Bearer ${token}` },
    })
    expect(apiAccess.statusCode).toBe(401)
    const deniedFeed = await built.app.inject({
      method: 'GET',
      url: '/api/calendar.ics?token=not-a-real-token',
    })
    expect(deniedFeed.statusCode).toBe(401)
  })

  it('rejects malformed queries with typed errors and never leaks SQL', async () => {
    const response = await built.app.inject({
      method: 'POST',
      url: '/api/query',
      headers: { origin, cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ query: { version: 1, patterns: [], select: [] } }),
    })
    expect(response.statusCode).toBe(422)
    const body = response.json() as { error: { code: string; message: string } }
    expect(body.error.code).toBe('VALIDATION')
    expect(body.error.message).not.toContain('SELECT')
  })

  it('logs out and invalidates the session', async () => {
    const logout = await built.app.inject({
      method: 'POST',
      url: '/api/logout',
      headers: { origin, cookie },
    })
    expect(logout.statusCode).toBe(200)
    const session = await built.app.inject({
      method: 'GET',
      url: '/api/session',
      headers: { cookie },
    })
    expect(session.json()).toMatchObject({ authenticated: false })
  })

  it('answers repeated sign-in attempts with a 429 the interface can explain', async () => {
    let last = 0
    let body: { error?: { code?: string; message?: string } } = {}
    for (let attempt = 0; attempt < 12 && last !== 429; attempt += 1) {
      const response = await built.app.inject({
        method: 'POST',
        url: '/api/login',
        headers: { origin, 'content-type': 'application/json' },
        payload: JSON.stringify({ password: 'definitely-not-the-password' }),
      })
      last = response.statusCode
      body = response.json()
    }
    expect(last).toBe(429)
    expect(body.error?.code).toBe('RATE_LIMITED')
    expect(body.error?.message).toMatch(/try again/i)
  })
})
