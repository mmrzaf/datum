import { agendaItems, calendarFeed, financialSummary, runCommands } from '@datum/application'
import { todayIsoDate } from '@datum/contracts'
import type { DatabaseHandle } from '@datum/database'
import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { resetWorld, resetWorldInPlace, type TestWorld } from '../helpers/testdb'

let handle: DatabaseHandle
let world: TestWorld

beforeAll(async () => {
  world = await resetWorld()
  handle = world.handle
})
beforeEach(async () => {
  world = await resetWorldInPlace(handle)
})
afterAll(async () => {
  await handle.close()
})

async function obligationWorld(due = '2026-12-15') {
  const created = await runCommands(world.context, {
    idempotencyKey: 'finance-create',
    commands: [
      { kind: 'createEntity', label: 'Electricity provider', typeKeys: ['core.organization'] },
    ],
  })
  const creditor = created.affectedObjects.find((object) => object.kind === 'entity')!.id
  const relation = await runCommands(world.context, {
    idempotencyKey: 'finance-obligation',
    commands: [
      {
        kind: 'recordRelation',
        typeKey: 'core.obligation',
        roles: { debtor: { entityId: world.ownerId }, creditor: { entityId: creditor } },
        properties: [
          { propertyKey: 'core.amount', value: { kind: 'money', amount: '240', currency: 'EUR' } },
          {
            propertyKey: 'core.due',
            value: { kind: 'date', value: due, precision: due.length === 10 ? 'day' : 'month' },
          },
          { propertyKey: 'core.description', value: { kind: 'text', value: 'Electricity bill' } },
        ],
        basis: 'stated',
        status: 'accepted',
        modality: 'actual',
        polarity: 'positive',
      },
    ],
  })
  return relation.affectedObjects.find((object) => object.kind === 'relation')!.id
}

