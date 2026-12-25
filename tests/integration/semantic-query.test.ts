import { captureSource, runCommands, runSavedView, runSemanticQuery } from '@datum/application'
import { type SavedQueryView, semanticQuerySchema } from '@datum/contracts'
import type { DatabaseHandle } from '@datum/database'
import { QUERY_TOOL_SCHEMA } from '@datum/intelligence'
import {
  encodeCursor,
  executeQuery,
  type QueryContext,
  refreshSearchDocuments,
  traverseGraph,
} from '@datum/query'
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

function queryContext(): QueryContext {
  return {
    db: handle.db,
    ownerEntityId: world.ownerId,
    timezone: world.context.timezone,
    locale: world.context.locale,
    baseCurrency: 'EUR',
  }
}

function query(value: unknown) {
  return semanticQuerySchema.parse(value)
}

async function currentSeq(): Promise<number> {
  const row = await sql<{ seq: string }>`
    SELECT COALESCE(max(committed_seq), 0)::text AS seq FROM changesets
  `.execute(handle.db)
  return Number(row.rows[0]?.seq ?? '0')
}

async function createEntities(labels: Array<{ label: string; typeKeys?: string[] }>) {
  const outcome = await runCommands(world.context, {
    idempotencyKey: `entities-${crypto.randomUUID()}`,
    commands: labels.map((item) => ({
      kind: 'createEntity' as const,
      label: item.label,
      typeKeys: item.typeKeys ?? [],
    })),
  })
  return Object.fromEntries(
    outcome.affectedObjects
      .filter((object) => object.kind === 'entity')
      .map((object) => [object.label, object.id]),
  )
}

