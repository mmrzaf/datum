import http from 'node:http'
import {
  createDatabase,
  migrateToLatest,
  resetSchemaForTests,
  seedCoreOntology,
} from '@datum/database'
import pg from 'pg'
import { buildApp } from '../apps/server/src/app'
import type { AppConfig } from '../apps/server/src/config'
import { companionReply } from './scripted-model'

const baseUrl =
  process.env.DATABASE_URL_E2E ?? 'postgres://datum:datum_dev_password@127.0.0.1:55432/datum_e2e'
const adminUrl =
  process.env.DATABASE_ADMIN_URL ?? 'postgres://datum:datum_dev_password@127.0.0.1:55432/postgres'
const databaseName = new URL(baseUrl).pathname.replace(/^\//, '')
const admin = new pg.Client({ connectionString: adminUrl })
await admin.connect()
try {
  const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [databaseName])
  if (exists.rowCount === 0) {
    await admin.query(`CREATE DATABASE "${databaseName.replaceAll('"', '""')}"`)
  }
} finally {
  await admin.end()
}
const handle = createDatabase({ connectionString: baseUrl })
await resetSchemaForTests(handle.db)
const migration = await migrateToLatest(handle.db)
if (!migration.ok) throw migration.error
await seedCoreOntology(handle)
await handle.close()

const extraction = (value: Record<string, unknown>) => ({
  summary: '',
  entities: [],
  relations: [],
  claims: [],
  unresolved: [],
  suggestedDefinitions: [],
  clarifications: [],
  warnings: [],
  ...value,
})

/** The id a task is listed with under what is still open. */
function openTask(messages: Array<{ content: string | null }> = [], label: string): string | null {
  const line = messages[0]?.content?.split('\n').find((item) => item.includes(`| ${label} |`))
  return line?.match(/[0-9a-f-]{36}/)?.[0] ?? null
}

