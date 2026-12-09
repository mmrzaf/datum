import type { GraphViewResponse } from '@datum/contracts'
import { describe, expect, it } from 'vitest'
import {
  arrangement,
  hull,
  neighbourToward,
  placeLabels,
  seedPositions,
  settle,
} from '../../apps/web/src/components/explore/graph-layout'
import { buildModel, reach, shortestPath } from '../../apps/web/src/components/explore/graph-model'
import { edge, entity, relation, response } from '../helpers/graph-fixtures'

/** a -r1- b -r2- c, plus a three-way relation among c, d, e. */
function sample(): GraphViewResponse {
  return response(
    [
      entity('a', true),
      entity('b'),
      entity('c'),
      entity('d'),
      entity('e'),
      relation('r1'),
      relation('r2'),
      relation('r3', 'core.team'),
    ],
    [
      edge('r1', 'a'),
      edge('r1', 'b'),
      edge('r2', 'b'),
      edge('r2', 'c'),
      edge('r3', 'c'),
      edge('r3', 'd'),
      edge('r3', 'e'),
    ],
  )
}

describe('graph model', () => {
  it('starts nodes unplaced so the layout seeds them apart', () => {
    const model = buildModel(sample())
    expect(model.nodes.every((node) => Number.isNaN(node.x) && Number.isNaN(node.y))).toBe(true)
  })

  it('draws two-party relations as lines and bigger ones through a hub', () => {
    const model = buildModel(sample())
    expect(model.nodes.filter((node) => node.hub).map((node) => node.id)).toEqual(['r3'])
    expect(model.links).toHaveLength(2 + 3)
    expect(model.islands).toBe(1)
  })

  it('fans out parallel lines between the same pair', () => {
    const model = buildModel(
      response(
        [entity('a'), entity('b'), relation('r1'), relation('r2', 'core.partnership')],
        [edge('r1', 'a'), edge('r1', 'b'), edge('r2', 'a'), edge('r2', 'b')],
      ),
    )
    const bends = model.links.map((link) => link.bend)
    expect(new Set(bends).size).toBe(2)
    expect(bends[0]).toBe(-(bends[1] as number))
  })

  it('measures steps from a fresh model, before any layout has run', () => {
    const { dist } = reach(buildModel(sample()))
    expect(dist.get('a')).toBe(0)
    expect(dist.get('b')).toBe(1)
    expect(dist.get('c')).toBe(2)
    expect(dist.get('d')).toBe(3)
  })

  it('traces the shortest path through a hub as one step', () => {
    const model = buildModel(sample())
    const path = shortestPath(model, 'a', 'e')
    expect(path?.steps.map((step) => [step.from, step.to])).toEqual([
      ['a', 'b'],
      ['b', 'c'],
      ['c', 'e'],
    ])
    expect(path?.steps[2]?.via).toBe('core.team')
    expect(shortestPath(model, 'a', 'a')).toBeNull()
  })

  it('finds no path between separate pieces', () => {
    const model = buildModel(
      response(
        [entity('a'), entity('b'), entity('x'), entity('y'), relation('r1'), relation('r2')],
        [edge('r1', 'a'), edge('r1', 'b'), edge('r2', 'x'), edge('r2', 'y')],
      ),
    )
    expect(model.islands).toBe(2)
    expect(shortestPath(model, 'a', 'x')).toBeNull()
  })
})

