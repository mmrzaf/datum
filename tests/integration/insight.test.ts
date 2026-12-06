import {
  buildBrief,
  calendarFeed,
  captureSource,
  markSourceOpened,
  objectDossier,
  provenanceForAssertion,
  runCommands,
} from '@datum/application'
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

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

async function createEntity(label: string, typeKeys: string[]): Promise<string> {
  const created = await runCommands(world.context, {
    idempotencyKey: `insight-entity-${label}`,
    commands: [{ kind: 'createEntity', label, typeKeys }],
  })
  return created.affectedObjects.find((object) => object.kind === 'entity')!.id
}

async function createCommitment(
  beneficiaryId: string,
  dueDate: string,
  action = 'Send the proposal',
): Promise<string> {
  const created = await runCommands(world.context, {
    idempotencyKey: `insight-commitment-${action}`,
    commands: [
      {
        kind: 'recordRelation',
        typeKey: 'core.commitment',
        roles: {
          committer: { entityId: world.ownerId },
          beneficiary: { entityId: beneficiaryId },
        },
        properties: [
          { propertyKey: 'core.action', value: { kind: 'text', value: action } },
          {
            propertyKey: 'core.due',
            value: { kind: 'date', value: dueDate, precision: 'day' },
          },
        ],
        basis: 'stated',
        status: 'accepted',
        modality: 'intended',
        polarity: 'positive',
      },
    ],
  })
  return created.affectedObjects.find((object) => object.kind === 'relation')!.id
}