const fake = http.createServer((request, response) => {
  const send = (status: number, body: unknown) => {
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  }
  if (request.url?.endsWith('/models')) {
    send(200, { data: [{ id: 'datum-e2e-fake' }] })
    return
  }
  let raw = ''
  request.setEncoding('utf8')
  request.on('data', (chunk) => {
    raw += chunk
  })
  request.on('end', () => {
    if (!request.url?.endsWith('/chat/completions')) {
      send(404, { error: 'not found' })
      return
    }
    const body = JSON.parse(raw || '{}') as {
      messages?: Array<{ role: string; content: string | null }>
      tools?: unknown[]
    }
    const companion = companionReply(body, () => 'I hear you. That sounds like a full day.')
    if (companion !== null) {
      send(200, { choices: [{ message: { content: companion } }] })
      return
    }
    const prompt =
      [...(body.messages ?? [])].reverse().find((message) => message.role === 'user')?.content ?? ''
    if (prompt.includes('BOUNDED OUTLINE')) {
      send(200, {
        choices: [
          {
            message: {
              content: JSON.stringify({
                overview: 'A synthetic narrative about family, work and a project.',
                eras: [
                  { label: 'Working life', from: '2012', to: '2021', summary: 'Work and change.' },
                ],
                recurringPeople: ['Mira', 'David'],
                themes: ['family', 'work', 'projects'],
                cautions: ['Some dates are approximate.'],
              }),
            },
          },
        ],
      })
      return
    }
    // Thread context follows the current capture between dashes. Scripted
    // triggers apply only to the current capture.
    const current = prompt.split('---')[1] ?? prompt
    if (current.includes('FAIL_INTERPRETATION')) {
      send(500, { error: 'The model endpoint failed deliberately for this test' })
      return
    }
    let payload: Record<string, unknown>
    if (current.includes('Clarify Me')) {
      payload = extraction({
        summary: 'Met Mira at the print shop; one identity question remains.',
        entities: [{ tempId: 'mira', label: 'Mira', types: ['core.person'], confidence: 0.9 }],
        claims: [
          {
            subject: { kind: 'temp', id: 'mira' },
            property: 'core.description',
            value: { kind: 'text', value: 'At the print shop' },
            basis: 'stated',
            modality: 'actual',
            polarity: 'positive',
            confidence: 0.9,
            evidence: [{ quote: 'Met Mira at the print shop' }],
          },
        ],
        clarifications: [
          {
            question: 'Is this the same Mira from the studio?',
            rationale:
              'Two people with this first name would change where the information belongs.',
            candidates: ['Same Mira', 'Someone new'],
          },
        ],
      })
    } else if (current.includes('Approve Me')) {
      payload = extraction({
        summary: 'Leila lives in Lisbon.',
        entities: [{ tempId: 'leila', label: 'Leila', types: ['core.person'], confidence: 0.95 }],
        claims: [
          {
            subject: { kind: 'temp', id: 'leila' },
            property: 'core.description',
            value: { kind: 'text', value: 'Lives in Lisbon' },
            basis: 'stated',
            modality: 'actual',
            polarity: 'positive',
            confidence: 0.95,
            evidence: [{ quote: 'My sister Leila lives in Lisbon' }],
          },
        ],
      })
    } else if (current.includes('Finished:')) {
      const task = openTask(body.messages, 'Water the lemon tree')
      payload = extraction({
        summary: 'The lemon tree is watered.',
        updates: task
          ? [
              {
                relation: task,
                change: 'done',
                basis: 'stated',
                assertedBy: { kind: 'me' },
                confidence: 0.95,
                evidence: [{ quote: 'the lemon tree is watered' }],
              },
            ]
          : [],
      })
    } else if (current.includes('Needs review')) {
      payload = extraction({
        summary: 'David reported a workshop cost.',
        entities: [{ tempId: 'david', label: 'David', types: ['core.person'], confidence: 0.9 }],
        claims: [
          {
            subject: { kind: 'me' },
            property: 'core.description',
            value: { kind: 'text', value: 'The workshop costs €500, according to David' },
            basis: 'reported',
            modality: 'actual',
            polarity: 'positive',
            confidence: 0.9,
            evidence: [{ quote: 'David says the workshop costs €500' }],
          },
        ],
      })
    } else if (current.includes('FAST_FOUNDATION_PILOT')) {
      payload = extraction({
        summary: 'David reported a workshop cost.',
        entities: [{ tempId: 'david', label: 'David', types: ['core.person'], confidence: 0.9 }],
        claims: [
          {
            subject: { kind: 'me' },
            property: 'core.note',
            value: { kind: 'text', value: 'The workshop costs €500 according to David' },
            basis: 'reported',
            modality: 'actual',
            polarity: 'positive',
            assertedBy: { kind: 'temp', id: 'david' },
            confidence: 0.9,
            evidence: [{ quote: 'David says the workshop costs €500' }],
          },
        ],
      })
    } else if (current.includes('FAST_FOUNDATION_FAMILY')) {
      payload = extraction({
        summary: 'Nadia is the owner’s sister.',
        entities: [{ tempId: 'nadia', label: 'Nadia', types: ['core.person'], confidence: 0.97 }],
        relations: [
          {
            type: 'core.family',
            roles: { person: { kind: 'me' }, relative: { kind: 'temp', id: 'nadia' } },
            properties: [
              { property: 'core.description', value: { kind: 'text', value: 'sister' } },
            ],
            basis: 'stated',
            modality: 'actual',
            polarity: 'positive',
            confidence: 0.97,
            evidence: [{ quote: 'My sister Nadia was born two years later.' }],
          },
        ],
      })
    } else if (current.includes('FAST_FOUNDATION_WORK')) {
      payload = extraction({
        summary: 'Worked at Helio Systems as an embedded engineer.',
        entities: [{ tempId: 'helio', label: 'Helio Systems', types: ['core.organization'] }],
        relations: [
          {
            type: 'core.employment',
            roles: { employee: { kind: 'me' }, employer: { kind: 'temp', id: 'helio' } },
            properties: [
              {
                property: 'core.role_title',
                value: { kind: 'text', value: 'Embedded engineer' },
              },
            ],
            basis: 'stated',
            modality: 'actual',
            polarity: 'positive',
            validity: {
              kind: 'interval',
              from: { kind: 'date', value: '2012', precision: 'year' },
              to: { kind: 'date', value: '2016', precision: 'year' },
            },
            confidence: 0.95,
            evidence: [
              { quote: 'I worked at Helio Systems from 2012 to 2016 as an embedded engineer.' },
            ],
          },
        ],
      })
    } else if (current.includes('FAST_FOUNDATION_ATLAS_ACTIVE')) {
      payload = extraction({
        summary: 'Project Atlas is active.',
        entities: [{ tempId: 'atlas', label: 'Project Atlas', types: ['core.project'] }],
        claims: [
          {
            subject: { kind: 'temp', id: 'atlas' },
            property: 'core.project_status',
            value: { kind: 'text', value: 'active' },
            basis: 'stated',
            modality: 'actual',
            polarity: 'positive',
            confidence: 0.95,
            evidence: [{ quote: 'Project Atlas is active.' }],
          },
        ],
      })
    } else if (current.includes('FAST_FOUNDATION_ATLAS_PAUSED')) {
      payload = extraction({
        summary: 'Project Atlas is paused.',
        entities: [{ tempId: 'atlas', label: 'Project Atlas', types: ['core.project'] }],
        claims: [
          {
            subject: { kind: 'temp', id: 'atlas' },
            property: 'core.project_status',
            value: { kind: 'text', value: 'paused' },
            basis: 'stated',
            modality: 'actual',
            polarity: 'positive',
            confidence: 0.95,
            evidence: [
              { quote: 'Project Atlas is paused while the funding review is unresolved.' },
            ],
          },
        ],
      })
    } else if (current.includes('FAST_FOUNDATION_ORION')) {
      payload = extraction({
        summary: 'Orion is a project and also the name of a band.',
        entities: [
          { tempId: 'orionProject', label: 'Orion', types: ['core.project'] },
          { tempId: 'orionBand', label: 'Orion', types: ['core.organization'] },
        ],
        claims: [
          {
            subject: { kind: 'temp', id: 'orionProject' },
            property: 'core.description',
            value: { kind: 'text', value: 'Current project' },
            basis: 'stated',
            modality: 'actual',
            polarity: 'positive',
            evidence: [{ quote: 'Orion is my current project.' }],
          },
          {
            subject: { kind: 'temp', id: 'orionBand' },
            property: 'core.description',
            value: { kind: 'text', value: 'A band I listened to in my twenties' },
            basis: 'stated',
            modality: 'actual',
            polarity: 'positive',
            evidence: [{ quote: 'Orion is also the name of a band I listened to in my twenties.' }],
          },
        ],
      })
    } else {
      payload = extraction({})
    }
    send(200, { choices: [{ message: { content: JSON.stringify(payload) } }] })
  })
})
await new Promise<void>((resolve) => fake.listen(3210, '127.0.0.1', resolve))