describe('the owner in the graph', () => {
  // me knows ann and bob and cy; ann knows bob; cy knows nobody else.
  const withOwner = () =>
    response(
      [
        entity('me', true),
        entity('ann'),
        entity('bob'),
        entity('cy'),
        relation('k1'),
        relation('k2'),
        relation('k3'),
        relation('k4'),
      ],
      [
        edge('k1', 'me'),
        edge('k1', 'ann'),
        edge('k2', 'me'),
        edge('k2', 'bob'),
        edge('k3', 'me'),
        edge('k3', 'cy'),
        edge('k4', 'ann'),
        edge('k4', 'bob'),
      ],
    )

  it('stands the loose ones next to the owner and ties together what is tied', () => {
    const model = buildModel(withOwner(), 'me')
    seedPositions(model, new Map())
    arrangement(model, 'network', false)
    for (const node of model.nodes) {
      expect(Number.isFinite(node.x) && Number.isFinite(node.y)).toBe(true)
    }
    const gap = (a: string, b: string) => {
      const from = model.byId.get(a)
      const to = model.byId.get(b)
      return Math.hypot((from?.x ?? 0) - (to?.x ?? 0), (from?.y ?? 0) - (to?.y ?? 0))
    }
    expect(gap('ann', 'bob')).toBeLessThan(120)
    expect(gap('me', 'cy')).toBeLessThan(200)
  })

  it('gives the same picture every time for the same graph', () => {
    const run = () => {
      const model = buildModel(withOwner(), 'me')
      seedPositions(model, new Map())
      arrangement(model, 'network', false)
      return model.nodes.map((node) => [Math.round(node.x), Math.round(node.y)])
    }
    expect(run()).toEqual(run())
  })
})

describe('graph layout', () => {
  it('puts each ring at its own distance even on the first layout', () => {
    const model = buildModel(sample())
    seedPositions(model, new Map())
    const next = arrangement(model, 'rings', false)
    settle(next.simulation)
    const at = (id: string) => {
      const node = model.byId.get(id)
      return Math.hypot(node?.x ?? 0, node?.y ?? 0)
    }
    expect(at('a')).toBeLessThan(at('b'))
    expect(at('b')).toBeLessThan(at('c'))
    expect(next.rings.length).toBeGreaterThan(1)
  })

  it('keeps the places things already had and puts new ones beside a neighbour', () => {
    const model = buildModel(sample())
    const kept = seedPositions(model, new Map([['a', { x: 100, y: 100 }]]))
    expect(kept).toBe(1)
    expect(model.byId.get('a')?.x).toBe(100)
    const b = model.byId.get('b')
    expect(Math.hypot((b?.x ?? 0) - 100, (b?.y ?? 0) - 100)).toBeCloseTo(36, 5)
  })

  it('comes to rest on its own from any starting heat', () => {
    const model = buildModel(sample())
    seedPositions(model, new Map())
    const { simulation } = arrangement(model, 'network', false)
    settle(simulation, 0.35)
    expect(simulation.alpha()).toBeLessThan(simulation.alphaMin())
    expect(model.nodes.every((node) => Number.isFinite(node.x) && Number.isFinite(node.y))).toBe(
      true,
    )
  })

  it('labels everything that fits and moves a name aside before dropping it', () => {
    const model = buildModel(sample())
    const a = model.byId.get('a')
    const b = model.byId.get('b')
    if (!a || !b) throw new Error('missing nodes')
    for (const [index, node] of model.nodes.entries()) {
      node.x = index * 400
      node.y = 0
    }
    b.x = a.x
    b.y = a.y + 30
    const labels = placeLabels(model, 1, {
      focus: null,
      selectedId: null,
      visible: new Set(model.nodes.map((node) => node.id)),
      mode: 'auto',
      edgeLines: [],
    })
    expect(labels.nodes.has('a')).toBe(true)
    expect(labels.nodes.has('b')).toBe(true)
    expect(labels.nodes.get('a')).not.toBe(labels.nodes.get('b'))
  })

  it('moves toward the neighbour that lies the way the key points', () => {
    const model = buildModel(sample())
    const at = (id: string, x: number, y: number) => {
      const node = model.byId.get(id)
      if (node) Object.assign(node, { x, y })
    }
    at('a', 0, 0)
    at('b', 100, 4)
    at('c', 104, 124)
    for (const node of model.nodes) {
      if (!['a', 'b', 'c'].includes(node.id)) Object.assign(node, { x: 900, y: 900 })
    }
    expect(neighbourToward(model, 'b', -1, 0)).toBe('a')
    expect(neighbourToward(model, 'b', 0, 1)).toBe('c')
    expect(neighbourToward(model, 'b', 0, -1)).toBeNull()
  })

  it('wraps a set of points in their convex hull', () => {
    const outline = hull([
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
      [2, 2],
    ])
    expect(outline).toHaveLength(4)
    expect(outline).not.toContainEqual([2, 2])
  })
})
