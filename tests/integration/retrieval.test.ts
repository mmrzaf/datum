import {
  createSavedQuery,
  deleteSavedQuery,
  getSavedQuery,
  listSavedQueries,
  runCommands,
  updateSavedQuery,
} from '@datum/application'
import { semanticQuerySchema } from '@datum/contracts'
import type { DatabaseHandle } from '@datum/database'
import { pathTool, traverseTool } from '@datum/intelligence'
import {
  buildTimeline,
  executeQuery,
  type GraphContext,
  type QueryContext,
  refreshSearchDocuments,
  searchKnowledge,
  traverseGraph,
} from '@datum/query'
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

function queryContext(): QueryContext {
  return {
    db: handle.db,
    ownerEntityId: world.ownerId,
    timezone: world.context.timezone,
    locale: world.context.locale,
    baseCurrency: 'EUR',
  }
}
function graphContext(): GraphContext {
  return queryContext()
}

async function seedRetrievalWorld() {
  const created = await runCommands(world.context, {
    idempotencyKey: 'retrieval-create',
    commands: [
      {
        kind: 'createEntity',
        label: 'Daniel',
        typeKeys: ['core.person'],
        description: 'Embedded systems engineer',
      },
      { kind: 'createEntity', label: 'Embedded systems', typeKeys: ['core.skill'] },
      { kind: 'createEntity', label: 'Hardware project', typeKeys: ['core.project'] },
      { kind: 'createEntity', label: 'Weekly sync', typeKeys: ['core.meeting'] },
    ],
  })
  const ids = Object.fromEntries(
    created.affectedObjects.filter((o) => o.kind === 'entity').map((o) => [o.label, o.id]),
  )
  await runCommands(world.context, {
    idempotencyKey: 'retrieval-relations',
    commands: [
      {
        kind: 'recordRelation',
        typeKey: 'core.expertise',
        roles: { person: { entityId: ids.Daniel! }, skill: { entityId: ids['Embedded systems']! } },
        basis: 'reported',
        status: 'accepted',
        modality: 'actual',
        polarity: 'positive',
      },
      {
        kind: 'recordRelation',
        typeKey: 'core.involvement',
        roles: {
          agent: { entityId: ids.Daniel! },
          subject: { entityId: ids['Hardware project']! },
        },
        basis: 'stated',
        status: 'accepted',
        modality: 'possible',
        polarity: 'positive',
      },
      {
        kind: 'recordProperty',
        subjectId: ids['Weekly sync']!,
        propertyKey: 'core.occurred_at',
        value: { kind: 'date', value: '2024-05-10', precision: 'day' },
        basis: 'stated',
        status: 'accepted',
        modality: 'actual',
        polarity: 'positive',
      },
    ],
  })
  return ids
}

