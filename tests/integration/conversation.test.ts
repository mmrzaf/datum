import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  captureSource,
  financialSummary,
  getObjectDetail,
  runCommands,
  SITTING_GAP_MS,
} from '@datum/application'
import {
  type ConversationEvent,
  type ConversationMessage,
  type ConversationPage,
  todayIsoDate,
} from '@datum/contracts'
import { migrateToLatest, resetSchemaForTests, seedCoreOntology } from '@datum/database'
import {
  type AiProvider,
  buildBriefing,
  type ChatRequest,
  type ChatResponse,
  converse,
  mentionsFor,
  type TurnEvent,
  type TurnResult,
} from '@datum/intelligence'
import { refreshSearchDocuments } from '@datum/query'
import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { type BuiltApp, buildApp } from '../../apps/server/src/app'
import type { AppConfig } from '../../apps/server/src/config'
import { ownerContext, recoverInterruptedWork } from '../../apps/server/src/service-jobs'
import { resetWorld, resetWorldInPlace, TEST_DATABASE_URL, type TestWorld } from '../helpers/testdb'

const said = (content: string): ChatResponse => ({ content, toolCalls: [] })
const calls = (name: string, input: unknown): ChatResponse => ({
  content: '',
  toolCalls: [
    {
      id: `call-${name}`,
      type: 'function',
      function: { name, arguments: JSON.stringify(input) },
    },
  ],
})

/** A model that answers from `reply`, and records everything it was asked. */
function scripted(
  reply: (request: ChatRequest, index: number) => ChatResponse | Promise<ChatResponse>,
): AiProvider & { seen: ChatRequest[] } {
  const seen: ChatRequest[] = []
  return {
    seen,
    name: 'fake',
    model: 'fake-model',
    embeddingModel: null,
    async chat(request) {
      seen.push({ ...request, messages: [...request.messages] })
      return reply(request, seen.length - 1)
    },
    embed: async () => [],
    probe: async () => true,
  }
}

async function run(
  turn: AsyncGenerator<TurnEvent, TurnResult>,
): Promise<{ events: TurnEvent[]; result: TurnResult }> {
  const events: TurnEvent[] = []
  for (;;) {
    const next = await turn.next()
    if (next.done) return { events, result: next.value }
    events.push(next.value)
  }
}

const message = (role: 'owner' | 'datum', content: string, details = {}) => ({
  id: crypto.randomUUID(),
  seq: '1',
  role,
  content,
  state: 'complete' as const,
  replyTo: null,
  keeping: role === 'owner' ? ('kept' as const) : null,
  sourceId: null,
  aboutId: null,
  details,
  createdAt: new Date(),
})

const hooks = {
  afterWrite: async () => undefined,
  readAgain: async () => undefined,
  revise: async () => undefined,
}

