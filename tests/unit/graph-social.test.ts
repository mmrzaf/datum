import type { EntityNature, GraphNode } from '@datum/contracts'
import { analyse, buildStructure, describe as digest, socialOf } from '@datum/graph'
import { describe, expect, it } from 'vitest'
import { buildModel, initialsOf } from '../../apps/web/src/components/explore/graph-model'
import { networkLayout } from '../../apps/web/src/components/explore/graph-stress'
import { edge, entity, relation, response } from '../helpers/graph-fixtures'

const item = (id: string, nature: EntityNature, extra: Partial<GraphNode> = {}): GraphNode => ({
  ...entity(id),
  label: id[0]?.toUpperCase() + id.slice(1),
  nature,
  ...extra,
})
const person = (id: string, mentions = 1) => item(id, 'person', { mentions })
/** Relations whose roles take only people, as the server flags them. */
const PERSONAL = new Set(['Family', 'Knows', 'Colleague', 'Manager'])
const tie = (id: string, label: string, extra: Partial<GraphNode> = {}): GraphNode => ({
  ...relation(id, label === 'Manager' ? 'core.manager_of' : `core.${label.toLowerCase()}`),
  label,
  typeLabels: [label],
  held: 'own',
  ...(PERSONAL.has(label) ? { interpersonal: true } : {}),
  ...extra,
})

describe('the people in a graph', () => {
  it('ties people through what they share, a big setting loosely and a place barely', () => {
    const data = response(
      [
        person('ann'),
        person('bob'),
        person('cy'),
        person('me'),
        item('team', 'organization'),
        item('town', 'place'),
        tie('w1', 'Employment'),
        tie('w2', 'Employment'),
        tie('w3', 'Employment'),
        tie('w4', 'Employment'),
        tie('h1', 'Residence'),
        tie('h2', 'Residence'),
      ],
      [
        ...['ann', 'bob', 'cy', 'me'].flatMap((id, i) => [
          edge(`w${i + 1}`, id),
          edge(`w${i + 1}`, 'team'),
        ]),
        edge('h1', 'ann'),
        edge('h1', 'town'),
        edge('h2', 'bob'),
        edge('h2', 'town'),
      ],
    )
    const { ties, shared } = socialOf(buildStructure(data, { ownerId: 'me' }))
    expect(shared.map((entry) => [entry.id, entry.people.length])).toEqual([
      ['team', 3],
      ['town', 2],
    ])
    // Three people in the team besides the owner: each pair shares 1/(3-1).
    expect(ties.getEdgeAttribute('ann', 'cy', 'weight')).toBeCloseTo(0.5)
    // Living in one town adds a quarter of a pair's share.
    expect(ties.getEdgeAttribute('ann', 'bob', 'weight')).toBeCloseTo(0.75)
    expect(ties.hasNode('me')).toBe(false)
  })

  it('ignores what only someone else claims', () => {
    const data = response(
      [person('ann'), person('bob'), tie('k', 'Knows', { held: 'theirs' })],
      [edge('k', 'ann'), edge('k', 'bob')],
    )
    expect(socialOf(buildStructure(data)).ties.size).toBe(0)
  })

  it('names a group after the setting most of its people share, and otherwise after them', () => {
    const data = response(
      [
        person('ann', 5),
        person('bob', 3),
        person('cy', 2),
        person('dee', 2),
        person('eli', 1),
        item('crew', 'organization', { label: 'Night crew' }),
        tie('m1', 'Membership'),
        tie('m2', 'Membership'),
        tie('m3', 'Membership'),
        tie('k1', 'Knows'),
      ],
      [
        edge('m1', 'ann'),
        edge('m1', 'crew'),
        edge('m2', 'bob'),
        edge('m2', 'crew'),
        edge('m3', 'cy'),
        edge('m3', 'crew'),
        edge('k1', 'dee'),
        edge('k1', 'eli'),
      ],
    )
    const analysis = analyse(buildStructure(data))
    const names = analysis.groups.map((group) => group.name)
    expect(names).toContain('Night crew')
    expect(names).toContain('Dee & Eli')
    const crew = analysis.groups.find((group) => group.name === 'Night crew')
    expect(crew?.people).toEqual(['ann', 'bob', 'cy'])
    expect(crew?.members).toContain('crew')
  })

  it('says how someone stands to you from the relation stated between you', () => {
    const data = response(
      [
        person('me'),
        person('sis'),
        person('boss'),
        person('pal'),
        tie('f', 'Family'),
        tie('m', 'Manager'),
        tie('c', 'Colleague', { symmetric: true }),
      ],
      [
        edge('f', 'me', 'Person'),
        edge('f', 'sis', 'Relative'),
        edge('m', 'boss', 'Manager'),
        edge('m', 'me', 'Report'),
        edge('c', 'me', 'Person'),
        edge('c', 'pal', 'Colleague'),
      ],
    )
    const { toYou } = socialOf(buildStructure(data, { ownerId: 'me' }))
    expect(toYou.get('sis')).toBe('Family')
    expect(toYou.get('boss')).toBe('Manager')
    expect(toYou.get('pal')).toBe('Colleague')
  })

  it('takes the closest stated tie, and none from a payment', () => {
    const data = response(
      [
        person('me'),
        person('sis'),
        person('vendor'),
        tie('c', 'Colleague', { symmetric: true }),
        tie('f', 'Family'),
        tie('p', 'Payment'),
      ],
      [
        edge('c', 'me', 'Person'),
        edge('c', 'sis', 'Colleague'),
        edge('f', 'me', 'Person'),
        edge('f', 'sis', 'Relative'),
        edge('p', 'me', 'Payer'),
        edge('p', 'vendor', 'Payee'),
      ],
    )
    const { toYou } = socialOf(buildStructure(data, { ownerId: 'me' }))
    expect(toYou.get('sis')).toBe('Family')
    expect(toYou.has('vendor')).toBe(false)
  })
})

