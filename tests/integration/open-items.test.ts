import {
  agendaItems,
  captureSource,
  financialSummary,
  runCommands,
  sayToDatum,
  settleKeeping,
} from '@datum/application'
import type { ExtractedRelation, ExtractedUpdate, ExtractionResult } from '@datum/contracts'
import { todayIsoDate } from '@datum/contracts'
import type { DatabaseHandle } from '@datum/database'
import { type AiProvider, approveProposal, interpretSource } from '@datum/intelligence'
import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { resetWorld, resetWorldInPlace, type TestWorld } from '../helpers/testdb'

let handle: DatabaseHandle
let world: TestWorld
let today: string
const ids: Record<'tilda' | 'promise' | 'debt' | 'task', string> = {
  tilda: '',
  promise: '',
  debt: '',
  task: '',
}

function day(offset: number): string {
  const date = new Date(`${today}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + offset)
  return date.toISOString().slice(0, 10)
}
const date = (value: string) => ({ kind: 'date', value, precision: 'day' }) as const

beforeAll(async () => {
  world = await resetWorld()
  handle = world.handle
})
beforeEach(async () => {
  world = await resetWorldInPlace(handle)
  today = todayIsoDate(world.context.timezone)
  const person = await runCommands(world.context, {
    idempotencyKey: 'open-people',
    commands: [{ kind: 'createEntity', label: 'Tilda Marsh', typeKeys: ['core.person'] }],
  })
  ids.tilda = person.affectedObjects.find((item) => item.label === 'Tilda Marsh')?.id ?? ''
  const own = {
    basis: 'stated',
    status: 'accepted',
    modality: 'actual',
    polarity: 'positive',
  } as const
  await runCommands(world.context, {
    idempotencyKey: 'open-items',
    commands: [
      {
        kind: 'recordRelation',
        typeKey: 'core.commitment',
        roles: { committer: { entityId: world.ownerId }, beneficiary: { entityId: ids.tilda } },
        properties: [
          { propertyKey: 'core.action', value: { kind: 'text', value: 'Send the floor plan' } },
          { propertyKey: 'core.due', value: date(day(-2)) },
        ],
        ...own,
      },
      {
        kind: 'recordRelation',
        typeKey: 'core.obligation',
        roles: { debtor: { entityId: world.ownerId }, creditor: { entityId: ids.tilda } },
        properties: [
          { propertyKey: 'core.amount', value: { kind: 'money', amount: '900', currency: 'EUR' } },
          { propertyKey: 'core.due', value: date(day(5)) },
        ],
        ...own,
      },
      { kind: 'createTask', label: 'Book the van', due: day(3) },
    ],
  })
  const agenda = await agendaItems(world.context)
  ids.promise = agenda.find((item) => item.kind === 'commitment')?.id ?? ''
  ids.debt = agenda.find((item) => item.kind === 'obligation')?.id ?? ''
  ids.task = agenda.find((item) => item.kind === 'task')?.id ?? ''
})
afterAll(async () => {
  await handle.close()
})

const reading = (overrides: Partial<ExtractionResult>): ExtractionResult => ({
  summary: '',
  entities: [],
  relations: [],
  claims: [],
  updates: [],
  unresolved: [],
  suggestedDefinitions: [],
  clarifications: [],
  warnings: [],
  ...overrides,
})

const update = (
  relation: string,
  quote: string,
  change: Omit<ExtractedUpdate, 'relation' | 'basis' | 'evidence'> &
    Partial<Pick<ExtractedUpdate, 'basis'>>,
): ExtractedUpdate => ({
  relation,
  basis: 'stated',
  assertedBy: { kind: 'me' },
  confidence: 0.95,
  evidence: [{ quote, relation: 'supports' }],
  ...change,
})

const reader = (value: ExtractionResult): AiProvider => ({
  name: 'fake',
  model: 'fake-model',
  embeddingModel: null,
  chat: async () => ({ content: JSON.stringify(value), toolCalls: [] }),
  embed: async () => [],
  probe: async () => true,
})

let notes = 0
/** Reads a note, said in conversation or written by itself. */
async function read(text: string, value: ExtractionResult, options: { said?: boolean } = {}) {
  notes += 1
  const captured = await captureSource(world.context, {
    text,
    sourceKind: 'capture',
    interpret: true,
    idempotencyKey: `open-note-${notes}`,
  })
  if (options.said) {
    const message = await sayToDatum(world.context, { text })
    await settleKeeping(world.context, message.id, captured.sourceId)
  }
  const result = await interpretSource(world.context, {
    sourceRevisionId: captured.sourceRevisionId,
    provider: reader(value),
  })
  const proposal = await handle.db
    .selectFrom('proposals')
    .select(['id', 'status'])
    .where('source_revision_id', '=', captured.sourceRevisionId)
    .executeTakeFirst()
  return { ...result, proposal }
}

const open = async () => (await agendaItems(world.context)).map((item) => item.id)
const due = async (id: string) =>
  (await agendaItems(world.context)).find((item) => item.id === id)?.dueDate

describe('what a note says became of something open', () => {
  it('ticks off a promise and a task that were done', async () => {
    const text = 'Finally sent Tilda the floor plan, and the van is booked.'
    const result = await read(
      text,
      reading({
        updates: [
          update(ids.promise, 'sent Tilda the floor plan', { change: 'done' }),
          update(ids.task, 'the van is booked', { change: 'done' }),
        ],
      }),
    )
    expect(result.requiresReview).toBe(false)
    expect(await open()).toEqual([ids.debt])
  })

  it('moves the due date instead of ending the debt', async () => {
    const said = 'Actually the rent is due a week later.'
    for (const change of ['moved', 'corrected'] as const) {
      const to = date(day(change === 'moved' ? 12 : 14))
      const result = await read(
        said,
        reading({ updates: [update(ids.debt, 'the rent is due a week later', { change, to })] }),
      )
      expect(result.requiresReview).toBe(false)
      expect(await due(ids.debt)).toBe(to.value)
    }
    const history = await sql<{ revisions: number }>`
      SELECT a.current_revision AS revisions FROM assertions a
        JOIN propositions p ON p.id = a.current_proposition_id
        JOIN definitions d ON d.id = p.definition_id AND d.key = 'core.due'
       WHERE p.subject_id = ${ids.debt}
    `.execute(handle.db)
    expect(history.rows).toEqual([{ revisions: 3 }])
  })

  it('takes money paid without an amount as settled, and makes no amount up', async () => {
    const result = await read(
      'Paid Tilda the rent this morning.',
      reading({ updates: [update(ids.debt, 'Paid Tilda the rent', { change: 'paid' })] }),
    )
    expect(result.requiresReview).toBe(false)
    expect(await open()).not.toContain(ids.debt)
    const [row] = (await financialSummary(world.context)).rows
    expect(row).toMatchObject({ status: 'reported_settled', allocated: '0' })
  })

  it('subtracts a part that was paid', async () => {
    await read(
      'Gave Tilda 400 euros of it.',
      reading({
        updates: [
          update(ids.debt, 'Gave Tilda 400 euros', {
            change: 'paid',
            amount: { kind: 'money', amount: '400', currency: 'EUR' },
          }),
        ],
      }),
    )
    const [row] = (await financialSummary(world.context)).rows
    expect(row).toMatchObject({ status: 'open', balance: '500' })
  })

  it('asks before taking more than is owed, or a day still to come', async () => {
    const more = await read(
      'Paid Tilda 9000.',
      reading({
        updates: [
          update(ids.debt, 'Paid Tilda 9000', {
            change: 'paid',
            amount: { kind: 'money', amount: '9000', currency: 'EUR' },
          }),
        ],
      }),
    )
    const later = await read(
      'Sending the floor plan tomorrow.',
      reading({
        updates: [
          update(ids.promise, 'Sending the floor plan tomorrow', {
            change: 'done',
            to: date(day(1)),
          }),
        ],
      }),
    )
    expect([more.requiresReview, later.requiresReview]).toEqual([true, true])
    expect(await open()).toEqual(expect.arrayContaining([ids.promise, ids.debt]))
  })

  it("does not tick anything off on someone else's word", async () => {
    const result = await read(
      'Tilda says I already paid the rent.',
      reading({
        updates: [
          update(ids.debt, 'I already paid the rent', {
            change: 'paid',
            basis: 'reported',
            assertedBy: { kind: 'existing', id: ids.tilda },
          }),
        ],
      }),
    )
    expect(result.requiresReview).toBe(true)
    await approveProposal(world.context, result.proposal?.id ?? '')
    expect(await open()).toContain(ids.debt)
  })
})

describe('a note said in conversation', () => {
  const relation = (overrides: Partial<ExtractedRelation>): ExtractedRelation => ({
    type: 'core.commitment',
    roles: { committer: { kind: 'existing', id: ids.tilda }, beneficiary: { kind: 'me' } },
    properties: [
      { property: 'core.action', value: { kind: 'text', value: 'Tell the owner if she moves' } },
      { property: 'core.due', value: date(day(2)) },
    ],
    basis: 'stated',
    modality: 'intended',
    polarity: 'positive',
    assertedBy: { kind: 'me' },
    confidence: 0.9,
    evidence: [{ quote: "she'd tell me by Friday", relation: 'supports' }],
    ...overrides,
  })

  it('records what is plain and leaves the rest in the words', async () => {
    const text = "Tilda said she'd tell me by Friday if she moves. She may give up the flat."
    const value = reading({
      relations: [
        relation({}),
        relation({
          basis: 'reported',
          modality: 'possible',
          evidence: [{ quote: 'She may give up the flat', relation: 'supports' }],
        }),
      ],
      unresolved: [{ mention: 'the flat', reason: 'Not known', candidateIds: [] }],
      suggestedDefinitions: [
        { key: 'custom.flat', kind: 'entity_type', label: 'Flat', description: 'A flat' },
      ],
    })
    const written = await read(text, value)
    expect(written.proposal?.status).toBe('pending')

    world = await resetWorldInPlace(handle)
    const person = await runCommands(world.context, {
      idempotencyKey: 'open-people-again',
      commands: [{ kind: 'createEntity', label: 'Tilda Marsh', typeKeys: ['core.person'] }],
    })
    ids.tilda = person.affectedObjects.find((item) => item.label === 'Tilda Marsh')?.id ?? ''
    const said = await read(
      text,
      { ...value, relations: [relation({}), relation({ basis: 'reported' })] },
      { said: true },
    )
    expect(said.proposal?.status).toBe('approved')
    expect(await agendaItems(world.context)).toMatchObject([
      { kind: 'commitment', detail: 'Tilda Marsh promised you', dueDate: day(2) },
    ])
  })

  it('keeps no empty finding when nothing in it is plain', async () => {
    const said = await read(
      'Tilda may give up the flat.',
      reading({
        relations: [
          relation({
            basis: 'reported',
            modality: 'possible',
            evidence: [{ quote: 'Tilda may give up the flat', relation: 'supports' }],
          }),
        ],
      }),
      { said: true },
    )
    expect(said).toMatchObject({ status: 'empty', proposalId: null })
  })
})