describe('brief, resurfacing, calendar, provenance and dossier', () => {
  it('builds a day and week brief with due work and a deterministic headline', async () => {
    const today = todayIsoDate(world.context.timezone)
    const daniel = await createEntity('Daniel', ['core.person'])
    await runCommands(world.context, {
      idempotencyKey: 'insight-task-today',
      commands: [{ kind: 'createTask', label: 'Renew passport', due: today }],
    })
    await createCommitment(daniel, today)
    const weekOnly = addDays(today, 3)
    await runCommands(world.context, {
      idempotencyKey: 'insight-task-week',
      commands: [{ kind: 'createTask', label: 'Send the invoice', due: weekOnly }],
    })

    const day = await buildBrief(world.context, 'day')
    expect(day.counts.due).toBe(2)
    expect(day.headline).toMatch(/due today/i)
    expect(day.due.map((item) => item.label)).toContain('Renew passport')

    const week = await buildBrief(world.context, 'week')
    expect(week.counts.due).toBe(3)
    expect(week.due.map((item) => item.label)).toContain('Send the invoice')
  })

  it('resurfaces a quiet capture and stops after it has been opened', async () => {
    const captured = await captureSource(world.context, {
      text: 'A quiet note that was never revisited.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'insight-quiet-source',
    })
    await handle.db
      .updateTable('sources')
      .set({ created_at: sql`now() - interval '10 days'` })
      .where('id', '=', captured.sourceId)
      .execute()

    const before = await buildBrief(world.context, 'day')
    expect(
      before.resurfacing.some((item) => item.kind === 'source' && item.id === captured.sourceId),
    ).toBe(true)

    expect(await markSourceOpened(world.context, captured.sourceId)).toBe(true)
    const after = await buildBrief(world.context, 'day')
    expect(
      after.resurfacing.some((item) => item.kind === 'source' && item.id === captured.sourceId),
    ).toBe(false)
  })

  it('renders a read-only calendar feed with escaped all-day events', async () => {
    const today = todayIsoDate(world.context.timezone)
    const daniel = await createEntity('Daniel', ['core.person'])
    await runCommands(world.context, {
      idempotencyKey: 'insight-calendar-task',
      commands: [{ kind: 'createTask', label: 'Send proposal, now', due: today }],
    })
    await createCommitment(daniel, today)

    const feed = await calendarFeed(world.context, 'https://datum.test')
    expect(feed).toContain('BEGIN:VCALENDAR')
    expect(feed).toContain('SUMMARY:Task: Send proposal\\, now')
    expect(feed).toContain(`DTSTART;VALUE=DATE:${today.replaceAll('-', '')}`)
    expect(feed).toContain('SUMMARY:Promise: Send the proposal')
    expect(feed).toContain('URL:https://datum.test/objects/')
    expect(feed).toContain('\r\n')
  })

  it('shows revisions, evidence and competing claims for one assertion', async () => {
    const captured = await captureSource(world.context, {
      text: 'Acme is based in Berlin and has a small team.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'insight-provenance-source',
    })
    const acme = await createEntity('Acme', ['core.organization'])
    await runCommands(world.context, {
      idempotencyKey: 'insight-provenance-claim',
      commands: [
        {
          kind: 'recordProperty',
          subjectId: acme,
          propertyKey: 'core.description',
          value: { kind: 'text', value: 'Based in Berlin' },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
          evidence: [
            {
              sourceRevisionId: captured.sourceRevisionId,
              excerpt: 'Acme is based in Berlin',
            },
          ],
        },
      ],
    })
    const assertion = await sql<{ id: string }>`
      SELECT a.id
        FROM assertions a
        JOIN propositions p ON p.id = a.current_proposition_id
        JOIN definitions d ON d.id = p.definition_id
       WHERE p.subject_id = ${acme} AND d.key = 'core.description'
       ORDER BY a.created_at ASC
       LIMIT 1
    `.execute(handle.db)
    const assertionId = assertion.rows[0]?.id
    expect(assertionId).toBeTruthy()

    await runCommands(world.context, {
      idempotencyKey: 'insight-provenance-conflict',
      commands: [
        {
          kind: 'recordProperty',
          subjectId: acme,
          propertyKey: 'core.description',
          value: { kind: 'text', value: 'Based in Munich' },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    })

    if (!assertionId) throw new Error('Expected an assertion')
    const provenance = await provenanceForAssertion(world.context, assertionId)
    expect(provenance).not.toBeNull()
    expect(provenance?.revisions).toHaveLength(1)
    expect(provenance?.revisions[0]?.evidence[0]?.excerpt).toBe('Acme is based in Berlin')
    expect(provenance?.revisions[0]?.evidence[0]?.sourceTitle).toBeTruthy()
    expect(provenance?.conflicts).toHaveLength(1)
    expect(provenance?.conflicts[0]?.display).toBe('Based in Munich')
  })

  it('builds a person dossier and a project task dossier', async () => {
    const today = todayIsoDate(world.context.timezone)
    const daniel = await createEntity('Daniel', ['core.person'])
    const atlas = await createEntity('Project Atlas', ['core.project'])
    await createCommitment(daniel, today)
    await runCommands(world.context, {
      idempotencyKey: 'insight-dossier-obligation',
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.obligation',
          roles: {
            debtor: { entityId: world.ownerId },
            creditor: { entityId: daniel },
          },
          properties: [
            {
              propertyKey: 'core.amount',
              value: { kind: 'money', amount: '240', currency: 'EUR' },
            },
            {
              propertyKey: 'core.due',
              value: { kind: 'date', value: today, precision: 'day' },
            },
          ],
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    })
    const task = await runCommands(world.context, {
      idempotencyKey: 'insight-dossier-task',
      commands: [{ kind: 'createTask', label: 'Write outline', due: today, projectIds: [atlas] }],
    })
    expect(task.affectedObjects.some((object) => object.kind === 'entity')).toBe(true)
    const captured = await captureSource(world.context, {
      text: 'Daniel is helping with Project Atlas.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'insight-dossier-source',
      contextObjectIds: [daniel],
    })

    const person = await objectDossier(world.context, daniel)
    expect(person?.commitments).toHaveLength(1)
    expect(person?.obligations).toHaveLength(1)
    expect(person?.recentSources.some((source) => source.id === captured.sourceId)).toBe(true)

    const project = await objectDossier(world.context, atlas)
    expect(project?.tasks.some((row) => row.label === 'Write outline')).toBe(true)
  })
})