describe('the people in a graph, at the edges', () => {
  it('reads a relation between two people that also names where as a direct tie', () => {
    const data = response(
      [
        person('me'),
        person('boss'),
        person('ann'),
        person('bob'),
        item('firm', 'organization'),
        tie('m1', 'Manager'),
        tie('m2', 'Manager'),
      ],
      [
        edge('m1', 'boss', 'Manager'),
        edge('m1', 'me', 'Report'),
        edge('m1', 'firm', 'Organization'),
        edge('m2', 'ann', 'Manager'),
        edge('m2', 'bob', 'Report'),
        edge('m2', 'firm', 'Organization'),
      ],
    )
    const social = socialOf(buildStructure(data, { ownerId: 'me' }))
    expect(social.toYou.get('boss')).toBe('Manager')
    // The relation itself, and the firm the three of them share (0.5 each pair).
    expect(social.ties.getEdgeAttribute('ann', 'bob', 'weight')).toBeCloseTo(1.5)
  })

  it('names a group after a setting only when everyone in it shares that setting', () => {
    const data = response(
      [
        person('ann', 3),
        person('bob', 2),
        person('cy', 1),
        item('dinner', 'event', { label: 'Dinner' }),
        tie('p1', 'Participation'),
        tie('p2', 'Participation'),
        tie('k', 'Knows'),
      ],
      [
        edge('p1', 'ann'),
        edge('p1', 'dinner'),
        edge('p2', 'bob'),
        edge('p2', 'dinner'),
        edge('k', 'bob'),
        edge('k', 'cy'),
      ],
    )
    const [group] = analyse(buildStructure(data)).groups
    expect(group?.people).toEqual(['ann', 'bob', 'cy'])
    expect(group?.name).toBe('Ann, Bob and others')
  })
})

describe('satellites', () => {
  const sample = () =>
    response(
      [
        person('ann'),
        person('bob'),
        item('flat', 'place'),
        item('book', 'thing'),
        item('idea', 'idea'),
        item('note', 'idea'),
        tie('k', 'Knows'),
        tie('r', 'Residence'),
        tie('o', 'Ownership'),
        tie('a', 'About'),
      ],
      [
        edge('k', 'ann'),
        edge('k', 'bob'),
        edge('r', 'ann'),
        edge('r', 'flat'),
        edge('o', 'bob'),
        edge('o', 'book'),
        edge('a', 'idea'),
        edge('a', 'note'),
      ],
    )

  it('hangs a thing with a single tie from that item, never a person', () => {
    const { satellites } = analyse(buildStructure(sample()))
    expect(satellites.get('flat')).toBe('ann')
    expect(satellites.get('book')).toBe('bob')
    expect(satellites.has('ann')).toBe(false)
    // Of two things tied only to each other, one stays to carry the other.
    expect([satellites.has('idea'), satellites.has('note')].filter(Boolean)).toHaveLength(1)
  })

  it('puts a satellite in the group of the item it hangs from', () => {
    const analysis = analyse(buildStructure(sample()))
    expect(analysis.groupOf.get('flat')).toBe(analysis.groupOf.get('ann'))
  })
})

