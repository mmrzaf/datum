/**
 * Starts Datum against a throwaway database filled with an entirely fictional
 * person, for looking at the interface with realistic data.
 *
 *   pnpm demo            # API on :3002 (sign in with the password below)
 *   VITE_API_TARGET=http://127.0.0.1:3002 pnpm dev:web
 *
 * The database is recreated on every start and is never the one configured
 * in .env. A small scripted model stands in for a real one so capture,
 * clarification and ask all behave without any external service. To use a
 * real OpenAI-compatible model instead, set DEMO_AI_URL, DEMO_AI_MODEL and
 * and optionally DEMO_AI_KEY, DEMO_AI_HEADERS, DEMO_AI_EMBEDDING and
 * DEMO_AI_TIMEOUT_MS.
 */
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

const PASSWORD = 'demo-password-2026'
const adminUrl =
  process.env.DATABASE_ADMIN_URL ?? 'postgres://datum:datum_dev_password@127.0.0.1:55432/postgres'
const databaseName = 'datum_demo'
const databaseUrl = new URL(adminUrl)
databaseUrl.pathname = `/${databaseName}`

const admin = new pg.Client({ connectionString: adminUrl })
await admin.connect()
try {
  const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [databaseName])
  if (exists.rowCount === 0) await admin.query(`CREATE DATABASE ${databaseName}`)
} finally {
  await admin.end()
}
const handle = createDatabase({ connectionString: databaseUrl.toString() })
await resetSchemaForTests(handle.db)
const migration = await migrateToLatest(handle.db)
if (!migration.ok) throw migration.error
await seedCoreOntology(handle)
await handle.close()

const emptyExtraction = {
  summary: '',
  entities: [],
  relations: [],
  claims: [],
  unresolved: [],
  suggestedDefinitions: [],
  clarifications: [],
  warnings: [],
}
const model = http.createServer((request, response) => {
  const send = (body: unknown) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  }
  let raw = ''
  request.setEncoding('utf8')
  request.on('data', (chunk) => {
    raw += chunk
  })
  request.on('end', () => {
    if (request.url?.endsWith('/models')) return send({ data: [{ id: 'demo-model' }] })
    const body = JSON.parse(raw || '{}') as {
      messages?: Array<{ role: string; content: string | null }>
      tools?: unknown[]
      stream?: boolean
    }
    // Words arrive a few at a time, the way a real model writes them.
    const stream = async (delta: { content?: string; tool_calls?: unknown[] }) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const pieces = delta.content?.match(/\S+\s*/g) ?? [null]
      for (const piece of pieces) {
        const part = piece === null ? delta : { content: piece }
        response.write(`data: ${JSON.stringify({ choices: [{ delta: part }] })}\n\n`)
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      response.end('data: [DONE]\n\n')
    }
    if (body.tools?.length) {
      const looked = (body.messages ?? []).some((m) => m.role === 'tool')
      const answer =
        'Priya Nair and Tomás Silva are both connected to Project Kiln. Priya leads design and has two open tasks; Tomás is the contractor handling payments, and the 14 December invoice from Harbor Labs is still unpaid.'
      if (!looked) {
        const question =
          [...(body.messages ?? [])].reverse().find((m) => m.role === 'user')?.content ?? ''
        const call = {
          id: 'call_0',
          type: 'function',
          function: { name: 'knowledge_search', arguments: JSON.stringify({ query: question }) },
        }
        if (body.stream) return stream({ tool_calls: [{ index: 0, ...call }] })
        return send({ choices: [{ message: { content: null, tool_calls: [call] } }] })
      }
      if (body.stream) return stream({ content: answer })
      return send({ choices: [{ message: { content: answer } }] })
    }
    const prompt =
      [...(body.messages ?? [])].reverse().find((m) => m.role === 'user')?.content ?? ''
    if (prompt.includes('Met Priya at the summit')) {
      return send({
        choices: [
          {
            message: {
              content: JSON.stringify({
                ...emptyExtraction,
                summary: 'Met someone called Priya at the summit.',
                clarifications: [
                  {
                    question: 'Is this the same Priya as Priya Nair, or someone new?',
                    rationale: 'Two people with this first name would change where this belongs.',
                    candidates: ['Priya Nair', 'Someone new'],
                  },
                ],
              }),
            },
          },
        ],
      })
    }
    if (prompt.includes('pottery workshop series')) {
      return send({
        choices: [
          {
            message: {
              content: JSON.stringify({
                ...emptyExtraction,
                summary: 'Asked the accountant about an invoice and thought of a workshop series.',
                entities: [
                  {
                    tempId: 'series',
                    label: 'Pottery workshop series',
                    types: ['core.project'],
                    confidence: 0.4,
                  },
                ],
                unresolved: [
                  {
                    mention: "the studio's accountant",
                    reason: 'More than one person could be the accountant.',
                  },
                ],
                suggestedDefinitions: [
                  {
                    key: 'core.workshop',
                    kind: 'entity_type',
                    label: 'Workshop',
                    description: 'A session where people make or learn something together.',
                    parentKeys: ['core.event'],
                    rationale:
                      'Workshops come up repeatedly and are neither projects nor meetings.',
                  },
                ],
              }),
            },
          },
        ],
      })
    }
    send({ choices: [{ message: { content: JSON.stringify(emptyExtraction) } }] })
  })
})
await new Promise<void>((resolve) => model.listen(3211, '127.0.0.1', resolve))

