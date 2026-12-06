import { analyse, buildStructure, findPath, reachFrom } from '@datum/graph'
import { describe, expect, it } from 'vitest'
import { edge, entity, pairs, relation, response } from '../helpers/graph-fixtures'

// me knows ann, bob and cy; ann knows bob; cy has no one else. dee and eli are a separate pair.
const owned = () =>
  response(
    [
      entity('me', true),
      entity('ann'),
      entity('bob'),
      entity('cy'),
      entity('dee'),
      entity('eli'),
      relation('k1'),
      relation('k2'),
      relation('k3'),
      relation('k4'),
      relation('k5'),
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
      edge('k5', 'dee'),
      edge('k5', 'eli'),
    ],
  )

describe('what a graph means', () => {
  it('turns two-party relations into lines and merges parallel ones into a stronger tie', () => {
    const data = pairs([
      ['a', 'b'],
      ['a', 'b'],
      ['b', 'c'],
    ])
    const { full } = buildStructure(data)
    expect(full.order).toBe(3)
    expect(full.size).toBe(2)
    expect(full.getEdgeAttributes('a', 'b')).toMatchObject({ strength: 2, length: 1 })
  })

  it('keeps a joint for a relation among three and counts passing through it as one step', () => {
    const data = response(
      [entity('a'), entity('b'), entity('c'), relation('team', 'core.team')],
      [edge('team', 'a'), edge('team', 'b'), edge('team', 'c')],
    )
    const structure = buildStructure(data)
    expect(structure.full.order).toBe(4)
    const path = findPath(structure, 'a', 'c')
    expect(path?.steps).toHaveLength(1)
    expect(path?.steps[0]).toMatchObject({ from: 'a', to: 'c', joint: 'team' })
    expect(reachFrom(structure, ['a']).dist.get('c')).toBe(1)
  })

  it('sets the owner aside: they are not ranked, grouped or counted as a bridge', () => {
    const structure = buildStructure(owned(), { ownerId: 'me' })
    const analysis = analyse(structure)
    expect(structure.structural.hasNode('me')).toBe(false)
    expect(analysis.ranked).not.toContain('me')
    expect(analysis.groups.flatMap((group) => group.members)).not.toContain('me')
    expect(analysis.loose).toContain('cy')
    expect(analysis.ties.get('ann')).toBe(1)
  })

  it('finds the two real groups and counts separate pieces with the owner in', () => {
    const analysis = analyse(buildStructure(owned(), { ownerId: 'me' }))
    expect(analysis.groups.map((group) => [...group.members].sort())).toEqual([
      ['ann', 'bob'],
      ['dee', 'eli'],
    ])
    expect(analysis.islands).toBe(2)
    expect(analysis.pieces[0]).toEqual(['ann', 'bob'])
  })

  it('gives the same groups however the server ordered its answer', () => {
    const data = owned()
    const flipped = response([...data.nodes].reverse(), [...data.edges].reverse())
    const groups = (input: typeof data) =>
      analyse(buildStructure(input, { ownerId: 'me' })).groups.map((group) => group.members)
    expect(groups(flipped)).toEqual(groups(data))
  })
})

describe('small and odd graphs', () => {
  it('analyses an empty graph, a lone item, one line and a chain without failing', () => {
    expect(analyse(buildStructure(response([], []))).ranked).toEqual([])
    expect(analyse(buildStructure(response([entity('a')], []))).loose).toEqual(['a'])
    const line = analyse(buildStructure(pairs([['a', 'b']])))
    expect(line.ranked).toHaveLength(2)
    const chain = analyse(
      buildStructure(
        pairs([
          ['a', 'b'],
          ['b', 'c'],
        ]),
      ),
    )
    expect(chain.ranked[0]).toBe('b')
    expect(chain.bridge.get('b')).toBe(1)
  })
})

describe('routes', () => {
  it('goes around the owner when it can', () => {
    const structure = buildStructure(owned(), { ownerId: 'me' })
    const path = findPath(structure, 'ann', 'bob')
    expect(path?.throughOwner).toBe(false)
    expect(path?.ids).toEqual(['ann', 'bob'])
  })

  it('falls back to the route through the owner and says so', () => {
    const structure = buildStructure(owned(), { ownerId: 'me' })
    const path = findPath(structure, 'ann', 'cy')
    expect(path?.throughOwner).toBe(true)
    expect(path?.ids).toEqual(['ann', 'me', 'cy'])
  })

  it('finds nothing between pieces that are not connected at all', () => {
    const structure = buildStructure(owned(), { ownerId: 'me' })
    expect(findPath(structure, 'ann', 'dee')).toBeNull()
  })

  it('names the relation on each step', () => {
    const structure = buildStructure(owned(), { ownerId: 'me' })
    expect(findPath(structure, 'ann', 'bob')?.steps[0]?.ties[0]?.label).toBe('core.knows')
  })
})