describe('financial obligations', () => {
  it('computes an exact balance from allocations and avoids joins duplication', async () => {
    const obligationId = await obligationWorld()
    const initial = await financialSummary(world.context)
    expect(initial.rows).toHaveLength(1)
    expect(initial.rows[0]).toMatchObject({
      obligationId,
      principal: '240',
      allocated: '0',
      balance: '240',
      currency: 'EUR',
      status: 'open',
    })
    await runCommands(world.context, {
      idempotencyKey: 'finance-payment-1',
      commands: [
        {
          kind: 'recordPayment',
          obligationId,
          amount: { kind: 'money', amount: '100', currency: 'EUR' },
          paidAt: '2026-12-06',
        },
      ],
    })
    await runCommands(world.context, {
      idempotencyKey: 'finance-payment-2',
      commands: [
        {
          kind: 'recordPayment',
          obligationId,
          amount: { kind: 'money', amount: '40.50', currency: 'EUR' },
          paidAt: '2026-12-07',
        },
      ],
    })
    const summary = await financialSummary(world.context)
    expect(summary.rows[0]?.allocated).toBe('140.5')
    expect(summary.rows[0]?.balance).toBe('99.5')
    expect(summary.totals).toEqual([
      { currency: 'EUR', knownBalance: '99.5', obligations: 1, incomplete: 0 },
    ])
    expect(summary.completeness).toBe('complete')
    const allocations = await handle.db.selectFrom('relations').selectAll().execute()
    expect(allocations.length).toBe(5) // obligation, 2 payments, 2 allocations
  })

  it('counts what is due some time in a month as late only when the month is over', async () => {
    const today = todayIsoDate(world.context.timezone)
    await obligationWorld(today.slice(0, 7))
    expect(await agendaItems(world.context)).toMatchObject([
      { dueDate: today.slice(0, 7), overdue: false },
    ])
    world = await resetWorldInPlace(handle)
    await obligationWorld('2020-02')
    expect(await agendaItems(world.context)).toMatchObject([{ dueDate: '2020-02', overdue: true }])
    expect(await calendarFeed(world.context, 'https://datum.test')).toContain('20200229')
  })

  it('does not choose a principal when accepted amounts conflict', async () => {
    const obligationId = await obligationWorld()
    await runCommands(world.context, {
      idempotencyKey: 'finance-conflict-principal',
      commands: [
        {
          kind: 'recordProperty',
          subjectId: obligationId,
          propertyKey: 'core.amount',
          value: { kind: 'money', amount: '260', currency: 'EUR' },
          basis: 'reported',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    })
    const summary = await financialSummary(world.context)
    expect(summary.rows[0]).toMatchObject({
      status: 'conflict',
      balance: null,
      principal: null,
    })
    expect(summary.rows[0]?.issues).toContain('conflicting principal amounts')
    expect(summary.warnings.some((warning) => warning.code === 'CONFLICTING_OBLIGATIONS')).toBe(
      true,
    )
    await expect(
      runCommands(world.context, {
        idempotencyKey: 'finance-conflict-payment',
        commands: [
          {
            kind: 'recordPayment',
            obligationId,
            amount: { kind: 'money', amount: '100', currency: 'EUR' },
            paidAt: '2026-12-06',
          },
        ],
      }),
    ).rejects.toThrow(/conflicting principal/i)
  })

  it('rejects a payment in a different currency', async () => {
    const obligationId = await obligationWorld()
    await expect(
      runCommands(world.context, {
        idempotencyKey: 'finance-payment-usd',
        commands: [
          {
            kind: 'recordPayment',
            obligationId,
            amount: { kind: 'money', amount: '100', currency: 'USD' },
            paidAt: '2026-12-06',
          },
        ],
      }),
    ).rejects.toThrow(/payment is in USD/i)
    const payments = await handle.db
      .selectFrom('relations')
      .select(({ fn }) => fn.countAll<string>().as('count'))
      .executeTakeFirst()
    expect(Number(payments?.count ?? '0')).toBe(1)
  })

  it('discloses an obligation with an unknown principal as incomplete', async () => {
    const created = await runCommands(world.context, {
      idempotencyKey: 'finance-incomplete',
      commands: [{ kind: 'createEntity', label: 'John', typeKeys: ['core.person'] }],
    })
    const creditor = created.affectedObjects.find((object) => object.kind === 'entity')!.id
    await runCommands(world.context, {
      idempotencyKey: 'finance-incomplete-obligation',
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.obligation',
          roles: { debtor: { entityId: world.ownerId }, creditor: { entityId: creditor } },
          properties: [
            {
              propertyKey: 'core.description',
              value: { kind: 'text', value: 'I might owe John something' },
            },
          ],
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    })
    const summary = await financialSummary(world.context)
    expect(summary.rows[0]?.status).toBe('incomplete')
    expect(summary.warnings.some((warning) => warning.code === 'INCOMPLETE_OBLIGATIONS')).toBe(true)
  })

  it('keeps multiple currencies separate in totals', async () => {
    const creditorResult = await runCommands(world.context, {
      idempotencyKey: 'finance-multi-currency',
      commands: [
        { kind: 'createEntity', label: 'Foreign vendor', typeKeys: ['core.organization'] },
      ],
    })
    const creditor = creditorResult.affectedObjects.find((object) => object.kind === 'entity')!.id
    await runCommands(world.context, {
      idempotencyKey: 'finance-multi-obligations',
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.obligation',
          roles: { debtor: { entityId: world.ownerId }, creditor: { entityId: creditor } },
          properties: [
            {
              propertyKey: 'core.amount',
              value: { kind: 'money', amount: '100', currency: 'EUR' },
            },
          ],
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
        {
          kind: 'recordRelation',
          typeKey: 'core.obligation',
          roles: { debtor: { entityId: world.ownerId }, creditor: { entityId: creditor } },
          properties: [
            {
              propertyKey: 'core.amount',
              value: { kind: 'money', amount: '200', currency: 'USD' },
            },
          ],
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    })
    const summary = await financialSummary(world.context)
    expect(summary.totals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ currency: 'EUR', knownBalance: '100' }),
        expect.objectContaining({ currency: 'USD', knownBalance: '200' }),
      ]),
    )
    const sqlSum = await sql<{ n: string }>`SELECT count(*)::text AS n FROM relations`.execute(
      handle.db,
    )
    expect(Number(sqlSum.rows[0]?.n)).toBe(2)
  })
})