const config: AppConfig = {
  nodeEnv: 'test',
  databaseUrl: databaseUrl.toString(),
  appOrigin: 'http://localhost:5174',
  host: '127.0.0.1',
  port: 3002,
  timezone: 'UTC',
  locale: 'en',
  baseCurrency: 'USD',
  artifactRoot: '/tmp/datum-demo-artifacts',
  ai: {
    provider: 'openai',
    baseUrl: process.env.DEMO_AI_URL ?? 'http://127.0.0.1:3211/v1',
    location: process.env.DEMO_AI_URL?.includes('127.0.0.1') ? 'local' : 'network',
    model: process.env.DEMO_AI_MODEL ?? 'demo-model',
    apiKey: process.env.DEMO_AI_KEY ?? '',
    headers: JSON.parse(process.env.DEMO_AI_HEADERS ?? '{}') as Record<string, string>,
    embeddingModel: process.env.DEMO_AI_EMBEDDING ?? '',
    timeoutMs: Number(process.env.DEMO_AI_TIMEOUT_MS ?? 30_000),
    extractionTemperature: 0.1,
    askMaxSteps: 8,
  },
  maxRequestBytes: 8_388_608,
  queryTimeoutMs: 15_000,
  queryMaxRows: 500,
  graphMaxNodes: 150,
  logLevel: 'warn',
  cookieSecure: false,
  trustProxy: false,
  autoMigrate: false,
  version: 'demo',
  webDist: '/tmp/datum-demo-web',
}
const { app } = await buildApp(config)

const setup = await app.inject({
  method: 'POST',
  url: '/api/setup',
  headers: { origin: config.appOrigin },
  payload: {
    password: PASSWORD,
    displayName: 'Alex Morgan',
    timezone: 'UTC',
    locale: 'en',
    baseCurrency: 'USD',
  },
})
if (setup.statusCode !== 200) throw new Error(`Setup failed: ${setup.body}`)
const cookie = (setup.headers['set-cookie'] as string | string[]).toString().split(';')[0] ?? ''

let counter = 0
async function post<T>(url: string, payload: unknown, headers: Record<string, string> = {}) {
  const result = await app.inject({
    method: 'POST',
    url,
    headers: { cookie, origin: config.appOrigin, ...headers },
    payload: payload as object,
  })
  if (result.statusCode >= 300) throw new Error(`${url} ${result.statusCode}: ${result.body}`)
  return result.json() as T
}
async function run(commands: unknown[]) {
  counter += 1
  return post<{ affectedObjects: Array<{ id: string; label: string }> }>('/api/commands', {
    commands,
    idempotencyKey: `demo-seed-${counter.toString().padStart(4, '0')}`,
  })
}

const day = (offset: number): string => {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() + offset)
  return date.toISOString().slice(0, 10)
}
const text = (value: string) => ({ kind: 'text', value })

