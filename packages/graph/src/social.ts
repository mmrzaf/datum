import type { EntityNature, GraphNode } from '@datum/contracts'
import Graph from 'graphology'
import louvain from 'graphology-communities-louvain'
import type { Participant, Structure } from './structure'

/**
 * What part an item plays in the owner's world. People are the actors; settings (organizations,
 * groups, events, projects, places) are where they meet; subjects (ideas, tasks, things) are what
 * they deal with. The picture and the grouping treat the three differently.
 */
export type Part = 'person' | 'setting' | 'subject'

const SETTINGS: ReadonlySet<EntityNature> = new Set(['organization', 'event', 'project', 'place'])

export function partOf(node: GraphNode | undefined): Part {
  if (node?.nature === 'person') return 'person'
  return node?.nature && SETTINGS.has(node.nature) ? 'setting' : 'subject'
}

/**
 * How much sharing a setting says about two people. Living in one city says far less than
 * working in one team, so places count for little.
 */
const SETTING_WEIGHT: Partial<Record<EntityNature, number>> = { place: 0.25 }

/** A setting or a many-way relation, and the people in it (the owner left out). */
interface Context {
  id: string
  label: string
  people: string[]
  weight: number
}

export interface SocialGroup {
  /** People in it, most mentioned first. */
  people: string[]
  /** The setting most of them share, when there is one: the group is named after it. */
  setting: string | null
  name: string
}

export interface Social {
  /** Weighted ties among people, the owner left out. Shapes grouping, never drawn as lines. */
  ties: Graph
  groups: SocialGroup[]
  /** Items two or more people share, with those people; most people first. */
  shared: Array<{ id: string; people: string[] }>
  /** The stated relation between the owner and each person tied to them directly. */
  toYou: Map<string, string>
}

const byMentions = (structure: Structure) => (a: string, b: string) => {
  const x = structure.items.get(a)
  const y = structure.items.get(b)
  return (
    (y?.mentions ?? 0) - (x?.mentions ?? 0) ||
    (x?.label ?? a).localeCompare(y?.label ?? b) ||
    (a < b ? -1 : 1)
  )
}

/**
 * The people in the picture and what binds them. Two people are tied by every relation stated
 * between them and by every setting they share; a shared setting counts 1/(n-1) for n people in
 * it (Newman's collaboration weighting), so a team of thirty ties its members loosely and a pair
 * of co-founders tightly. Only connections the owner holds count, so someone else's claim never
 * groups anyone.
 */
