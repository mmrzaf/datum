import { captureSource, getObjectDetail, objectDossier, runCommands } from '@datum/application'
import type { DatabaseHandle } from '@datum/database'
import { traverseGraph } from '@datum/query'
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

const note = (text: string, recordedAt: string) =>
  captureSource(world.context, {
    text,
    sourceKind: 'capture',
    interpret: false,
    recordedAt,
    idempotencyKey: `graph-people-${crypto.randomUUID()}`,
  })

const graphOf = (from: string, perspective?: 'owner' | 'everyone') =>
  traverseGraph(
    {
      db: handle.db,
      ownerEntityId: world.ownerId,
      timezone: world.context.timezone,
      locale: world.context.locale,
      baseCurrency: world.context.baseCurrency,
    },
    { from: [from], depth: 1, ...(perspective ? { scope: { perspective } } : {}) },
  )

describe('people in the graph', () => {
  it('says what each item is at root and how many notes speak of it', async () => {
    const created = await runCommands(world.context, {
      idempotencyKey: `graph-people-setup-${crypto.randomUUID()}`,
      commands: [
        { kind: 'createEntity', label: 'Ilka Brandt', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Otto Venn', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Kettle Club', typeKeys: ['core.group'] },
      ],
    })
    const id = (label: string) => created.affectedObjects.find((o) => o.label === label)!.id
    const [ilka, otto, club] = [id('Ilka Brandt'), id('Otto Venn'), id('Kettle Club')]

    const first = await note('Ilka knows Otto from school.', '2025-03-01T09:00:00.000Z')
    const second = await note('Ilka joined the Kettle Club.', '2025-06-10T18:30:00.000Z')
    const third = await note('Otto says Ilka left the club.', '2025-09-02T08:00:00.000Z')
    await runCommands(world.context, {
      idempotencyKey: `graph-people-facts-${crypto.randomUUID()}`,
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.knows',
          roles: { subject: { entityId: ilka }, contact: { entityId: otto } },
          basis: 'reported',
          status: 'accepted',
          evidence: [
            {
              sourceRevisionId: first.sourceRevisionId,
              excerpt: 'Ilka knows Otto',
              relation: 'supports',
            },
          ],
        },
        {
          kind: 'recordRelation',
          typeKey: 'core.membership',
          roles: { member: { entityId: ilka }, organization: { entityId: club } },
          basis: 'reported',
          status: 'accepted',
          evidence: [
            {
              sourceRevisionId: second.sourceRevisionId,
              excerpt: 'Ilka joined the Kettle Club',
              relation: 'supports',
            },
          ],
        },
        {
          // Otto's word, not the owner's: it does not count in the owner's picture.
          kind: 'recordRelation',
          typeKey: 'core.membership',
          roles: { member: { entityId: otto }, organization: { entityId: club } },
          basis: 'reported',
          status: 'accepted',
          assertedById: otto,
          evidence: [
            {
              sourceRevisionId: third.sourceRevisionId,
              excerpt: 'Otto says',
              relation: 'supports',
            },
          ],
        },
      ],
    })

    const graph = await graphOf(ilka)
    const node = (nodeId: string) => graph.nodes.find((entry) => entry.id === nodeId)
    expect(node(ilka)).toMatchObject({
      nature: 'person',
      mentions: 2,
      lastMentioned: '2025-06-10T18:30:00.000Z',
    })
    // A group is an organization at root, through the type hierarchy.
    expect(node(club)).toMatchObject({ nature: 'organization', mentions: 1 })
    expect(node(otto)).toMatchObject({ nature: 'person', mentions: 1 })
    // Knowing someone is between people as people; belonging to a club is not.
    const relations = graph.nodes.filter((entry) => entry.kind === 'relation')
    expect(relations.find((entry) => entry.relationTypeKey === 'core.knows')?.interpersonal).toBe(
      true,
    )
    expect(
      relations.find((entry) => entry.relationTypeKey === 'core.membership')?.interpersonal,
    ).toBeUndefined()

    const everyone = await graphOf(otto, 'everyone')
    expect(everyone.nodes.find((entry) => entry.id === otto)?.mentions).toBe(2)

    // The page dates someone by the notes about them, written months before they were stored.
    const detail = await getObjectDetail(world.context, otto)
    expect(detail?.entity?.noted).toEqual({
      notes: 2,
      first: '2025-03-01T09:00:00.000Z',
      last: '2025-09-02T08:00:00.000Z',
    })
    // A connection's own page says who takes part in it.
    const knows = detail?.relations.find((entry) => entry.typeKey === 'core.knows')
    const connection = await getObjectDetail(world.context, knows?.relationId as string)
    expect(connection?.relation?.roles.map((role) => role.display).sort()).toEqual([
      'Ilka Brandt',
      'Otto Venn',
    ])
    const dossier = await objectDossier(world.context, otto)
    expect(dossier?.recentSources.map((source) => source.createdAt)).toEqual([
      '2025-09-02T08:00:00.000Z',
      '2025-03-01T09:00:00.000Z',
    ])
  })
})