const people = [
  ['Priya Nair', 'Product designer at Northwind Studio. Leads the Kiln design work.'],
  ['Tomás Silva', 'Freelance developer and old friend. Handles Kiln payments and hosting.'],
  ['Inês Duarte', 'Alex’s sister. Getting married next spring.'],
  ['Marcus Webb', 'Founder of Harbor Labs. Hired Alex for a research prototype.'],
  ['Elena Rossi', 'Landlord of the Alfama apartment.'],
  ['Dr. Sofia Lindqvist', 'Dentist. Annual check-up each autumn.'],
  ['Kofi Mensah', 'Met at Design Summit. Works on accessible interfaces.'],
] as const
const orgs = [
  ['Northwind Studio', 'Design and engineering studio. Alex’s employer since 2022.'],
  ['Harbor Labs', 'Research startup building ocean sensors.'],
  ['Lumen Credit Union', 'Bank for the apartment deposit and savings.'],
] as const
const places = [
  ['Lisbon', 'Home since 2021.'],
  ['Porto', 'Where Inês and her fiancé live.'],
  ['Café Alvorada', 'Favourite place to write on Thursdays.'],
] as const
const projects = [
  ['Project Kiln', 'A storefront app for small pottery studios. Launch targeted for February.'],
  ['Terrace Renovation', 'Rebuilding the shared terrace with the neighbours.'],
  ['Harbor Prototype', 'Four-week research prototype for Harbor Labs.'],
] as const
const events = [
  ['Design Summit 2026', 'Three days of talks on interface design.'],
  ['Inês’s wedding', 'Planned for 18 April in Porto.'],
] as const
const ideas = [
  ['Offline-first notes widget', 'A tiny widget that captures voice notes without a connection.'],
  ['Pottery glaze database', 'A shared catalogue of glaze recipes for Kiln customers.'],
] as const
const concepts = [
  ['Accessible design', 'Designing interfaces everyone can use.'],
  ['Spaced repetition', 'Learning technique Alex is trying for Portuguese vocabulary.'],
] as const

function entityCommands(rows: ReadonlyArray<readonly [string, string]>, typeKey: string) {
  return rows.map(([label, description]) => ({
    kind: 'createEntity',
    label,
    typeKeys: [typeKey],
    description,
  }))
}

const created = await run([
  ...entityCommands(people, 'core.person'),
  ...entityCommands(orgs, 'core.organization'),
  ...entityCommands(places, 'core.place'),
  ...entityCommands(projects, 'core.project'),
  ...entityCommands(events, 'core.event'),
  ...entityCommands(ideas, 'core.idea'),
  ...entityCommands(concepts, 'core.concept'),
])
const id = (label: string): string => {
  const found = created.affectedObjects.find((object) => object.label === label)
  if (!found) throw new Error(`Missing demo entity ${label}`)
  return found.id
}
const me = (await app.inject({ method: 'GET', url: '/api/session', headers: { cookie } })).json<{
  user: { ownerEntityId: string }
}>().user.ownerEntityId

const interval = (from: string, to?: string) => ({
  kind: 'interval',
  from: { kind: 'date', value: from, precision: from.length === 4 ? 'year' : 'month' },
  ...(to ? { to: { kind: 'date', value: to, precision: to.length === 4 ? 'year' : 'month' } } : {}),
})
const rel = (typeKey: string, roles: Record<string, string>, extra: object = {}) => ({
  kind: 'recordRelation',
  typeKey,
  roles: Object.fromEntries(Object.entries(roles).map(([role, entityId]) => [role, { entityId }])),
  ...extra,
})

