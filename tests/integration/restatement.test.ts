import { captureSource, runCommands } from '@datum/application'
import type {
  DateValue,
  ExtractedRelation,
  ExtractionRef,
  ExtractionResult,
} from '@datum/contracts'
import type { DatabaseHandle } from '@datum/database'
import { type AiProvider, interpretSource } from '@datum/intelligence'
import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { resetWorld, resetWorldInPlace, type TestWorld } from '../helpers/testdb'

let handle: DatabaseHandle
let world: TestWorld
const ids: Record<string, string> = {}

beforeAll(async () => {
  world = await resetWorld()
  handle = world.handle
})
beforeEach(async () => {
  world = await resetWorldInPlace(handle)
  const made = await runCommands(world.context, {
    idempotencyKey: 'restatement-people',
    commands: [
      { kind: 'createEntity', label: 'Tilda Marsh', typeKeys: ['core.person'] },
      { kind: 'createEntity', label: 'Corvid Press', typeKeys: ['core.organization'] },
    ],
  })
  for (const item of made.affectedObjects) if (item.label) ids[item.label] = item.id
})
afterAll(async () => {
  await handle.close()
})

const year = (value: string): DateValue => ({ kind: 'date', value, precision: 'year' })
const month = (value: string): DateValue => ({ kind: 'date', value, precision: 'month' })

let notes = 0
/** Reads a note that states these connections in its own words. */
async function read(text: string, relations: Array<Partial<ExtractedRelation>>): Promise<void> {
  notes += 1
  const { sourceRevisionId } = await captureSource(world.context, {
    text,
    sourceKind: 'capture',
    interpret: true,
    idempotencyKey: `restatement-${notes}`,
  })
  const reading: ExtractionResult = {
    summary: '',
    entities: [],
    relations: relations.map(
      (relation) =>
        ({
          properties: [],
          basis: 'stated',
          modality: 'actual',
          polarity: 'positive',
          confidence: 0.95,
          evidence: [{ quote: text, relation: 'supports' }],
          ...relation,
        }) as ExtractedRelation,
    ),
    claims: [],
    updates: [],
    unresolved: [],
    suggestedDefinitions: [],
    clarifications: [],
    warnings: [],
  }
  const provider: AiProvider = {
    name: 'fake',
    model: 'fake-model',
    embeddingModel: null,
    chat: async () => ({ content: JSON.stringify(reading), toolCalls: [] }),
    embed: async () => [],
    probe: async () => true,
  }
  await interpretSource(world.context, { sourceRevisionId, provider })
}

const job = (validity?: ExtractedRelation['validity']): Partial<ExtractedRelation> => ({
  type: 'core.employment',
  roles: {
    employee: { kind: 'me' },
    employer: { kind: 'existing', id: ids['Corvid Press'] ?? '' },
  },
  ...(validity ? { validity } : {}),
})

const promise = (action: string): Partial<ExtractedRelation> => ({
  type: 'core.commitment',
  roles: {
    committer: { kind: 'me' },
    beneficiary: { kind: 'existing', id: ids['Tilda Marsh'] ?? '' },
  },
  properties: [{ property: 'core.action', value: { kind: 'text', value: action } }],
  modality: 'intended',
})

const money = (type: 'core.obligation' | 'core.payment', amount: string) => {
  const [giver, taker] =
    type === 'core.payment' ? (['payer', 'payee'] as const) : (['debtor', 'creditor'] as const)
  return {
    type,
    roles: {
      [giver]: { kind: 'me' },
      [taker]: { kind: 'existing', id: ids['Tilda Marsh'] ?? '' },
    },
    properties: [
      { property: 'core.amount', value: { kind: 'money', amount, currency: 'EUR' } as const },
    ],
  } as Partial<ExtractedRelation>
}