const config: AppConfig = {
  nodeEnv: 'test',
  databaseUrl: baseUrl,
  appOrigin: `http://localhost:${process.env.E2E_WEB_PORT ?? 5173}`,
  host: '127.0.0.1',
  port: Number(process.env.E2E_API_PORT ?? 3001),
  timezone: 'UTC',
  locale: 'en',
  baseCurrency: 'EUR',
  artifactRoot: '/tmp/datum-e2e-artifacts',
  ai: {
    provider: 'openai',
    baseUrl: 'http://127.0.0.1:3210/v1',
    location: 'local',
    model: 'datum-e2e-fake',
    apiKey: '',
    headers: {},
    embeddingModel: '',
    timeoutMs: 30_000,
    extractionTemperature: 0.1,
    conversationMaxSteps: 8,
  },
  maxRequestBytes: 8_388_608,
  queryTimeoutMs: 15_000,
  queryMaxRows: 500,
  graphMaxNodes: 150,
  logLevel: 'warn',
  cookieSecure: false,
  trustProxy: false,
  autoMigrate: false,
  version: '1.0.0',
  webDist: '/tmp/datum-e2e-web',
}
const { app } = await buildApp(config)
await app.listen({ host: config.host, port: config.port })
app.log.warn(`E2E API listening on ${config.port}`)