await run([
  rel(
    'core.employment',
    { employee: me, employer: id('Northwind Studio') },
    {
      validity: interval('2022-03'),
      properties: [{ propertyKey: 'core.role_title', value: text('Senior interface engineer') }],
    },
  ),
  rel(
    'core.employment',
    { employee: id('Priya Nair'), employer: id('Northwind Studio') },
    {
      validity: interval('2020'),
      properties: [{ propertyKey: 'core.role_title', value: text('Product designer') }],
    },
  ),
  rel('core.residence', { resident: me, place: id('Lisbon') }, { validity: interval('2021-02') }),
  rel('core.residence', { resident: id('Inês Duarte'), place: id('Porto') }),
  rel(
    'core.family',
    { person: me, relative: id('Inês Duarte') },
    {
      properties: [{ propertyKey: 'core.description', value: text('sister') }],
    },
  ),
  rel('core.friendship', { person: me, friend: id('Tomás Silva') }, { validity: interval('2009') }),
  rel('core.knows', { subject: me, contact: id('Priya Nair') }),
  rel('core.knows', { subject: me, contact: id('Marcus Webb') }),
  rel('core.knows', { subject: me, contact: id('Kofi Mensah') }),
  rel(
    'core.involvement',
    { agent: me, subject: id('Project Kiln') },
    {
      properties: [{ propertyKey: 'core.role_title', value: text('Lead engineer') }],
    },
  ),
  rel(
    'core.involvement',
    { agent: id('Priya Nair'), subject: id('Project Kiln') },
    {
      properties: [{ propertyKey: 'core.role_title', value: text('Design lead') }],
    },
  ),
  rel(
    'core.involvement',
    { agent: id('Tomás Silva'), subject: id('Project Kiln') },
    {
      properties: [{ propertyKey: 'core.role_title', value: text('Contractor') }],
    },
  ),
  rel('core.involvement', { agent: me, subject: id('Harbor Prototype') }),
  rel('core.involvement', { agent: id('Marcus Webb'), subject: id('Harbor Prototype') }),
  rel('core.involvement', { agent: me, subject: id('Terrace Renovation') }),
  rel('core.participation', { participant: me, event: id('Design Summit 2026') }),
  rel('core.participation', { participant: id('Kofi Mensah'), event: id('Design Summit 2026') }),
  rel('core.participation', { participant: me, event: id('Inês’s wedding') }),
  rel('core.participation', { participant: id('Inês Duarte'), event: id('Inês’s wedding') }),
  rel('core.location', { subject: id('Inês’s wedding'), place: id('Porto') }),
  rel(
    'core.employment',
    { employee: id('Marcus Webb'), employer: id('Harbor Labs') },
    {
      properties: [{ propertyKey: 'core.role_title', value: text('Founder') }],
    },
  ),
  rel('core.interest', { person: me, topic: id('Accessible design') }),
  rel('core.interest', { person: me, topic: id('Spaced repetition') }),
  rel('core.part_of', { part: id('Pottery glaze database'), whole: id('Project Kiln') }),
  rel('core.about', { subject: id('Offline-first notes widget'), topic: id('Accessible design') }),
])

await run([
  {
    kind: 'recordProperty',
    subjectId: id('Project Kiln'),
    propertyKey: 'core.project_status',
    value: text('active'),
  },
  {
    kind: 'recordProperty',
    subjectId: id('Harbor Prototype'),
    propertyKey: 'core.project_status',
    value: text('active'),
  },
  {
    kind: 'recordProperty',
    subjectId: id('Terrace Renovation'),
    propertyKey: 'core.project_status',
    value: text('paused'),
  },
  {
    kind: 'recordProperty',
    subjectId: id('Design Summit 2026'),
    propertyKey: 'core.occurred_at',
    value: { kind: 'date', value: '2026-10-08', precision: 'day' },
  },
  {
    kind: 'recordProperty',
    subjectId: id('Inês’s wedding'),
    propertyKey: 'core.occurred_at',
    value: { kind: 'date', value: '2027-04-18', precision: 'day' },
  },
  {
    kind: 'recordProperty',
    subjectId: id('Kofi Mensah'),
    propertyKey: 'core.email',
    value: text('kofi@example.org'),
  },
  {
    kind: 'recordProperty',
    subjectId: id('Elena Rossi'),
    propertyKey: 'core.phone',
    value: text('+351 210 000 000'),
  },
])

const tasks: Array<[string, number]> = [
  ['Send Priya the Kiln onboarding copy', -2],
  ['Renew passport', 9],
  ['Book dentist follow-up', 3],
  ['Review Harbor prototype scope', 0],
  ['Order glaze samples for the demo', 14],
  ['Write the terrace budget summary', 21],
]
for (const [label, due] of tasks) await run([{ kind: 'createTask', label, due: day(due) }])

