import { runCommands } from '@datum/application'
import { type DatabaseHandle, seedCoreOntology } from '@datum/database'
import { SEED_DEFINITIONS } from '@datum/ontology'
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

async function current(key: string) {
  return handle.db
    .selectFrom('definitions')
    .innerJoin('definition_revisions', (join) =>
      join
        .onRef('definition_revisions.definition_id', '=', 'definitions.id')
        .onRef('definition_revisions.revision', '=', 'definitions.current_revision'),
    )
    .select(['definitions.id', 'definitions.current_revision', 'definition_revisions.description'])
    .where('definitions.key', '=', key)
    .executeTakeFirstOrThrow()
}

describe('core ontology seeding', () => {
  it('changes nothing when the installed definitions match the software', async () => {
    const report = await seedCoreOntology(handle)
    expect(report).toMatchObject({ inserted: 0, revised: 0, kept: 0 })
    expect(report.skipped).toBe(SEED_DEFINITIONS.length)
  })

  it('brings a core definition up to date as a new revision, once', async () => {
    const seed = SEED_DEFINITIONS.find((definition) => definition.key === 'core.knows')!
    const installed = await current('core.knows')
    // An installation seeded by an earlier release holds an older wording.
    await handle.db
      .updateTable('definition_revisions')
      .set({ description: 'An older wording.' })
      .where('definition_id', '=', installed.id)
      .execute()

    expect(await seedCoreOntology(handle)).toMatchObject({ revised: 1, kept: 0 })
    const updated = await current('core.knows')
    expect(updated.current_revision).toBe(2)
    expect(updated.description).toBe(seed.description)
    expect(await seedCoreOntology(handle)).toMatchObject({ revised: 0 })
  })

  it('keeps a core definition the owner has revised', async () => {
    const installed = await current('core.knows')
    await runCommands(world.context, {
      idempotencyKey: `seed-owner-revision-${crypto.randomUUID()}`,
      commands: [
        {
          kind: 'reviseDefinition',
          definitionId: installed.id,
          expectedRevision: installed.current_revision,
          description: 'Someone I have actually met.',
          note: 'My own meaning',
        },
      ],
    })

    expect(await seedCoreOntology(handle)).toMatchObject({ revised: 0, kept: 1 })
    expect((await current('core.knows')).description).toBe('Someone I have actually met.')
  })
})
