import { runCommands } from '@datum/application'
import type { DatabaseHandle } from '@datum/database'
import { dedupeRelations } from '@datum/intelligence'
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

async function idsByLabel(labels: string[]): Promise<Map<string, string>> {
  const rows = await sql<{ id: string; label: string }>`
    SELECT id, label FROM v_object_label
     WHERE label IN (${sql.join(
       labels.map((label) => sql`${label}`),
       sql`, `,
     )})
  `.execute(handle.db)
  return new Map(rows.rows.map((row) => [row.label, row.id]))
}

describe('relation cleanup', () => {
  it('retracts duplicate relations and keeps one survivor', async () => {
    await runCommands(world.context, {
      idempotencyKey: 'dedupe-cleanup-entities',
      commands: [
        { kind: 'createEntity', label: 'Cleanup Person', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Cleanup Friend', typeKeys: ['core.person'] },
      ],
    })
    const ids = await idsByLabel(['Cleanup Person', 'Cleanup Friend'])
    const person = ids.get('Cleanup Person')
    const friend = ids.get('Cleanup Friend')
    expect(person).toBeTruthy()
    expect(friend).toBeTruthy()
    if (!person || !friend) return

    for (const key of ['dedupe-cleanup-a', 'dedupe-cleanup-b']) {
      await runCommands(world.context, {
        idempotencyKey: key,
        commands: [
          {
            kind: 'recordRelation',
            typeKey: 'core.friendship',
            roles: {
              person: { entityId: person },
              friend: { entityId: friend },
            },
            basis: 'stated',
            status: 'accepted',
            modality: 'actual',
            polarity: 'positive',
          },
        ],
      })
    }

    const before = await sql<{ count: string }>`
      SELECT count(*)::text AS count
        FROM relations r
        JOIN definitions d ON d.id = r.definition_id
       WHERE d.key = 'core.friendship'
    `.execute(handle.db)
    expect(before.rows[0]?.count).toBe('2')

    const report = await dedupeRelations(world.context)
    expect(report.groups).toBe(1)
    expect(report.mergedRelations).toBe(1)

    const current = await sql<{ count: string }>`
      SELECT count(*)::text AS count
        FROM relations r
        JOIN definitions d ON d.id = r.definition_id
        JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
        JOIN propositions p ON p.relation_revision_id = rr.id AND p.kind = 'relation'
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
       WHERE d.key = 'core.friendship' AND ar.status <> 'retracted'
    `.execute(handle.db)
    expect(current.rows[0]?.count).toBe('1')
  })
})