await run([
  rel(
    'core.commitment',
    { committer: me, beneficiary: id('Priya Nair') },
    {
      properties: [
        { propertyKey: 'core.action', value: text('Share the checkout flow prototype') },
        { propertyKey: 'core.due', value: { kind: 'date', value: day(1), precision: 'day' } },
      ],
    },
  ),
  rel(
    'core.commitment',
    { committer: me, beneficiary: id('Inês Duarte') },
    {
      properties: [
        { propertyKey: 'core.action', value: text('Help choose the wedding photographer') },
        { propertyKey: 'core.due', value: { kind: 'date', value: day(12), precision: 'day' } },
      ],
    },
  ),
  rel(
    'core.commitment',
    { committer: me, beneficiary: id('Kofi Mensah') },
    {
      properties: [
        { propertyKey: 'core.action', value: text('Send the accessibility checklist') },
        { propertyKey: 'core.due', value: { kind: 'date', value: day(-5), precision: 'day' } },
      ],
    },
  ),
  rel(
    'core.obligation',
    { debtor: me, creditor: id('Elena Rossi') },
    {
      properties: [
        {
          propertyKey: 'core.amount',
          value: { kind: 'money', amount: '1250.00', currency: 'USD' },
        },
        { propertyKey: 'core.due', value: { kind: 'date', value: day(5), precision: 'day' } },
        { propertyKey: 'core.description', value: text('December rent') },
      ],
    },
  ),
  rel(
    'core.obligation',
    { debtor: id('Harbor Labs'), creditor: me },
    {
      properties: [
        {
          propertyKey: 'core.amount',
          value: { kind: 'money', amount: '4800.00', currency: 'USD' },
        },
        { propertyKey: 'core.due', value: { kind: 'date', value: day(8), precision: 'day' } },
        { propertyKey: 'core.description', value: text('Prototype invoice') },
      ],
    },
  ),
])

const captures: Array<[string, number, string]> = [
  [
    'Kiln standup',
    -9,
    'Standup with Priya and Tomás. The checkout flow needs one fewer step. Priya will redo the cart screen, Tomás is moving hosting to the new plan before the end of the month.',
  ],
  [
    'Accessibility idea',
    -8,
    'Idea: an offline-first notes widget that captures voice notes without a connection. Kofi mentioned the same pain at the summit. Worth a weekend prototype.',
  ],
  [
    'Wedding planning',
    -6,
    'Called Inês. The wedding is on 18 April in Porto. She asked me to help choose the photographer and I said I would shortlist three by the middle of the month.',
  ],
  [
    'Harbor call',
    -4,
    'Marcus from Harbor Labs wants a four-week prototype. Fixed fee of 4800, invoice due in about a week. Scope still vague; need to confirm what “sensor dashboard” includes.',
  ],
  [
    'Terrace',
    -3,
    'The neighbours disagree about the terrace budget. Pausing the renovation until everyone has seen the numbers.',
  ],
  [
    'Learned',
    -1,
    'Learned that spaced repetition works better with five-minute sessions than one long block. Trying it for Portuguese vocabulary.',
  ],
]
const history = new pg.Client({ connectionString: databaseUrl.toString() })
await history.connect()
for (const [title, ago, body] of captures) {
  const saved = await post<{ sourceId: string }>(
    '/api/captures',
    { text: body, title, interpret: false },
    { 'idempotency-key': `demo-capture-${title}`.padEnd(12, '-') },
  )
  await history.query(
    `UPDATE sources SET created_at = now() + ($2 || ' days')::interval WHERE id = $1`,
    [saved.sourceId, String(ago)],
  )
}
await history.end()

await post(
  '/api/captures',
  {
    text: 'Met Priya at the summit coffee break. Is that the same Priya from the studio? She mentioned a new component library.',
    title: 'Summit coffee',
    interpret: true,
  },
  { 'idempotency-key': 'demo-capture-priya-clarify' },
)

await post(
  '/api/captures',
  {
    text: "Asked the studio's accountant about the invoice. Thinking about starting a pottery workshop series next spring.",
    title: 'Studio errands',
    interpret: true,
  },
  { 'idempotency-key': 'demo-capture-workshop' },
)

// A longer narrative, read in the background like any other import.
const narrative = Array.from(
  { length: 80 },
  (_, i) =>
    `In 2019 I spent part of the year in Porto, where I started sketching what became Project Kiln. Entry ${i + 1}: sessions with Tomás about the first storefront prototype, ideas for the glaze catalogue, and long walks along the river.`,
).join('\n\n')
await post(
  '/api/captures',
  { text: narrative, title: 'Notes from the first Kiln year', interpret: false },
  {
    'idempotency-key': 'demo-narrative-0001',
  },
)

await app.listen({ host: config.host, port: config.port })
console.log(`Demo API on http://127.0.0.1:${config.port}  password: ${PASSWORD}`)