describe('drawing satellites at scale', () => {
  it('keeps twenty things hanging from one person apart inside a large picture', () => {
    const people = Array.from({ length: 60 }, (_, i) => person(`p${i}`))
    const things = Array.from({ length: 20 }, (_, i) => item(`t${i}`, 'idea'))
    const others = Array.from({ length: 100 }, (_, i) => item(`x${i}`, 'organization'))
    const nodes: GraphNode[] = [...people, ...things, ...others]
    const edges = []
    // A ring of people, each also in one of the organizations, and twenty ideas on p0 alone.
    for (let i = 0; i < 60; i += 1) {
      nodes.push(tie(`k${i}`, 'Knows'))
      edges.push(edge(`k${i}`, `p${i}`), edge(`k${i}`, `p${(i + 1) % 60}`))
    }
    for (let i = 0; i < 100; i += 1) {
      nodes.push(tie(`m${i}`, 'Membership'))
      edges.push(
        edge(`m${i}`, `p${i % 60}`),
        edge(`m${i}`, `x${i}`),
        edge(`m${i}`, `p${(i * 7) % 60}`),
      )
    }
    for (let i = 0; i < 20; i += 1) {
      nodes.push(tie(`i${i}`, 'Interest'))
      edges.push(edge(`i${i}`, 'p0'), edge(`i${i}`, `t${i}`))
    }
    const model = buildModel(response(nodes, edges))
    networkLayout(model, 54)
    const hanging = model.nodes.filter((node) => node.satelliteOf === 'p0')
    // The twenty ideas, and two organizations whose membership names p0 twice.
    expect(hanging.filter((node) => node.id.startsWith('t'))).toHaveLength(20)
    const anchor = model.byId.get('p0')
    for (const [i, a] of hanging.entries()) {
      expect(Math.hypot(a.x - (anchor?.x ?? 0), a.y - (anchor?.y ?? 0))).toBeGreaterThan(
        (anchor?.radius ?? 0) + a.radius,
      )
      for (const b of hanging.slice(i + 1)) {
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.radius + b.radius + 6)
      }
    }
  })
})

describe('drawing people', () => {
  it('sizes people by how often they are written about and captions their tie to you', () => {
    const data = response(
      [person('me'), person('ann', 10), person('bob', 1), tie('f', 'Family'), tie('k', 'Knows')],
      [edge('f', 'me'), edge('f', 'ann'), edge('k', 'ann'), edge('k', 'bob')],
    )
    const model = buildModel(data, 'me')
    const ann = model.byId.get('ann')
    const bob = model.byId.get('bob')
    expect(ann?.person && bob?.person).toBe(true)
    expect(ann?.caption).toBe('Family')
    expect(bob?.caption).toBeNull()
    expect(ann?.radius ?? 0).toBeGreaterThan(bob?.radius ?? 0)
    expect(model.people.map((node) => node.id)).toEqual(['ann', 'bob'])
  })

  it('puts initials on a disc only for a name', () => {
    expect(initialsOf('Ines Duarte')).toBe('ID')
    expect(initialsOf('Lotte')).toBe('L')
    expect(initialsOf('Maren van der Berg')).toBe('MB')
    expect(initialsOf('王小明')).toBe('王')
    expect(initialsOf('the head')).toBe('H')
    expect(initialsOf('the robotics guy')).toBe('')
    expect(initialsOf('The robotics guy from the meetup')).toBe('')
  })

  it('tells the assistant about the people and how they stand to you', () => {
    const data = response(
      [person('me'), person('ann', 4), person('bob', 2), tie('f', 'Family'), tie('k', 'Knows')],
      [edge('f', 'me'), edge('f', 'ann'), edge('k', 'ann'), edge('k', 'bob')],
    )
    const structure = buildStructure(data, { ownerId: 'me' })
    const overview = digest(structure, analyse(structure))
    expect(overview.people).toEqual([
      expect.objectContaining({ id: 'ann', toYou: 'Family', notes: 4 }),
      expect.objectContaining({ id: 'bob', toYou: null, notes: 2 }),
    ])
  })
})