export function socialOf(structure: Structure): Social {
  const { items, relations, ownerId } = structure
  const isPerson = (id: string) => id !== ownerId && partOf(items.get(id)) === 'person'
  const held = (node: GraphNode) => node.held !== 'theirs'

  const ties = new Graph({ type: 'undirected' })
  for (const [id] of [...items].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (isPerson(id)) ties.addNode(id)
  }
  const tie = (a: string, b: string, weight: number) => {
    if (a === b || !ties.hasNode(a) || !ties.hasNode(b)) return
    if (ties.hasEdge(a, b)) ties.updateEdgeAttribute(a, b, 'weight', (w) => (w ?? 0) + weight)
    else ties.addEdge(a, b, { weight })
  }

  // Settings collect the people tied to them; a many-way relation is a setting of its own.
  const contexts = new Map<string, Context>()
  const join = (id: string, person: string) => {
    const node = items.get(id)
    const context = contexts.get(id) ?? {
      id,
      label: node?.label ?? id,
      people: [],
      weight: (node?.nature && SETTING_WEIGHT[node.nature]) ?? 1,
    }
    if (!context.people.includes(person)) context.people.push(person)
    contexts.set(id, context)
  }
  const toYou = new Map<string, { label: string; rank: number }>()
  for (const [relationId, { node, parts }] of relations) {
    if (!held(node)) continue
    const people = parts.filter((part) => isPerson(part.id))
    const owner = parts.find((part) => part.id === ownerId)
    const settings = parts.filter((part) => partOf(items.get(part.id)) === 'setting')
    for (const person of people) for (const setting of settings) join(setting.id, person.id)
    // Two people are tied directly, whether or not the relation also names where (a manager
    // "at" an organization); a relation among more is a setting of its own.
    if (people.length + (owner ? 1 : 0) === 2) {
      const [a, b] = people
      if (a && b) tie(a.id, b.id, 1)
      // Everyone in the picture is known; only a closer tie is worth a word.
      if (a && owner && node.interpersonal && !node.typeKeys.includes('core.knows')) {
        // The owner's own word before someone else's, then the closer tie: family before a
        // colleague before someone merely known.
        const rank = (node.held === 'own' ? 0 : 100) + closeness(node)
        const label = tieLabel(node, a, owner)
        const known = toYou.get(a.id)
        if (!known || rank < known.rank || (rank === known.rank && label < known.label)) {
          toYou.set(a.id, { label, rank })
        }
      }
    } else if (!settings.length && parts.length > 2) {
      for (const person of people) join(relationId, person.id)
      const context = contexts.get(relationId)
      if (context) context.label = node.label
    }
  }
  for (const context of contexts.values()) {
    const n = context.people.length
    if (n < 2) continue
    for (let i = 0; i < n; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        tie(context.people[i] as string, context.people[j] as string, context.weight / (n - 1))
      }
    }
  }

  const rank = byMentions(structure)
  const community: Record<string, number> =
    ties.size > 0
      ? louvain(ties, { getEdgeWeight: 'weight', randomWalk: false, rng: seeded(1) })
      : {}
  const members = new Map<number, string[]>()
  for (const id of ties.nodes()) {
    if (!ties.degree(id)) continue
    const index = community[id]
    if (index === undefined) continue
    members.set(index, [...(members.get(index) ?? []), id])
  }
  const groups = [...members.values()]
    .filter((list) => list.length > 1)
    .map((list) => list.sort(rank))
    .sort((a, b) => b.length - a.length || rank(a[0] as string, b[0] as string))
    .map((people) => nameGroup(people, contexts, items))

  return {
    ties,
    groups,
    shared: [...contexts.values()]
      .filter((context) => context.people.length > 1 && items.has(context.id))
      .map((context) => ({ id: context.id, people: [...context.people].sort(rank) }))
      .sort((a, b) => b.people.length - a.people.length || rank(a.id, b.id)),
    toYou: new Map([...toYou].map(([id, { label }]) => [id, label])),
  }
}

/**
 * The setting a whole group shares, with as few outsiders as possible, names it. A group no
 * single setting covers is named after its people, so a name never claims more than is known.
 */
function nameGroup(
  people: string[],
  contexts: Map<string, Context>,
  items: Structure['items'],
): SocialGroup {
  const inside = new Set(people)
  let best: { context: Context; covered: number } | null = null
  for (const context of contexts.values()) {
    if (context.weight < 1) continue
    const covered = context.people.filter((id) => inside.has(id)).length
    if (covered < 2) continue
    const better =
      !best ||
      covered > best.covered ||
      (covered === best.covered && context.people.length < best.context.people.length) ||
      (covered === best.covered &&
        context.people.length === best.context.people.length &&
        context.label.localeCompare(best.context.label) < 0)
    if (better) best = { context, covered }
  }
  const nameOf = (id: string) => items.get(id)?.label ?? id
  if (best && best.covered === people.length) {
    const setting = items.has(best.context.id) ? best.context.id : null
    return { people, setting, name: best.context.label }
  }
  const [first, second] = people as [string, string]
  return {
    people,
    setting: null,
    name:
      people.length === 2
        ? `${nameOf(first)} & ${nameOf(second)}`
        : `${nameOf(first)}, ${nameOf(second)} and others`,
  }
}

/** Closest first. A relation between people that is not listed ranks before merely knowing. */
const CLOSENESS = [
  'core.family',
  'core.partnership',
  'core.friendship',
  'core.manager_of',
  'core.colleague',
  'core.classmate',
]
const closeness = (relation: GraphNode) => {
  const at = CLOSENESS.indexOf(relation.relationTypeKey ?? '')
  return at >= 0
    ? at
    : relation.relationTypeKey === 'core.knows'
      ? CLOSENESS.length + 1
      : CLOSENESS.length
}

/**
 * What a direct relation makes someone to the owner. Most relations read the same either way
 * ("Family"); where one side is named like the relation itself (a manager), that side's role is
 * the answer ("Manager" or "Report").
 */
function tieLabel(relation: GraphNode, person: Participant, owner: Participant): string {
  const type = relation.typeLabels[0] ?? relation.label
  if (relation.symmetric || person.role === owner.role) return type
  const named = [person.role, owner.role].some((role) => role.toLowerCase() === type.toLowerCase())
  return named ? person.role : type
}

/** A small seeded generator, so the same graph always gets the same groups. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