/** Every current connection of a type: from, to, modality and how many notes speak for it. */
async function held(type: string) {
  const rows = await sql<{
    from: string | null
    to: string | null
    modality: string
    notes: number
  }>`
    SELECT ar.valid_from->>'value' AS from, ar.valid_to->>'value' AS to, ar.modality,
           (SELECT count(DISTINCT e.source_revision_id)::int FROM evidence e
              JOIN assertion_revisions every ON every.id = e.assertion_revision_id
             WHERE every.assertion_id = a.id) AS notes
      FROM relations r
      JOIN definitions d ON d.id = r.definition_id
      JOIN propositions p ON p.relation_id = r.id AND p.kind = 'relation'
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
     WHERE d.key = ${type} AND ar.status <> 'retracted'
     ORDER BY 1 NULLS LAST, 2 NULLS LAST
  `.execute(handle.db)
  return rows.rows
}

describe('saying again what is already known', () => {
  it('adds a mention without dates to the job that is held, however it is marked', async () => {
    await read('I joined Corvid Press in 2021.', [job({ kind: 'interval', from: year('2021') })])
    await read('She had no idea I work at Corvid Press.', [job()])
    await read('Corvid Press, where I work.', [job({ kind: 'atemporal' })])
    await read('Another day at Corvid Press.', [job({ kind: 'interval' })])
    expect(await held('core.employment')).toEqual([
      { from: '2021', to: null, modality: 'actual', notes: 4 },
    ])
  })

  it('makes no new stint of "my old employer", and leaves both real ones alone', async () => {
    await read('Corvid Press from 2014 to 2016, and again from 2018 to 2020.', [
      job({ kind: 'interval', from: year('2014'), to: year('2016') }),
      job({ kind: 'interval', from: year('2018'), to: year('2020') }),
    ])
    await read('Tilda starts at Corvid Press, my old employer!', [
      job({ kind: 'interval', to: month('2025-10') }),
    ])
    expect(await held('core.employment')).toEqual([
      { from: '2014', to: '2016', modality: 'actual', notes: 1 },
      { from: '2018', to: '2020', modality: 'actual', notes: 2 },
    ])
  })

  it('keeps a job begun after the last one ended as a stint of its own', async () => {
    await read('Corvid Press from 2014 to 2016.', [
      job({ kind: 'interval', from: year('2014'), to: year('2016') }),
    ])
    await read('Back at Corvid Press since 2019.', [job({ kind: 'interval', from: year('2019') })])
    expect(await held('core.employment')).toHaveLength(2)
  })

  it('lets a later note give the start, and turns a plan into what happened', async () => {
    await read('I will start at Corvid Press in the spring.', [
      { ...job({ kind: 'interval', from: month('2026-03') }), modality: 'intended' },
    ])
    await read('First month at Corvid Press.', [job({ kind: 'interval', from: month('2026-04') })])
    expect(await held('core.employment')).toEqual([
      { from: '2026-04', to: null, modality: 'actual', notes: 2 },
    ])
  })

  it('knows a friendship by its two people, whoever is named first', async () => {
    const friends = (first: ExtractionRef, second: ExtractionRef) => ({
      type: 'core.friendship',
      roles: { person: first, friend: second },
    })
    const tilda: ExtractionRef = { kind: 'existing', id: ids['Tilda Marsh'] ?? '' }
    await read('Tilda is a friend of mine.', [friends({ kind: 'me' }, tilda)])
    await read('Tilda and I are friends.', [friends(tilda, { kind: 'me' })])
    expect(await held('core.friendship')).toHaveLength(1)
  })

  it('never takes two promises, two debts or two payments for one', async () => {
    await read('I promised Tilda the floor plan.', [promise('Send Tilda the floor plan')])
    await read('I promised Tilda a lift on Sunday.', [promise('Drive Tilda on Sunday')])
    await read('Promised again: the floor plan for Tilda.', [promise('Send Tilda the floor plan')])
    expect(await held('core.commitment')).toHaveLength(2)

    await read('I owe Tilda 40 euros.', [money('core.obligation', '40')])
    await read('I owe Tilda another 15 euros.', [money('core.obligation', '15')])
    expect(await held('core.obligation')).toHaveLength(2)

    await read('Paid Tilda 20 euros.', [money('core.payment', '20')])
    await read('Paid Tilda 20 euros, like last month.', [money('core.payment', '20')])
    expect(await held('core.payment')).toHaveLength(2)
  })
})
