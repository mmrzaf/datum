import { commitmentsSummary, getObjectDetail, runCommands, tasksSummary } from '@datum/application'
import type { DatabaseHandle } from '@datum/database'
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

async function createEntity(label: string, typeKeys: string[]): Promise<string> {
  const created = await runCommands(world.context, {
    idempotencyKey: `create-${label}`,
    commands: [{ kind: 'createEntity', label, typeKeys }],
  })
  return created.affectedObjects.find((object) => object.kind === 'entity')!.id
}

describe('tasks and commitments', () => {
  it('lists and completes a commitment recorded as an intention', async () => {
    const daniel = await createEntity('Daniel', ['core.person'])
    const created = await runCommands(world.context, {
      idempotencyKey: 'create-commitment',
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.commitment',
          roles: {
            committer: { entityId: world.ownerId },
            beneficiary: { entityId: daniel },
          },
          properties: [
            {
              propertyKey: 'core.action',
              value: { kind: 'text', value: 'Send Daniel the proposal' },
            },
            {
              propertyKey: 'core.due',
              value: { kind: 'date', value: '2026-12-07', precision: 'day' },
            },
          ],
          basis: 'stated',
          status: 'accepted',
          modality: 'intended',
          polarity: 'positive',
        },
      ],
    })
    const commitmentId = created.affectedObjects.find((object) => object.kind === 'relation')!.id

    const summary = await commitmentsSummary(world.context)
    expect(summary.rows).toHaveLength(1)
    expect(summary.rows[0]).toMatchObject({
      commitmentId,
      action: 'Send Daniel the proposal',
      dueDate: '2026-12-07',
      status: 'open',
      incomplete: false,
      beneficiary: { id: daniel, label: 'Daniel' },
    })

    const theirs = await getObjectDetail(world.context, daniel)
    expect(theirs?.relations[0]?.about).toMatch(/^Send Daniel the proposal · due .*2026/)

    await runCommands(world.context, {
      idempotencyKey: 'complete-commitment',
      commands: [{ kind: 'completeCommitment', commitmentId, completedAt: '2026-12-07' }],
    })
    const completed = await commitmentsSummary(world.context)
    expect(completed.rows[0]).toMatchObject({ commitmentId, status: 'done' })
  })

  it('shows the intended action and due date of a task', async () => {
    const taskId = await createEntity('Send Daniel the proposal', ['core.task'])
    await runCommands(world.context, {
      idempotencyKey: 'task-intent',
      commands: [
        {
          kind: 'recordProperty',
          subjectId: taskId,
          propertyKey: 'core.action',
          value: { kind: 'text', value: 'Send Daniel the proposal' },
          basis: 'stated',
          status: 'accepted',
          modality: 'intended',
          polarity: 'positive',
        },
        {
          kind: 'recordProperty',
          subjectId: taskId,
          propertyKey: 'core.due',
          value: { kind: 'date', value: '2026-12-07', precision: 'day' },
          basis: 'stated',
          status: 'accepted',
          modality: 'intended',
          polarity: 'positive',
        },
      ],
    })

    const summary = await tasksSummary(world.context)
    expect(summary.rows).toHaveLength(1)
    expect(summary.rows[0]).toMatchObject({
      taskId,
      action: 'Send Daniel the proposal',
      dueDate: '2026-12-07',
      status: 'open',
      incomplete: false,
    })

    await runCommands(world.context, {
      idempotencyKey: 'complete-task',
      commands: [{ kind: 'completeCommitment', commitmentId: taskId, completedAt: '2026-12-07' }],
    })
    const completed = await tasksSummary(world.context)
    expect(completed.rows[0]).toMatchObject({ taskId, status: 'done' })
  })
})