describe('semantic scope, graph visibility and relation revisions', () => {
  it('resolves modality any and arrays consistently instead of splitting the string', async () => {
    const ids = await createEntities([{ label: 'Scope person', typeKeys: ['core.person'] }])
    const person = ids['Scope person']!
    await runCommands(world.context, {
      idempotencyKey: 'scope-claims',
      commands: [
        {
          kind: 'recordProperty',
          subjectId: person,
          propertyKey: 'core.description',
          value: { kind: 'text', value: 'actual claim' },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
        {
          kind: 'recordProperty',
          subjectId: person,
          propertyKey: 'core.description',
          value: { kind: 'text', value: 'possible claim' },
          basis: 'assumed',
          status: 'accepted',
          modality: 'possible',
          polarity: 'positive',
        },
      ],
    })
    const base = {
      version: 1,
      patterns: [{ kind: 'entity', bind: 'item' }],
      where: {
        kind: 'text',
        term: { kind: 'var', name: 'item' },
        query: 'Scope person',
      },
      select: [
        { kind: 'object', term: { kind: 'var', name: 'item' }, as: 'item' },
        {
          kind: 'property',
          subject: { kind: 'var', name: 'item' },
          property: 'core.description',
          aggregate: 'collect',
          as: 'descriptions',
        },
      ],
    }
    const actual = await executeQuery({ context: queryContext(), query: query(base) })
    expect(actual.metadata.resolvedScope.modalities).toEqual(['actual'])
    expect(JSON.stringify(actual.data)).not.toContain('possible claim')

    const possible = await executeQuery({
      context: queryContext(),
      query: query({ ...base, scope: { modality: 'possible' } }),
    })
    expect(possible.metadata.resolvedScope.modalities).toEqual(['possible'])
    expect(JSON.stringify(possible.data)).toContain('possible claim')

    const any = await executeQuery({
      context: queryContext(),
      query: query({ ...base, scope: { modality: 'any' } }),
    })
    expect(any.metadata.resolvedScope.modalities).toBe('any')
    expect(JSON.stringify(any.data)).toContain('possible claim')
    expect(JSON.stringify(any.data)).toContain('actual claim')

    const both = await executeQuery({
      context: queryContext(),
      query: query({ ...base, scope: { modality: ['actual', 'possible'] } }),
    })
    expect(both.metadata.resolvedScope.modalities).toEqual(['actual', 'possible'])
    expect(JSON.stringify(both.data)).toContain('possible claim')
  })

  it('honours assertion, modality, polarity and retraction scope in graph traversal', async () => {
    const ids = await createEntities([
      { label: 'Graph person', typeKeys: ['core.person'] },
      { label: 'Graph skill', typeKeys: ['core.skill'] },
      { label: 'Graph project', typeKeys: ['core.project'] },
    ])
    const person = ids['Graph person']!
    await runCommands(world.context, {
      idempotencyKey: 'graph-relations',
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.expertise',
          roles: { person: { entityId: person }, skill: { entityId: ids['Graph skill']! } },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
        {
          kind: 'recordRelation',
          typeKey: 'core.involvement',
          roles: { agent: { entityId: person }, subject: { entityId: ids['Graph project']! } },
          basis: 'assumed',
          status: 'unverified',
          modality: 'possible',
          polarity: 'negative',
        },
      ],
    })
    const accepted = await traverseGraph(queryContext(), {
      from: [person],
      depth: 1,
      scope: { assertions: 'accepted', modality: 'actual' },
    })
    expect(accepted.nodes.some((node) => node.id === ids['Graph skill'])).toBe(true)
    expect(accepted.nodes.some((node) => node.id === ids['Graph project'])).toBe(false)

    const everything = await traverseGraph(queryContext(), {
      from: [person],
      depth: 1,
      scope: {
        assertions: 'unverified',
        modality: 'any',
        includeNegative: true,
      },
    })
    expect(everything.nodes.some((node) => node.id === ids['Graph project'])).toBe(false)
    expect(everything.warnings.some((warning) => warning.code === 'GRAPH_POSITIVE_ONLY')).toBe(true)
    expect(everything.scope.modality).toBe('any')
  })

  it('resolves historical relation participants from the revision the assertion supported', async () => {
    const ids = await createEntities([
      { label: 'Historic person', typeKeys: ['core.person'] },
      { label: 'First skill', typeKeys: ['core.skill'] },
      { label: 'Second skill', typeKeys: ['core.skill'] },
    ])
    const created = await runCommands(world.context, {
      idempotencyKey: 'historic-relation',
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.expertise',
          roles: {
            person: { entityId: ids['Historic person']! },
            skill: { entityId: ids['First skill']! },
          },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    })
    const relation = created.affectedObjects.find((object) => object.kind === 'relation')!
    const cutoff = await currentSeq()
    await runCommands(world.context, {
      idempotencyKey: 'historic-revision',
      commands: [
        {
          kind: 'reviseRelation',
          relationId: relation.id,
          expectedRevision: 1,
          roles: {
            person: { entityId: ids['Historic person']! },
            skill: { entityId: ids['Second skill']! },
          },
        },
      ],
    })
    const selection = {
      version: 1,
      patterns: [
        {
          kind: 'relation',
          bind: 'expertise',
          type: 'core.expertise',
          roles: { person: { kind: 'object', id: ids['Historic person']! } },
        },
      ],
      select: [
        { kind: 'object', term: { kind: 'var', name: 'expertise' }, as: 'relation' },
        { kind: 'role', relation: { kind: 'var', name: 'expertise' }, role: 'skill', as: 'skills' },
      ],
    }
    const current = await executeQuery({
      context: queryContext(),
      query: query(selection),
    })
    expect(JSON.stringify(current.data)).toContain(ids['Second skill']!)
    expect(JSON.stringify(current.data)).not.toContain(ids['First skill']!)

    const historical = await executeQuery({
      context: queryContext(),
      query: query({ ...selection, scope: { knownAt: { seq: cutoff } } }),
    })
    expect(historical.metadata.snapshot.current).toBe(false)
    expect(JSON.stringify(historical.data)).toContain(ids['First skill']!)
    expect(JSON.stringify(historical.data)).not.toContain(ids['Second skill']!)

    const graph = await traverseGraph(queryContext(), {
      from: [ids['Historic person']!],
      depth: 1,
      scope: { knownAt: { seq: cutoff } },
    })
    expect(graph.nodes.some((node) => node.id === ids['First skill'])).toBe(true)
    expect(graph.nodes.some((node) => node.id === ids['Second skill'])).toBe(false)
  })

  it('returns evidence from the assertion revision that supported the historical result', async () => {
    const first = await captureSource(world.context, {
      text: 'Baseline: the record says embedded systems.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'evidence-first',
    })
    const second = await captureSource(world.context, {
      text: 'Correction: the record now says hardware systems.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'evidence-second',
    })
    const ids = await createEntities([{ label: 'Evidence person', typeKeys: ['core.person'] }])
    const claim = await runCommands(world.context, {
      idempotencyKey: 'evidence-claim',
      commands: [
        {
          kind: 'recordProperty',
          subjectId: ids['Evidence person']!,
          propertyKey: 'core.description',
          value: { kind: 'text', value: 'embedded systems' },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
          evidence: [
            {
              sourceRevisionId: first.sourceRevisionId,
              excerpt: 'the record says embedded systems',
            },
          ],
        },
      ],
    })
    const assertion = claim.affectedObjects.find((object) => object.kind === 'assertion')!
    const cutoff = await currentSeq()
    await runCommands(world.context, {
      idempotencyKey: 'evidence-revision',
      commands: [
        {
          kind: 'reviseAssertion',
          assertionId: assertion.id,
          expectedRevision: 1,
          replacementValue: { kind: 'text', value: 'hardware systems' },
          evidence: [
            {
              sourceRevisionId: second.sourceRevisionId,
              excerpt: 'the record now says hardware systems',
            },
          ],
        },
      ],
    })
    const selection = {
      version: 1,
      patterns: [{ kind: 'entity', bind: 'item', types: ['core.person'] }],
      select: [
        { kind: 'object', term: { kind: 'var', name: 'item' }, as: 'item' },
        {
          kind: 'property',
          subject: { kind: 'var', name: 'item' },
          property: 'core.description',
          as: 'description',
        },
      ],
    }
    const historical = await executeQuery({
      context: queryContext(),
      query: query({ ...selection, scope: { knownAt: { seq: cutoff } } }),
    })
    expect(historical.evidence.length).toBeGreaterThan(0)
    expect(historical.evidence.every((item) => item.sourceId === first.sourceId)).toBe(true)
    expect(historical.evidence[0]?.assertionRevisionId).toBeTruthy()

    const current = await executeQuery({
      context: queryContext(),
      query: query(selection),
    })
    expect(current.evidence.some((item) => item.sourceId === second.sourceId)).toBe(true)
    expect(current.evidence.some((item) => item.sourceId === first.sourceId)).toBe(false)
  })

  it('attributes evidence only to the assertions that produced the row', async () => {
    const aliceSource = await captureSource(world.context, {
      text: 'Alice source text about gardens.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'lineage-alice',
    })
    const bobSource = await captureSource(world.context, {
      text: 'Bob source text about engines.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'lineage-bob',
    })
    const ids = await createEntities([
      { label: 'Lineage Alice', typeKeys: ['core.person'] },
      { label: 'Lineage Bob', typeKeys: ['core.person'] },
    ])
    await runCommands(world.context, {
      idempotencyKey: 'lineage-claims',
      commands: [
        {
          kind: 'recordProperty',
          subjectId: ids['Lineage Alice']!,
          propertyKey: 'core.description',
          value: { kind: 'text', value: 'gardener' },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
          evidence: [{ sourceRevisionId: aliceSource.sourceRevisionId, excerpt: 'about gardens' }],
        },
        {
          kind: 'recordProperty',
          subjectId: ids['Lineage Bob']!,
          propertyKey: 'core.description',
          value: { kind: 'text', value: 'mechanic' },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
          evidence: [{ sourceRevisionId: bobSource.sourceRevisionId, excerpt: 'about engines' }],
        },
      ],
    })
    const result = await executeQuery({
      context: queryContext(),
      query: query({
        version: 1,
        patterns: [{ kind: 'entity', bind: 'person', types: ['core.person'] }],
        where: {
          kind: 'compare',
          op: 'eq',
          left: { kind: 'object', id: ids['Lineage Alice']! },
          right: { kind: 'var', name: 'person' },
        },
        select: [
          { kind: 'object', term: { kind: 'var', name: 'person' }, as: 'person' },
          {
            kind: 'property',
            subject: { kind: 'var', name: 'person' },
            property: 'core.description',
            as: 'description',
          },
        ],
      }),
    })
    expect(result.data).toHaveLength(1)
    expect(result.lineage[0]?.byAlias['projection:description']?.length).toBe(1)
    expect(result.evidence.length).toBeGreaterThan(0)
    expect(result.evidence.every((item) => item.sourceId === aliceSource.sourceId)).toBe(true)
    expect(result.evidence.some((item) => item.sourceId === bobSource.sourceId)).toBe(false)
  })

  it('loads a historical catalog instead of reinterpreting old data with current definitions', async () => {
    const created = await runCommands(world.context, {
      idempotencyKey: 'catalog-create',
      commands: [
        {
          kind: 'createDefinition',
          definitionKind: 'property',
          key: 'test.mood',
          label: 'Mood',
          description: 'A feeling',
          body: { valueKinds: ['text'], cardinality: 'one' },
        },
      ],
    })
    const definition = created.affectedObjects.find((object) => object.kind === 'definition')!
    const cutoff = await currentSeq()
    await runCommands(world.context, {
      idempotencyKey: 'catalog-revise',
      commands: [
        {
          kind: 'reviseDefinition',
          definitionId: definition.id,
          expectedRevision: 1,
          label: 'Current mood',
          description: 'A feeling, revised',
          body: { valueKinds: ['text'], cardinality: 'one' },
          status: 'active',
          note: 'Rename for clarity',
        },
      ],
    })
    const historical = await executeQuery({
      context: queryContext(),
      query: query({
        version: 1,
        patterns: [{ kind: 'entity', bind: 'item' }],
        select: [{ kind: 'object', term: { kind: 'var', name: 'item' }, as: 'item' }],
        scope: { knownAt: { seq: cutoff } },
      }),
    })
    const current = await executeQuery({
      context: queryContext(),
      query: query({
        version: 1,
        patterns: [{ kind: 'entity', bind: 'item' }],
        select: [{ kind: 'object', term: { kind: 'var', name: 'item' }, as: 'item' }],
      }),
    })
    expect(historical.metadata.snapshot.catalogRevision).toBeLessThan(
      current.metadata.snapshot.catalogRevision,
    )
    expect(historical.metadata.snapshot.catalogHash).not.toBe(current.metadata.snapshot.catalogHash)
  })

  it('rejects a definition revision that invalidates existing values', async () => {
    const created = await runCommands(world.context, {
      idempotencyKey: 'compat-create',
      commands: [
        {
          kind: 'createDefinition',
          definitionKind: 'property',
          key: 'test.rating',
          label: 'Rating',
          description: 'A textual rating',
          body: { valueKinds: ['text'], cardinality: 'one' },
        },
      ],
    })
    const definition = created.affectedObjects.find((object) => object.kind === 'definition')!
    const entities = await createEntities([{ label: 'Rated person', typeKeys: ['core.person'] }])
    await runCommands(world.context, {
      idempotencyKey: 'compat-claim',
      commands: [
        {
          kind: 'recordProperty',
          subjectId: entities['Rated person']!,
          propertyKey: 'test.rating',
          value: { kind: 'text', value: 'excellent' },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    })
    await expect(
      runCommands(world.context, {
        idempotencyKey: 'compat-revise',
        commands: [
          {
            kind: 'reviseDefinition',
            definitionId: definition.id,
            expectedRevision: 1,
            label: 'Rating',
            description: 'Now numeric',
            body: { valueKinds: ['integer'], cardinality: 'one' },
            status: 'active',
            note: 'Narrow the value kind',
          },
        ],
      }),
    ).rejects.toMatchObject({ code: 'DEFINITION_INCOMPATIBLE' })
  })

  it('returns descendants for includeSubtypes and not ancestors', async () => {
    await runCommands(world.context, {
      idempotencyKey: 'subtype-definitions',
      commands: [
        {
          kind: 'createDefinition',
          definitionKind: 'entity_type',
          key: 'test.agent',
          label: 'Test agent',
          description: 'A parent type',
          body: { parents: [] },
        },
        {
          kind: 'createDefinition',
          definitionKind: 'entity_type',
          key: 'test.colleague',
          label: 'Test colleague',
          description: 'A child type',
          body: { parents: ['test.agent'] },
        },
      ],
    })
    const ids = await createEntities([{ label: 'Subtype person', typeKeys: ['test.colleague'] }])
    const base = {
      version: 1,
      patterns: [{ kind: 'entity', bind: 'item', types: ['test.agent'], includeSubtypes: true }],
      select: [{ kind: 'object', term: { kind: 'var', name: 'item' }, as: 'item' }],
    }
    const withChildren = await executeQuery({
      context: queryContext(),
      query: query(base),
    })
    expect(withChildren.data).toHaveLength(1)
    expect(JSON.stringify(withChildren.data)).toContain(ids['Subtype person']!)
    const exact = await executeQuery({
      context: queryContext(),
      query: query({
        ...base,
        patterns: [{ kind: 'entity', bind: 'item', types: ['test.agent'] }],
      }),
    })
    expect(exact.data).toHaveLength(0)
  })
})

describe('pagination, search requirements and saved-view projections', () => {
  it('pins the snapshot across pages, rejects stale cursors after deletion and orders deterministically', async () => {
    await createEntities([{ label: 'Page A' }, { label: 'Page B' }, { label: 'Page C' }])
    const selection = {
      version: 1,
      patterns: [{ kind: 'entity', bind: 'item' }],
      select: [
        { kind: 'object', term: { kind: 'var', name: 'item' }, as: 'item' },
        { kind: 'label', term: { kind: 'var', name: 'item' }, as: 'name' },
      ],
      orderBy: [{ by: 'name', direction: 'asc' }],
      limit: 2,
    }
    const first = await executeQuery({ context: queryContext(), query: query(selection) })
    expect(first.data).toHaveLength(2)
    expect(first.metadata.nextCursor).toBeTruthy()
    await createEntities([{ label: 'Page D' }])
    const second = await executeQuery({
      context: queryContext(),
      query: query({ ...selection, cursor: first.metadata.nextCursor }),
    })
    expect(second.metadata.snapshot.seq).toBe(first.metadata.snapshot.seq)
    const names = [...first.data, ...second.data].map((row) => row.name)
    expect(new Set(names).size).toBe(names.length)
    expect(names).not.toContain('Page D')

    const ids = await createEntities([{ label: 'Deletion target' }])
    const page = await executeQuery({
      context: queryContext(),
      query: query({ ...selection, limit: 1 }),
    })
    await runCommands(world.context, {
      idempotencyKey: 'delete-for-cursor',
      commands: [
        {
          kind: 'deleteObject',
          objectId: ids['Deletion target']!,
          mode: 'cascade',
          confirmDependents: true,
        },
      ],
    })
    await expect(
      executeQuery({
        context: queryContext(),
        query: query({ ...selection, cursor: page.metadata.nextCursor }),
      }),
    ).rejects.toMatchObject({ code: 'STALE_CURSOR' })
  })

  it('refuses to execute a query that requires search without prepared candidates', async () => {
    await createEntities([{ label: 'Search person', typeKeys: ['core.person'] }])
    await expect(
      executeQuery({
        context: queryContext(),
        query: query({
          version: 1,
          patterns: [{ kind: 'entity', bind: 'item', types: ['core.person'] }],
          search: { query: 'Search person', bind: 'item', mode: 'lexical' },
          select: [{ kind: 'object', term: { kind: 'var', name: 'item' }, as: 'item' }],
        }),
      }),
    ).rejects.toMatchObject({ code: 'QUERY_INVALID' })
  })

  it('keeps an empty saved timeline empty and never widens it to the whole dataset', async () => {
    const captured = await captureSource(world.context, {
      text: 'A timeline anchor event.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'timeline-source',
    })
    const ids = await createEntities([{ label: 'Timeline person', typeKeys: ['core.person'] }])
    await runCommands(world.context, {
      idempotencyKey: 'timeline-claim',
      commands: [
        {
          kind: 'recordProperty',
          subjectId: ids['Timeline person']!,
          propertyKey: 'core.occurred_at',
          value: { kind: 'date', value: '2024-03-04', precision: 'day' },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
          evidence: [{ sourceRevisionId: captured.sourceRevisionId, excerpt: 'timeline anchor' }],
        },
      ],
    })
    const view: SavedQueryView = {
      id: crypto.randomUUID(),
      name: 'Empty timeline',
      description: '',
      query: {
        version: 1,
        patterns: [{ kind: 'entity', bind: 'item', types: ['core.person'] }],
        search: { query: 'no such object anywhere', bind: 'item', mode: 'lexical' },
        select: [{ kind: 'object', term: { kind: 'var', name: 'item' }, as: 'item' }],
      },
      presentation: { type: 'timeline', timelineMode: 'occurrence' },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastRunAt: null,
      warnings: [],
    }
    const run = await runSavedView(world.context, view, {
      limits: { graphNodes: 50, statementTimeoutMs: 10_000, maxRows: 500 },
    })
    expect(run.kind).toBe('timeline')
    expect(run.timeline?.items).toEqual([])
    expect(run.timeline?.truncated).toBe(false)
    expect(run.query.data).toEqual([])
  })

  it('does not multiply projected rows or aggregates through unused relation joins', async () => {
    const ids = await createEntities([
      { label: 'Cardinality person', typeKeys: ['core.person'] },
      { label: 'Cardinality project A', typeKeys: ['core.project'] },
      { label: 'Cardinality project B', typeKeys: ['core.project'] },
    ])
    const person = ids['Cardinality person']!
    const projectA = ids['Cardinality project A']!
    const projectB = ids['Cardinality project B']!
    await runCommands(world.context, {
      idempotencyKey: 'cardinality-definition',
      commands: [
        {
          kind: 'createDefinition',
          definitionKind: 'property',
          key: 'test.score',
          label: 'Score',
          description: 'A test integer.',
          body: { valueKinds: ['integer'], cardinality: 'one' },
        },
      ],
    })
    await runCommands(world.context, {
      idempotencyKey: 'cardinality-data',
      commands: [
        {
          kind: 'recordProperty',
          subjectId: person,
          propertyKey: 'test.score',
          value: { kind: 'integer', value: '10' },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
        {
          kind: 'recordRelation',
          typeKey: 'core.related_to',
          roles: { subject: { entityId: person }, object: { entityId: projectA } },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
        {
          kind: 'recordRelation',
          typeKey: 'core.related_to',
          roles: { subject: { entityId: person }, object: { entityId: projectB } },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    })
    const patterns = [
      { kind: 'entity', bind: 'person', types: ['core.person'] },
      {
        kind: 'relation',
        type: 'core.related_to',
        roles: {
          subject: { kind: 'var', name: 'person' },
          object: { kind: 'var', name: 'project' },
        },
      },
      { kind: 'entity', bind: 'project', types: ['core.project'] },
    ]
    const rows = await executeQuery({
      context: queryContext(),
      query: query({
        version: 1,
        patterns,
        select: [{ kind: 'object', term: { kind: 'var', name: 'person' }, as: 'person' }],
      }),
    })
    expect(rows.data).toHaveLength(1)
    expect(rows.data[0]?.person).toMatchObject({ id: person })

    const aggregate = await executeQuery({
      context: queryContext(),
      query: query({
        version: 1,
        patterns,
        select: [{ kind: 'object', term: { kind: 'var', name: 'person' }, as: 'person' }],
        aggregates: [
          {
            fn: 'sum',
            as: 'total',
            operand: {
              kind: 'property',
              subject: { kind: 'var', name: 'person' },
              property: 'test.score',
            },
          },
        ],
      }),
    })
    expect(aggregate.data).toHaveLength(1)
    expect(String(aggregate.data[0]?.total)).toBe('10')
  })

  it('rejects ambiguous money aggregation and impossible aggregate operands', async () => {
    const ids = await createEntities([{ label: 'Aggregate person', typeKeys: ['core.person'] }])
    await runCommands(world.context, {
      idempotencyKey: 'aggregate-claim',
      commands: [
        {
          kind: 'recordProperty',
          subjectId: ids['Aggregate person']!,
          propertyKey: 'core.description',
          value: { kind: 'text', value: 'text only' },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    })
    await expect(
      executeQuery({
        context: queryContext(),
        query: query({
          version: 1,
          patterns: [{ kind: 'entity', bind: 'item', types: ['core.person'] }],
          select: [{ kind: 'object', term: { kind: 'var', name: 'item' }, as: 'item' }],
          aggregates: [
            {
              fn: 'sum',
              as: 'total',
              operand: {
                kind: 'property',
                subject: { kind: 'var', name: 'item' },
                property: 'core.description',
              },
            },
          ],
        }),
      }),
    ).rejects.toMatchObject({ code: 'QUERY_INVALID' })
  })

  it('uses a canonical hash-encoded cursor and rejects malformed cursors', async () => {
    const cursor = encodeCursor({ o: 0, h: 'a'.repeat(64), k: 0, v: '2024-01-01', w: '2024-01-02' })
    await expect(
      executeQuery({
        context: queryContext(),
        query: query({
          version: 1,
          patterns: [{ kind: 'entity', bind: 'item' }],
          cursor,
          select: [{ kind: 'object', term: { kind: 'var', name: 'item' }, as: 'item' }],
        }),
      }),
    ).rejects.toMatchObject({ code: 'STALE_CURSOR' })
    await expect(
      executeQuery({
        context: queryContext(),
        query: query({
          version: 1,
          patterns: [{ kind: 'entity', bind: 'item' }],
          cursor: 'not a cursor',
          select: [{ kind: 'object', term: { kind: 'var', name: 'item' }, as: 'item' }],
        }),
      }),
    ).rejects.toMatchObject({ code: 'STALE_CURSOR' })
  })
})

describe('unified query service', () => {
  it('deletes a revised entity without dangling assertion revisions', async () => {
    const ids = await createEntities([{ label: 'Delete me', typeKeys: ['core.person'] }])
    const claim = await runCommands(world.context, {
      idempotencyKey: 'delete-claim',
      commands: [
        {
          kind: 'recordProperty',
          subjectId: ids['Delete me']!,
          propertyKey: 'core.description',
          value: { kind: 'text', value: 'first' },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    })
    const assertion = claim.affectedObjects.find((object) => object.kind === 'assertion')!
    await runCommands(world.context, {
      idempotencyKey: 'delete-revision',
      commands: [
        {
          kind: 'reviseAssertion',
          assertionId: assertion.id,
          expectedRevision: 1,
          replacementValue: { kind: 'text', value: 'second' },
        },
      ],
    })
    await runCommands(world.context, {
      idempotencyKey: 'delete-entity',
      commands: [
        {
          kind: 'deleteObject',
          objectId: ids['Delete me']!,
          mode: 'cascade',
          confirmDependents: true,
        },
      ],
    })
    const leftovers = await sql<{ count: string }>`
      SELECT count(*)::text AS count FROM assertion_revisions WHERE assertion_id = ${assertion.id}::uuid
    `.execute(handle.db)
    expect(Number(leftovers.rows[0]?.count ?? '0')).toBe(0)
    const object = await handle.db
      .selectFrom('objects')
      .select('id')
      .where('id', '=', ids['Delete me']!)
      .executeTakeFirst()
    expect(object).toBeUndefined()
  })

  it('detaches an entity from a preserved relation through a new revision', async () => {
    const ids = await createEntities([
      { label: 'Detach person', typeKeys: ['core.person'] },
      { label: 'Detach skill', typeKeys: ['core.skill'] },
    ])
    const created = await runCommands(world.context, {
      idempotencyKey: 'detach-relation',
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.expertise',
          roles: {
            person: { entityId: ids['Detach person']! },
            skill: { entityId: ids['Detach skill']! },
          },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    })
    const relation = created.affectedObjects.find((object) => object.kind === 'relation')!
    await runCommands(world.context, {
      idempotencyKey: 'detach-delete',
      commands: [
        {
          kind: 'deleteObject',
          objectId: ids['Detach person']!,
          mode: 'detach',
          confirmDependents: true,
        },
      ],
    })
    const relationRow = await handle.db
      .selectFrom('relations')
      .select(['id', 'current_revision'])
      .where('id', '=', relation.id)
      .executeTakeFirstOrThrow()
    expect(relationRow.current_revision).toBe(2)
    const participants = await sql<{ role_key: string; object_id: string | null }>`
      SELECT rp.role_key, rp.object_id
        FROM relation_revisions rr
        JOIN relation_participants rp ON rp.relation_revision_id = rr.id
       WHERE rr.relation_id = ${relation.id}::uuid AND rr.revision = 2
       ORDER BY rp.role_key
    `.execute(handle.db)
    expect(participants.rows).toEqual([{ role_key: 'skill', object_id: ids['Detach skill'] }])
    const entity = await handle.db
      .selectFrom('entities')
      .select('id')
      .where('id', '=', ids['Detach person']!)
      .executeTakeFirst()
    expect(entity).toBeUndefined()
  })

  it('never silently drops a lexical search requirement through the application service', async () => {
    await createEntities([{ label: 'Wanted person', typeKeys: ['core.person'] }])
    await createEntities([{ label: 'Unrelated thing' }])
    await refreshSearchDocuments(handle.db)
    const result = await runSemanticQuery({
      context: world.context,
      query: query({
        version: 1,
        patterns: [{ kind: 'entity', bind: 'item' }],
        search: { query: 'Wanted person', bind: 'item', mode: 'lexical' },
        select: [
          { kind: 'object', term: { kind: 'var', name: 'item' }, as: 'item' },
          { kind: 'label', term: { kind: 'var', name: 'item' }, as: 'name' },
        ],
      }),
    })
    expect(result.data.length).toBeGreaterThan(0)
    expect(result.data.every((row) => row.name === 'Wanted person')).toBe(true)
    expect(result.metadata.completeness).toBe('partial')
    expect(result.warnings.some((warning) => warning.code === 'SEARCH_SCOPED')).toBe(true)
  })

  it('binds whoever takes part, and tells when each connection held', async () => {
    const ids = await createEntities([
      { label: 'Quill Press', typeKeys: ['core.organization'] },
      { label: 'Harrow Mill', typeKeys: ['core.organization'] },
    ])
    const job = (employer: string, from: string, to?: string) => ({
      kind: 'recordRelation' as const,
      typeKey: 'core.employment',
      roles: { employee: { entityId: world.ownerId }, employer: { entityId: ids[employer]! } },
      basis: 'stated' as const,
      status: 'accepted' as const,
      modality: 'actual' as const,
      validity: {
        kind: 'interval' as const,
        from: { kind: 'date' as const, value: from, precision: 'year' as const },
        ...(to ? { to: { kind: 'date' as const, value: to, precision: 'month' as const } } : {}),
      },
    })
    await runCommands(world.context, {
      idempotencyKey: 'period-jobs',
      commands: [job('Quill Press', '2014', '2017-11'), job('Harrow Mill', '2018')],
    })
    const jobs = async (scope: Record<string, string>) =>
      (
        await runSemanticQuery({
          context: world.context,
          query: query({
            patterns: [
              {
                kind: 'relation',
                bind: 'job',
                type: 'core.employment',
                roles: { employee: { kind: 'me' }, employer: { kind: 'var', name: 'employer' } },
              },
            ],
            select: [
              { kind: 'label', term: { kind: 'var', name: 'employer' }, as: 'employer' },
              { kind: 'period', relation: { kind: 'var', name: 'job' }, as: 'period' },
            ],
            scope,
          }),
        })
      ).data
    expect(await jobs({})).toEqual([{ employer: 'Harrow Mill', period: { from: '2018' } }])
    expect(await jobs({ validTo: '2016-01-01' })).toEqual([
      { employer: 'Quill Press', period: { from: '2014', to: '2017-11' } },
    ])
    expect(await jobs({ validFrom: '1900-01-01' })).toHaveLength(2)
  })

  it('runs every example the lookup tool shows the model', async () => {
    for (const example of QUERY_TOOL_SCHEMA.examples as unknown[]) {
      const result = await runSemanticQuery({ context: world.context, query: query(example) })
      expect(result.data).toEqual([])
    }
  })

  it('refuses a query whose patterns are not linked instead of pairing everything', async () => {
    const run = (value: unknown) =>
      runSemanticQuery({ context: world.context, query: query(value) })
    const employment = (employee: object) => ({
      kind: 'relation',
      bind: 'job',
      type: 'core.employment',
      roles: { employee },
    })
    await expect(
      run({
        patterns: [
          employment({ kind: 'var', name: 'person' }),
          { kind: 'entity', bind: 'employer' },
        ],
        select: [{ kind: 'label', term: { kind: 'var', name: 'employer' }, as: 'employer' }],
      }),
    ).rejects.toThrow('“employer” is not linked')
    await expect(
      run({
        patterns: [employment({ kind: 'var', name: 'me' })],
        select: [{ kind: 'object', term: { kind: 'var', name: 'job' }, as: 'job' }],
      }),
    ).rejects.toThrow('{"kind":"me"}')
    await expect(
      run({
        patterns: [{ kind: 'entity', bind: 'debt', types: ['core.obligation'] }],
        select: [{ kind: 'object', term: { kind: 'var', name: 'debt' }, as: 'debt' }],
      }),
    ).rejects.toThrow('a type of connection (a relation pattern)')
  })
})