describe('a reply', () => {
  let world: TestWorld
  beforeAll(async () => {
    world = await resetWorld()
  })
  beforeEach(async () => {
    world = await resetWorldInPlace(world.handle)
  })
  afterAll(async () => {
    await world.handle.close()
  })

  it('answers from the briefing in one request', async () => {
    const provider = scripted(() => said('That sounds rough.'))
    const { result } = await run(
      converse(world.context, provider, { text: 'Rough day.', history: [] }, { hooks }),
    )
    expect(result).toMatchObject({ state: 'complete', text: 'That sounds rough.' })
    expect(provider.seen).toHaveLength(1)
    const last = provider.seen[0]?.messages.at(-1)
    expect(last?.role).toBe('user')
    expect(last?.content).toContain('NOW\n')
    expect(last?.content).toMatch(/Rough day\.$/)
  })

  it('says outright who pays whom, so a model cannot turn it round', async () => {
    const today = todayIsoDate(world.context.timezone)
    const made = await runCommands(world.context, {
      idempotencyKey: 'briefing-people',
      commands: [
        { kind: 'createEntity', label: 'Tilda Marsh', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Orchid Studio', typeKeys: ['core.organization'] },
      ],
    })
    const id = (label: string) =>
      made.affectedObjects.find((object) => object.label === label)?.id ?? ''
    const owes = (debtor: string, creditor: string, amount: string) => ({
      kind: 'recordRelation' as const,
      typeKey: 'core.obligation',
      roles: { debtor: { entityId: debtor }, creditor: { entityId: creditor } },
      properties: [
        {
          propertyKey: 'core.amount',
          value: { kind: 'money' as const, amount, currency: 'EUR' },
        },
        {
          propertyKey: 'core.due',
          value: { kind: 'date' as const, value: today, precision: 'day' as const },
        },
      ],
      basis: 'stated' as const,
      status: 'accepted' as const,
      modality: 'actual' as const,
      polarity: 'positive' as const,
    })
    await runCommands(world.context, {
      idempotencyKey: 'briefing-money',
      commands: [
        owes(world.ownerId, id('Tilda Marsh'), '900'),
        owes(id('Orchid Studio'), world.ownerId, '450'),
      ],
    })
    const briefing = await buildBriefing(world.context, null, { about: 'money', now: new Date() })
    expect(briefing.text).toMatch(/\(today\): they must PAY Tilda Marsh \[\[[^\]]+\]\]: €900/)
    expect(briefing.text).toMatch(
      /\(today\): they will RECEIVE from Orchid Studio \[\[[^\]]+\]\]: €450/,
    )
    const debt = await buildBriefing(world.context, null, { about: 'Tilda Marsh', now: new Date() })
    expect(debt.text).toContain('money: the owner came to owe Tilda Marsh €900: €900 still to pay')
    expect(debt.text).not.toContain('obligation:')
  })

  it('has their whole working life in mind, and who else someone nameless could be', async () => {
    const made = await runCommands(world.context, {
      idempotencyKey: 'briefing-life',
      commands: [
        { kind: 'createEntity', label: 'Quill Press', typeKeys: ['core.organization'] },
        { kind: 'createEntity', label: 'Harrow Mill', typeKeys: ['core.organization'] },
        { kind: 'createEntity', label: 'Tilda Marsh', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: "Oskar's cousin", typeKeys: ['core.person'] },
      ],
    })
    const id = (label: string) =>
      made.affectedObjects.find((object) => object.label === label)?.id ?? ''
    // A note that only describes someone leaves them without a name.
    await sql`UPDATE identity_aliases SET kind = 'description' WHERE entity_id = ${id("Oskar's cousin")}`.execute(
      world.context.db,
    )
    const year = (value: string) => ({ kind: 'date' as const, value, precision: 'year' as const })
    const works = (
      employee: string,
      employer: string,
      title: string,
      from?: string,
      to?: string,
    ) => ({
      kind: 'recordRelation' as const,
      typeKey: 'core.employment',
      roles: { employee: { entityId: employee }, employer: { entityId: id(employer) } },
      properties: [
        { propertyKey: 'core.role_title', value: { kind: 'text' as const, value: title } },
      ],
      basis: 'stated' as const,
      status: 'accepted' as const,
      modality: 'actual' as const,
      validity: {
        kind: 'interval' as const,
        ...(from ? { from: year(from) } : {}),
        ...(to ? { to: year(to) } : {}),
      },
    })
    await runCommands(world.context, {
      idempotencyKey: 'briefing-life-jobs',
      commands: [
        works(world.ownerId, 'Harrow Mill', 'miller', '2019'),
        works(world.ownerId, 'Quill Press', 'typesetter', '2011', '2013'),
        works(world.ownerId, 'Quill Press', 'typesetter', '2015', '2016'),
        works(id("Oskar's cousin"), 'Quill Press', 'runs the bindery', '2015'),
        works(id('Tilda Marsh'), 'Quill Press', 'head of the bindery', '2015'),
      ],
    })
    const briefing = await buildBriefing(world.context, null, {
      about: "Who is Oskar's cousin?",
      now: new Date(),
    })
    const life = briefing.text.split('PAST AND PRESENT\n')[1]?.split('\n\n')[0]?.split('\n')
    expect(life).toHaveLength(2)
    expect(life?.[0]).toMatch(
      /Quill Press .*“typesetter” \(from 2011 to 2013, and again from 2015 to 2016; OVER\)/,
    )
    expect(life?.[1]).toMatch(/Harrow Mill .*“miller” \(since 2019\)/)
    expect(briefing.text).toMatch(/Oskar's cousin \[\[[^\]]+\]\], person, no name known/)
    expect(briefing.text).toMatch(/others there: .*Tilda Marsh .*“head of the bindery”/)
    expect(briefing.objectIds).toContain(id('Tilda Marsh'))
  })

  it('finds the older note that answers, by any telling word in common', async () => {
    const notes = [
      'Per told me he is staying at Harrow Mill at least until 2033.',
      'The lemon tree has new leaves.',
    ]
    for (const text of notes) {
      await captureSource(world.context, {
        text,
        sourceKind: 'capture',
        interpret: false,
        recordedAt: '2025-07-01T10:00:00.000Z',
        idempotencyKey: `older-${text.length}`,
      })
    }
    await refreshSearchDocuments(world.context.db)
    const briefing = await buildBriefing(world.context, null, {
      about: 'Is Per leaving Harrow Mill?',
      now: new Date('2026-02-01T10:00:00.000Z'),
    })
    expect(briefing.text).toMatch(/EARLIER NOTES THAT MAY BEAR ON IT\n.*until 2033/)
    expect(briefing.text).not.toContain('lemon tree')
  })

  it('links a first name to its person, and never a word of a task', async () => {
    const made = await runCommands(world.context, {
      idempotencyKey: 'mention-items',
      commands: [
        { kind: 'createEntity', label: 'Tilda Marsh', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Review the lease', typeKeys: ['core.task'] },
      ],
    })
    const text = 'Tilda is free on Friday, so review it before then.'
    const ids = new Set(made.affectedObjects.map((object) => object.id))
    const tilda = made.affectedObjects.find((object) => object.label === 'Tilda Marsh')?.id
    expect(await mentionsFor(world.context, text, ids)).toEqual([{ id: tilda, start: 0, end: 5 }])
  })

  it('settles only what the owner was shown, and never after reading a note', async () => {
    const shown = crypto.randomUUID()
    const outcome = async (
      script: ChatResponse[],
      history: ReturnType<typeof message>[],
    ): Promise<string> => {
      const provider = scripted((_, index) => script[index] ?? said('Done.'))
      await run(converse(world.context, provider, { text: 'Accept it', history }, { hooks }))
      return String(provider.seen.at(-1)?.messages.at(-1)?.content)
    }
    const offered = [message('datum', 'Is this right?', { offered: [shown] })]
    expect(await outcome([calls('accept', { findingId: crypto.randomUUID() })], offered)).toMatch(
      /not been shown/,
    )
    expect(
      await outcome(
        [calls('knowledge_search', { query: 'Ravi' }), calls('accept', { findingId: shown })],
        offered,
      ),
    ).toMatch(/nothing can be settled/)
    // Shown and unread, it reaches the finding itself, which does not exist here.
    expect(await outcome([calls('accept', { findingId: shown })], offered)).not.toMatch(
      /not been shown|nothing can be settled/,
    )
    // With nothing shown, the action is not even there to call.
    expect(await outcome([calls('accept', { findingId: shown })], [])).toMatch(/Unknown tool/)
  })

  it('reads no note while something can be settled', async () => {
    const provider = scripted(() => said('Which one?'))
    const history = [message('datum', 'Is this right?', { offered: [crypto.randomUUID()] })]
    await run(converse(world.context, provider, { text: 'Hm', history }, { hooks }))
    const briefed = String(provider.seen[0]?.messages.at(-1)?.content)
    expect(briefed).toContain('NOW\n')
    expect(briefed).not.toContain('DUE')
  })

  it('offers a client that may not settle nothing but lookups', async () => {
    const provider = scripted(() => said('Hello.'))
    await run(converse(world.context, provider, { text: 'Hi', history: [] }))
    const names = provider.seen[0]?.tools?.map((tool) => tool.function.name) ?? []
    expect(names).toContain('knowledge_search')
    expect(names).not.toContain('waiting')
  })

  it('reports a failure in plain words and keeps what was written', async () => {
    const provider = scripted(() => {
      throw Object.assign(new Error('socket hang up'), { code: 'AI_UNAVAILABLE' })
    })
    const { result } = await run(
      converse(world.context, provider, { text: 'Hi', history: [] }, { hooks }),
    )
    expect(result.state).toBe('failed')
    expect(result.details.error).toMatch(/can’t be reached/)
    expect(result.details.error).not.toMatch(/socket/)
  })
})

describe('the conversation', () => {
  let built: BuiltApp
  let cookie = ''
  const origin = 'http://127.0.0.1:3000'
  const headers = () => ({ origin, cookie })

  beforeAll(async () => {
    const { handle } = await resetWorld()
    await resetSchemaForTests(handle.db)
    const migration = await migrateToLatest(handle.db)
    if (!migration.ok) throw migration.error
    await seedCoreOntology(handle)
    await handle.close()
    const artifactRoot = await mkdtemp(path.join(tmpdir(), 'datum-conversation-test-'))
    const config: AppConfig = {
      nodeEnv: 'test',
      databaseUrl: TEST_DATABASE_URL,
      appOrigin: origin,
      host: '127.0.0.1',
      port: 3101,
      timezone: 'UTC',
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
        conversationMaxSteps: 8,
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
    const setup = await built.app.inject({
      method: 'POST',
      url: '/api/setup',
      headers: { origin },
      payload: {
        password: 'test-password-long',
        displayName: 'Test Owner',
        timezone: 'UTC',
        locale: 'en',
        baseCurrency: 'EUR',
      },
    })
    expect(setup.statusCode).toBe(200)
    cookie = String(setup.headers['set-cookie']).split(';')[0] ?? ''
  })
  beforeEach(async () => {
    await idle()
    built.services.provider = null
    await sql`DELETE FROM conversation_messages`.execute(built.services.database.db)
  })
  afterAll(async () => {
    await built.app.close()
  })

  /** Waits until every queued job has run. */
  async function idle(): Promise<void> {
    await expect
      .poll(
        async () =>
          (
            await sql<{ count: string }>`
              SELECT count(*)::text AS count FROM jobs WHERE status IN ('queued', 'running')
            `.execute(built.services.database.db)
          ).rows[0]?.count,
        { timeout: 15_000, interval: 50 },
      )
      .toBe('0')
  }

  async function say(payload: Record<string, unknown>): Promise<ConversationEvent[]> {
    const response = await built.app.inject({
      method: 'POST',
      url: '/api/conversation/messages',
      headers: headers(),
      payload,
    })
    expect(response.statusCode, response.body).toBe(200)
    return response.body
      .split('\n\n')
      .filter(Boolean)
      .map((frame) => JSON.parse(frame.slice('data: '.length)) as ConversationEvent)
  }

  async function page(): Promise<ConversationMessage[]> {
    const response = await built.app.inject({
      method: 'GET',
      url: '/api/conversation',
      headers: headers(),
    })
    return response.json<ConversationPage>().messages
  }

  const post = (url: string, payload: Record<string, unknown> = {}) =>
    built.app.inject({ method: 'POST', url, headers: headers(), payload })

  /** Replies, decides what to keep and reads notes; each part as the test wants it. */
  function model(options: {
    reply?: string
    keep?: (text: string) => boolean
    read?: (text: string) => Record<string, unknown>
  }): AiProvider & { seen: ChatRequest[] } {
    return scripted((request) => {
      const system = String(request.messages[0]?.content)
      const input = String(request.messages.at(-1)?.content)
      if (request.responseFormat !== 'json') return said(options.reply ?? 'I see.')
      if (system.includes('keep = true')) {
        return said(JSON.stringify({ keep: options.keep?.(input) ?? true }))
      }
      if (system.includes('Themes:')) return said(JSON.stringify({ lines: [] }))
      return said(JSON.stringify({ summary: '', entities: [], ...options.read?.(input) }))
    })
  }

  it('keeps every word as a note when no model is there', async () => {
    const events = await say({ text: 'I planted the quince tree today.' })
    expect(events.map((event) => event.type)).toEqual(['said', 'reply'])
    expect(events.at(-1)).toEqual({ type: 'reply', message: null })
    const [mine] = await page()
    expect(mine).toMatchObject({ role: 'owner', note: { keeping: 'kept' } })
    const source = await built.services.database.db
      .selectFrom('source_revisions')
      .select('content_text')
      .where('source_id', '=', mine?.note?.entry?.source.id ?? '')
      .executeTakeFirstOrThrow()
    expect(source.content_text).toBe('I planted the quince tree today.')
  })

  it('keeps what tells something, word for word, and lets a question pass', async () => {
    built.services.provider = model({ keep: (text) => !text.includes('?') })
    await say({ text: 'I quit the choir. Felt good.' })
    await say({ text: 'What did I say about the choir?' })
    await idle()
    const owner = (await page()).filter((item) => item.role === 'owner')
    expect(owner.map((item) => item.note?.keeping)).toEqual(['kept', 'passing'])
    expect(owner[0]?.note?.entry?.source.excerpt).toBe('I quit the choir. Felt good.')
  })

  it('keeps talk while the model is out and reads it by itself once it is back', async () => {
    let out = true
    built.services.provider = scripted((request) => {
      if (out) throw Object.assign(new Error('429: {"limit":"weekly"}'), { code: 'AI_LIMIT' })
      if (request.responseFormat !== 'json') return said('Mm.')
      return said(JSON.stringify({ keep: true, summary: '', entities: [] }))
    })
    const events = await say({ text: 'The kiln arrived today.' })
    const reply = events.find((event) => event.type === 'reply')
    expect(reply?.type === 'reply' && reply.message?.error).toMatch(/allowance.*safe/)
    const note = async () =>
      (await page()).find((item) => item.text === 'The kiln arrived today.')?.note
    // It is a note at once, to be found by its words; only reading it waits.
    await expect.poll(note, { timeout: 10_000 }).toMatchObject({
      keeping: 'kept',
      entry: { state: 'waiting', attempt: { status: 'pending' } },
    })
    out = false
    await say({ text: 'Are you back?' })
    await idle()
    expect(await note()).toMatchObject({ entry: { attempt: { status: 'completed' } } })
  })

  it('reads a note in the light of what was said before it, never as evidence', async () => {
    const provider = model({ reply: 'How is Bram doing?' })
    built.services.provider = provider
    await say({ text: 'I ran into Bram at the market.' })
    await say({ text: 'He is moving to Ghent.' })
    await idle()
    const reading = provider.seen
      .filter((request) => request.responseFormat === 'json')
      .map((request) => String(request.messages.at(-1)?.content))
      .find((text) => text.includes('He is moving to Ghent.') && text.includes('THE CONVERSATION'))
    expect(reading).toMatch(/Owner: I ran into Bram at the market\./)
    expect(reading).toMatch(/Datum: How is Bram doing\?/)
    const notes = await built.services.database.db
      .selectFrom('source_revisions')
      .select('content_text')
      .execute()
    expect(notes.some((note) => note.content_text?.includes('How is Bram'))).toBe(false)
  })

  it('lets a note go but not the words, and removes both when asked', async () => {
    built.services.provider = model({})
    await say({ text: 'The attic smells of apples.' })
    await idle()
    const mine = (await page()).find((item) => item.role === 'owner')
    const sourceId = mine?.note?.entry?.source.id ?? ''
    const kept = async () =>
      (
        await built.services.database.db
          .selectFrom('sources')
          .select('id')
          .where('id', '=', sourceId)
          .execute()
      ).length
    expect(await kept()).toBe(1)
    const passed = await post(`/api/conversation/messages/${mine?.id}/keep`, { keep: false })
    expect(passed.json()).toMatchObject({ note: { keeping: 'passing', entry: null } })
    expect(await kept()).toBe(0)
    expect(await page()).toHaveLength(2)
    // Changing one's mind makes it a note again.
    const again = await post(`/api/conversation/messages/${mine?.id}/keep`, { keep: true })
    expect(again.json()).toMatchObject({ note: { keeping: 'kept' } })
    await idle()
    const removed = await built.app.inject({
      method: 'DELETE',
      url: `/api/conversation/messages/${mine?.id}`,
      headers: headers(),
    })
    expect(removed.statusCode).toBe(200)
    expect(await page()).toHaveLength(0)
  })

  it('stops a reply on request and answers one thing at a time', async () => {
    let release: () => void = () => undefined
    built.services.provider = scripted(async (request) => {
      if (request.responseFormat === 'json') return said('{"keep": false}')
      await new Promise<void>((resolve) => {
        release = resolve
        request.signal?.addEventListener('abort', () => resolve())
      })
      if (request.signal?.aborted) throw new Error('aborted')
      return said('Late.')
    })
    const first = say({ text: 'Hold on' })
    await expect.poll(async () => (await page()).length).toBe(2)
    const second = await post('/api/conversation/messages', { text: 'Me too' })
    expect(second.statusCode).toBe(409)
    const [mine] = await page()
    expect((await post('/api/conversation/stop', { messageId: mine?.id })).json()).toEqual({
      stopped: true,
    })
    release()
    expect((await first).at(-1)).toMatchObject({ type: 'reply', message: { state: 'stopped' } })
    // The refused message was not stored: nothing sits there unanswered.
    expect(await page()).toHaveLength(2)
  })

  it('closes what a restart cut off and still decides what to keep', async () => {
    const db = built.services.database.db
    const cut = await sql<{ id: string }>`
      INSERT INTO conversation_messages (role, content, keeping)
      VALUES ('owner', 'My sister called from Lund.', 'deciding') RETURNING id
    `.execute(db)
    await sql`
      INSERT INTO conversation_messages (role, content, state, reply_to)
      VALUES ('datum', '', 'writing', ${cut.rows[0]?.id})
    `.execute(db)
    await recoverInterruptedWork(built.services)
    const [mine, reply] = await page()
    expect(reply).toMatchObject({ state: 'failed', error: expect.stringMatching(/restarted/) })
    expect(mine?.note?.keeping).toBe('kept')
  })

  it('speaks first after a while away, once, and holds its tongue otherwise', async () => {
    const provider = model({ reply: 'Did the piano arrive?' })
    built.services.provider = provider
    const opening = async () =>
      (await post('/api/conversation/open')).json<{ message: ConversationMessage | null }>().message
    await say({ text: 'The piano comes tomorrow.' })
    await idle()
    expect(await opening()).toBeNull()
    await sql`
      UPDATE conversation_messages SET created_at = now() - ${`${SITTING_GAP_MS + 60_000} milliseconds`}::interval
    `.execute(built.services.database.db)
    expect(await opening()).toMatchObject({ opening: true, text: 'Did the piano arrive?' })
    expect(await opening()).toBeNull()
    expect(await page()).toHaveLength(3)
  })

  it('keeps the owner’s words when a correction could not be used', async () => {
    built.services.provider = model({ keep: () => false })
    await say({ text: 'No, it is Thursday.' })
    await idle()
    const mine = (await page()).find((item) => item.role === 'owner')
    expect(mine?.note?.keeping).toBe('passing')
    await built.services.jobs.enqueue({
      kind: 'finding.revise',
      dedupeKey: 'revise:missing',
      payload: { proposalId: crypto.randomUUID(), instruction: 'Thursday', messageId: mine?.id },
      maxAttempts: 1,
    })
    await idle()
    await expect
      .poll(async () => (await page()).find((item) => item.role === 'owner')?.note?.keeping)
      .toBe('kept')
  })

  it('writes a portrait only in the owner’s words and never a rejected line again', async () => {
    const context = await ownerContext(built.services)
    let offered = [
      { theme: 'mind', text: 'You are unsure about moving.', note: 'unsure about moving' },
      { theme: 'self', text: 'You are a natural leader.', note: 'a born leader' },
    ]
    built.services.provider = scripted((request) => {
      const system = String(request.messages[0]?.content)
      const input = String(request.messages.at(-1)?.content)
      if (request.responseFormat !== 'json') return said('Mm.')
      if (system.includes('Themes:')) {
        const note = Number(input.match(/note (\d+), [^\n]+\nI am unsure about moving/)?.[1] ?? 1)
        return said(
          JSON.stringify({
            lines: offered.map((line) => ({
              theme: line.theme,
              text: line.text,
              evidence: [{ note, quote: line.note }],
            })),
          }),
        )
      }
      return said(JSON.stringify({ keep: true, summary: '', entities: [] }))
    })
    const portrait = async () =>
      (await built.app.inject({ method: 'GET', url: '/api/portrait', headers: headers() })).json<{
        lines: Array<{ id: string; text: string }>
      }>()
    await say({ text: 'I am unsure about moving again.' })
    await idle()
    await post('/api/portrait/refresh')
    await idle()
    const { lines } = await portrait()
    expect(lines.map((line) => line.text)).toEqual(['You are unsure about moving.'])
    expect((await post(`/api/portrait/lines/${lines[0]?.id}/reject`)).statusCode).toBe(200)
    offered = offered.slice(0, 1)
    await say({ text: 'I am unsure about moving, still.' })
    await idle()
    await post('/api/portrait/refresh')
    await idle()
    expect((await portrait()).lines).toEqual([])
    expect(context.ownerEntityId).toBeTruthy()
  })

  it('remembers what was told in passing, and puts it right when told so', async () => {
    const ids = new Map<string, string>()
    const evidence = (quote: string) => [{ quote, relation: 'supports' }]
    const fall = (label: string) => ({ tempId: 'fall', label, types: ['core.event'] })
    const day = (value: string) => ({ kind: 'date', value, precision: 'day' })
    const readings: Array<[string, () => object]> = [
      [
        'Bea slipped in the hallway',
        () => ({
          entities: [
            { tempId: 'bea', label: 'Bea', types: ['core.person'] },
            // Not a name but a description, in other words than the note.
            { ...fall("Bea's slip in the hallway"), labelKind: 'description' },
          ],
          relations: [
            {
              type: 'core.participation',
              roles: {
                participant: { kind: 'temp', id: 'bea' },
                event: { kind: 'temp', id: 'fall' },
              },
              basis: 'stated',
              evidence: evidence('Bea slipped in the hallway'),
            },
          ],
          claims: [
            {
              subject: { kind: 'temp', id: 'fall' },
              property: 'core.occurred_at',
              value: day('2025-03-04'),
              basis: 'stated',
              evidence: evidence('Bea slipped in the hallway'),
            },
          ],
        }),
      ],
      [
        'I borrowed 80',
        () => ({
          entities: [{ tempId: 'bea', label: 'Bea', types: [], existingId: ids.get('Bea') }],
          relations: [
            {
              type: 'core.obligation',
              roles: { debtor: { kind: 'me' }, creditor: { kind: 'temp', id: 'bea' } },
              properties: [
                {
                  property: 'core.amount',
                  value: { kind: 'money', amount: '80', currency: 'EUR' },
                },
                {
                  property: 'core.description',
                  value: { kind: 'text', value: 'To give back in the week of 10 March 2025.' },
                },
              ],
              basis: 'stated',
              evidence: evidence('I borrowed 80 from Bea'),
            },
          ],
        }),
      ],
      [
        'Marn. Bea Marn',
        () => ({
          entities: [
            {
              tempId: 'bea',
              label: 'Bea Marn',
              types: [],
              existingId: ids.get('Bea'),
              identityEvidence: 'Bea Marn',
            },
          ],
        }),
      ],
      [
        'it was monday',
        () => ({
          entities: [
            {
              ...fall("Bea's slip in the hallway"),
              types: [],
              existingId: ids.get("Bea's slip in the hallway"),
              identityEvidence: 'she slipped',
            },
          ],
          claims: [
            {
              subject: { kind: 'temp', id: 'fall' },
              property: 'core.occurred_at',
              // The Monday before the message, not the one next to the day on record.
              value: day('2025-03-10'),
              corrects: true,
              basis: 'stated',
              evidence: evidence('it was monday'),
            },
          ],
        }),
      ],
    ]
    built.services.provider = scripted((request) => {
      if (request.responseFormat !== 'json') return said('Mm.')
      const input = String(request.messages.at(-1)?.content).split('THE CONVERSATION')[0] ?? ''
      const reading = readings.find(([start]) => input.includes(start))?.[1]()
      return said(JSON.stringify({ keep: true, summary: 'A note.', entities: [], ...reading }))
    })
    const { db } = built.services.database
    const tell = async (text: string) => {
      await say({ text })
      await idle()
      for (const row of await db
        .selectFrom('identity_aliases')
        .select(['entity_id', 'label'])
        .execute()) {
        ids.set(row.label, row.entity_id)
      }
    }
    await tell('Bea slipped in the hallway this morning.')
    expect(ids.has("Bea's slip in the hallway")).toBe(true)
    await tell('I borrowed 80 from Bea, have to give it back next week.')
    await tell("What's Bea's surname?")
    await tell('Marn. Bea Marn.')
    await tell('Wait, it was monday that she slipped, not tuesday.')
    const context = await ownerContext(built.services)
    expect((await financialSummary(context)).rows).toMatchObject([
      { principal: '80', creditor: { label: 'Bea Marn' } },
    ])
    const slip = await getObjectDetail(context, ids.get("Bea's slip in the hallway") ?? '')
    const dates = slip?.properties.filter((item) => item.propertyKey === 'core.occurred_at')
    expect(dates?.map((item) => 'value' in item.value && item.value.value)).toEqual(['2025-03-03'])
  })

  it('takes the next message for the answer to what it could not tell, and reads again', async () => {
    const seen: string[] = []
    built.services.provider = scripted((request) => {
      if (request.responseFormat !== 'json') return said('Mm.')
      const input = String(request.messages.at(-1)?.content)
      if (!input.includes('ORIGINAL CAPTURE'))
        return said(JSON.stringify({ keep: true, lines: [] }))
      seen.push(input)
      const capture = input.split('---')[1] ?? ''
      const open = input.match(/QUESTIONS STILL OPEN[^\n]*\n- ([0-9a-f-]{36}):/)?.[1]
      const reading = capture.includes('the tuner')
        ? { answers: open ? [open] : [] }
        : input.includes('WHAT THE OWNER ANSWERED')
          ? { entities: [{ tempId: 'i', label: 'Ivo', types: ['core.person'] }] }
          : { clarifications: [{ question: 'Which Ivo can come?', candidates: [] }] }
      return said(JSON.stringify({ summary: 'A note.', entities: [], ...reading }))
    })
    const { db } = built.services.database
    await say({ text: 'Ivo can come on Friday.' })
    await idle()
    await say({ text: 'I mean the tuner.' })
    await idle()
    const question = await db
      .selectFrom('clarifications')
      .select(['status', 'answer'])
      .where('question', '=', 'Which Ivo can come?')
      .execute()
    expect(question).toEqual([{ status: 'answered', answer: 'I mean the tuner.' }])
    expect(seen.at(-1)).toContain('Which Ivo can come? — I mean the tuner.')
    const learned = await db
      .selectFrom('identity_aliases')
      .select('label')
      .where('label', '=', 'Ivo')
      .execute()
    expect(learned).toHaveLength(1)
  })

  it('learns the name of someone it knew only by a description', async () => {
    let known = ''
    const reading = (entity: object) =>
      JSON.stringify({ keep: true, summary: 'A note.', entities: [{ tempId: 'n', ...entity }] })
    built.services.provider = scripted((request) => {
      if (request.responseFormat !== 'json') return said('Mm.')
      const input = String(request.messages.at(-1)?.content)
      if (input.includes('The potter is called')) {
        return said(
          reading({
            label: 'Runa Vale',
            existingId: known,
            identityEvidence: 'The potter is called Runa Vale.',
          }),
        )
      }
      return said(
        reading({ label: 'the potter', labelKind: 'description', types: ['core.person'] }),
      )
    })
    const db = built.services.database.db
    await say({ text: 'I met the potter.' })
    await idle()
    const potter = await db
      .selectFrom('identity_aliases')
      .select('entity_id')
      .where('label', '=', 'the potter')
      .executeTakeFirstOrThrow()
    known = potter.entity_id
    await say({ text: 'The potter is called Runa Vale.' })
    await idle()
    const name = await db
      .selectFrom('identity_aliases')
      .select('label')
      .where('entity_id', '=', known)
      .where('is_preferred', '=', true)
      .executeTakeFirst()
    expect(name?.label).toBe('Runa Vale')
  })

  it('takes the message and what was understood from it when its note is deleted', async () => {
    built.services.provider = scripted((request) => {
      const system = String(request.messages[0]?.content)
      const input = String(request.messages.at(-1)?.content)
      if (request.responseFormat !== 'json') return said('Mm.')
      if (system.includes('Themes:')) {
        const note = Number(input.match(/note (\d+), [^\n]+\nThe garden shed/)?.[1] ?? 0)
        const evidence = [{ note, quote: 'keeps me sane' }]
        return said(
          JSON.stringify({
            lines: [{ theme: 'matters', text: 'The garden shed keeps you sane.', evidence }],
          }),
        )
      }
      return said(JSON.stringify({ keep: true, summary: '', entities: [] }))
    })
    const lines = async () =>
      (await built.app.inject({ method: 'GET', url: '/api/portrait', headers: headers() }))
        .json<{ lines: Array<{ text: string }> }>()
        .lines.map((line) => line.text)
    await say({ text: 'The garden shed keeps me sane.' })
    await idle()
    await post('/api/portrait/refresh')
    await idle()
    expect(await lines()).toContain('The garden shed keeps you sane.')
    const sourceId = (await page()).find((item) => item.role === 'owner')?.note?.entry?.source.id
    const deleted = await built.app.inject({
      method: 'POST',
      url: `/api/deletion/${sourceId}`,
      headers: { ...headers(), 'idempotency-key': 'delete-the-shed-note' },
      payload: { mode: 'cascade', confirmDependents: true },
    })
    expect(deleted.statusCode, deleted.body).toBe(200)
    expect(await page()).toHaveLength(0)
    expect(await lines()).not.toContain('The garden shed keeps you sane.')
  })

  it('brings an open question up once', async () => {
    const briefings: string[] = []
    built.services.provider = scripted((request) => {
      if (request.responseFormat === 'json') {
        return said(JSON.stringify({ keep: false, lines: [], summary: '', entities: [] }))
      }
      briefings.push(String(request.messages.at(-1)?.content))
      const id = briefings
        .at(-1)
        ?.match(/ONE THING YOU ARE NOT SURE OF\n- question ([0-9a-f-]+)/)?.[1]
      return said(id ? `Which harbour was it? [[${id}]]` : 'Good to know.')
    })
    const context = await ownerContext(built.services)
    const note = await captureSource(context, {
      text: 'We met at the harbour.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'question-once-note',
    })
    await built.services.database.db
      .insertInto('clarifications')
      .values({
        source_id: note.sourceId,
        source_revision_id: note.sourceRevisionId,
        question: 'Which harbour was it?',
      })
      .execute()
    await say({ text: 'Morning.' })
    await say({ text: 'Never mind that.' })
    await say({ text: 'Lovely weather.' })
    expect(briefings[0]).toContain('ONE THING YOU ARE NOT SURE OF')
    expect(briefings[1]).toContain('YOU HAVE JUST ASKED THEM THIS')
    expect(briefings[2]).not.toContain('Which harbour was it?\n  It came from')
  })
})