describe('retrieval, graph, timeline and views', () => {
  it('indexes and searches canonical documents', async () => {
    const ids = await seedRetrievalWorld()
    await refreshSearchDocuments(handle.db)
    const results = await searchKnowledge(handle.db, {
      query: 'Daniel embedded',
      mode: 'lexical',
      limit: 10,
    })
    expect(results.hits.some((hit) => hit.id === ids.Daniel)).toBe(true)
    const sourceHit = await searchKnowledge(handle.db, {
      query: 'Hardware project',
      mode: 'lexical',
    })
    expect(sourceHit.hits.some((hit) => hit.id === ids['Hardware project'])).toBe(true)
  })

  it('puts the thing whose name begins with what was typed first', async () => {
    await runCommands(world.context, {
      idempotencyKey: 'name-first-search',
      commands: [
        {
          kind: 'createEntity',
          label: 'Letter to Marla about marla marla',
          typeKeys: ['core.task'],
        },
        { kind: 'createEntity', label: 'Marla Quint', typeKeys: ['core.person'] },
      ],
    })
    await refreshSearchDocuments(handle.db)
    const { hits } = await searchKnowledge(handle.db, { query: 'marla', mode: 'lexical' })
    expect(hits[0]?.label).toBe('Marla Quint')
    expect(hits).toHaveLength(2)
  })

  it('traverses role-aware relations with a relation hub and bounds', async () => {
    const ids = await seedRetrievalWorld()
    const graph = await traverseGraph(graphContext(), {
      from: [ids.Daniel!],
      depth: 2,
      limits: { nodes: 30, relations: 40 },
    })
    expect(graph.nodes.some((node) => node.id === ids.Daniel)).toBe(true)
    expect(graph.nodes.some((node) => node.kind === 'relation')).toBe(true)
    expect(graph.nodes.some((node) => node.id === ids['Embedded systems'])).toBe(true)
    expect(graph.truncated).toBe(false)
    const bounded = await traverseGraph(graphContext(), {
      from: [ids.Daniel!],
      depth: 2,
      limits: { nodes: 2, relations: 1 },
    })
    expect(bounded.truncated).toBe(true)
    expect(bounded.nodes.length).toBeLessThanOrEqual(2)
    expect(
      bounded.edges.every(
        (edge) =>
          bounded.nodes.some((node) => node.id === edge.from) &&
          bounded.nodes.some((node) => node.id === edge.to),
      ),
    ).toBe(true)
  })

  it('keeps the best-connected parts of a graph that has to be cut short', async () => {
    const created = await runCommands(world.context, {
      idempotencyKey: 'hub-create',
      commands: [
        { kind: 'createEntity', label: 'Mira', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Quiet side project', typeKeys: ['core.project'] },
        { kind: 'createEntity', label: 'Busy studio project', typeKeys: ['core.project'] },
        ...['Ana', 'Bo', 'Cy', 'Di', 'Ed'].map((label) => ({
          kind: 'createEntity' as const,
          label,
          typeKeys: ['core.person'],
        })),
      ],
    })
    const ids = Object.fromEntries(
      created.affectedObjects.filter((o) => o.kind === 'entity').map((o) => [o.label, o.id]),
    )
    const involve = (
      agent: string,
      subject: string,
      modality: 'actual' | 'possible' = 'actual',
    ) => ({
      kind: 'recordRelation' as const,
      typeKey: 'core.involvement',
      roles: { agent: { entityId: ids[agent]! }, subject: { entityId: ids[subject]! } },
      basis: 'stated' as const,
      status: 'accepted' as const,
      modality,
      polarity: 'positive' as const,
    })
    await runCommands(world.context, {
      idempotencyKey: 'hub-relations',
      commands: [
        involve('Mira', 'Quiet side project'),
        involve('Mira', 'Busy studio project'),
        ...['Ana', 'Bo', 'Cy', 'Di'].map((name) => involve(name, 'Busy studio project')),
        // Possibilities are outside the default view, so they must not make a project look busy.
        ...['Ana', 'Bo', 'Cy', 'Di', 'Ed'].map((name) =>
          involve(name, 'Quiet side project', 'possible'),
        ),
      ],
    })
    const cut = await traverseGraph(graphContext(), {
      from: [ids.Mira!],
      depth: 1,
      limits: { nodes: 30, relations: 1 },
    })
    expect(cut.truncated).toBe(true)
    expect(cut.nodes.some((node) => node.id === ids['Busy studio project'])).toBe(true)
    expect(cut.nodes.some((node) => node.id === ids['Quiet side project'])).toBe(false)
  })

  it('explains how two things connect and summarises a neighbourhood for the assistant', async () => {
    const created = await runCommands(world.context, {
      idempotencyKey: 'path-create',
      commands: [
        { kind: 'createEntity', label: 'Noor', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Lantern project', typeKeys: ['core.project'] },
        { kind: 'createEntity', label: 'Harbor project', typeKeys: ['core.project'] },
      ],
    })
    const ids = Object.fromEntries(
      created.affectedObjects.filter((o) => o.kind === 'entity').map((o) => [o.label, o.id]),
    )
    const involve = (subject: string) => ({
      kind: 'recordRelation' as const,
      typeKey: 'core.involvement',
      roles: { agent: { entityId: ids.Noor! }, subject: { entityId: ids[subject]! } },
      basis: 'stated' as const,
      status: 'accepted' as const,
      modality: 'actual' as const,
      polarity: 'positive' as const,
    })
    await runCommands(world.context, {
      idempotencyKey: 'path-relations',
      commands: [involve('Lantern project'), involve('Harbor project')],
    })

    const path = await pathTool(world.context, {
      from: ids['Lantern project']!,
      to: ids['Harbor project']!,
    })
    expect(path.payload).toMatchObject({ connected: true, throughOwner: false })
    const steps = (path.payload as { steps: Array<{ to: { label: string } }> }).steps
    expect(steps.map((step) => step.to.label)).toEqual(['Noor', 'Harbor project'])

    const around = await traverseTool(world.context, { objectId: ids.Noor!, depth: 1 })
    const overview = (around.payload as { overview: { keyItems: Array<{ label: string }> } })
      .overview
    expect(overview.keyItems[0]?.label).toBe('Noor')
  })

  it('shows the assistant ended connections only when it asks about the past', async () => {
    const created = await runCommands(world.context, {
      idempotencyKey: 'past-create',
      commands: [
        { kind: 'createEntity', label: 'Wren Hollis', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Old dockyard', typeKeys: ['core.organization'] },
      ],
    })
    const ids = Object.fromEntries(
      created.affectedObjects.filter((o) => o.kind === 'entity').map((o) => [o.label, o.id]),
    )
    await runCommands(world.context, {
      idempotencyKey: 'past-job',
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.employment',
          roles: {
            employee: { entityId: ids['Wren Hollis']! },
            employer: { entityId: ids['Old dockyard']! },
          },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
          validity: {
            kind: 'interval',
            from: { kind: 'date', value: '2016', precision: 'year' },
            to: { kind: 'date', value: '2019', precision: 'year' },
          },
        },
      ],
    })
    const reached = async (past: boolean) =>
      (await traverseTool(world.context, { objectId: ids['Wren Hollis']!, past })).objectIds
    expect(await reached(false)).not.toContain(ids['Old dockyard'])
    expect(await reached(true)).toContain(ids['Old dockyard'])
  })

  it('builds occurrence and recorded timelines', async () => {
    await seedRetrievalWorld()
    const occurrence = await buildTimeline(queryContext(), {
      mode: 'occurrence',
      from: '2024-01-01',
      to: '2024-12-31',
      limit: 50,
    })
    expect(occurrence.items.some((item) => item.title === 'Weekly sync')).toBe(true)
    const recorded = await buildTimeline(queryContext(), { mode: 'recorded', limit: 50 })
    expect(recorded.items.length).toBeGreaterThan(0)
    // Each thing once, when it was first saved, and never the types that describe it.
    expect(new Set(recorded.items.map((item) => item.object.id)).size).toBe(recorded.items.length)
    expect(recorded.items.every((item) => ['entity', 'source'].includes(item.object.kind))).toBe(
      true,
    )
    // With no range, the whole past is there, and the latest when not all of it fits.
    const all = await buildTimeline(queryContext(), { mode: 'occurrence' })
    expect(all.items.map((item) => item.title)).toContain('Weekly sync')
    const last = await buildTimeline(queryContext(), { mode: 'occurrence', limit: 1 })
    expect(last.items[0]?.id).toBe(all.items.at(-1)?.id)
  })

  it('paginates deterministically with a cursor tied to the query snapshot', async () => {
    await runCommands(world.context, {
      idempotencyKey: 'pagination-create',
      commands: [
        { kind: 'createEntity', label: 'Person 1', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Person 2', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Person 3', typeKeys: ['core.person'] },
      ],
    })
    const query = semanticQuerySchema.parse({
      version: 1,
      patterns: [{ kind: 'entity', bind: 'p', types: ['core.person'] }],
      select: [{ kind: 'object', term: { kind: 'var', name: 'p' }, as: 'p' }],
      orderBy: [{ by: 'p', direction: 'asc' }],
      limit: 1,
    })
    const first = await executeQuery({ context: queryContext(), query })
    expect(first.data).toHaveLength(1)
    expect(first.metadata.hasMore).toBe(true)
    expect(first.metadata.nextCursor).toBeTruthy()
    const second = await executeQuery({
      context: queryContext(),
      query: { ...query, cursor: first.metadata.nextCursor! },
    })
    expect(second.data[0]?.p).not.toEqual(first.data[0]?.p)
    const stale = await executeQuery({
      context: queryContext(),
      query: {
        ...query,
        cursor: first.metadata.nextCursor!,
        scope: {
          assertions: 'all',
          modality: 'any',
          includeUnknownValidity: true,
          includeNegative: true,
          perspective: 'everyone',
        },
      },
    }).catch((error: Error) => error)
    expect(stale).toBeInstanceOf(Error)
  })

  it('creates, updates, lists and deletes a saved view', async () => {
    await seedRetrievalWorld()
    const view = await createSavedQuery(handle.db, {
      name: 'People',
      query: {
        version: 1,
        patterns: [{ kind: 'entity', bind: 'p', types: ['core.person'] }],
        select: [{ kind: 'object', term: { kind: 'var', name: 'p' }, as: 'p' }],
      },
      presentation: { type: 'table' },
    })
    expect((await listSavedQueries(handle.db)).map((item) => item.name)).toContain('People')
    const updated = await updateSavedQuery(handle.db, view.id, {
      name: 'People updated',
      query: {
        version: 1,
        patterns: [{ kind: 'entity', bind: 'p', types: ['core.person'] }],
        select: [{ kind: 'object', term: { kind: 'var', name: 'p' }, as: 'p' }],
      },
      presentation: { type: 'table' },
    })
    expect(updated.name).toBe('People updated')
    expect(await getSavedQuery(handle.db, view.id)).not.toBeNull()
    await deleteSavedQuery(handle.db, view.id)
    expect(await getSavedQuery(handle.db, view.id)).toBeNull()
  })
})
