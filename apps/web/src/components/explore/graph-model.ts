import type {
  ConnectionHolding,
  EntityNature,
  GraphNode,
  GraphViewResponse,
  PossibleConnection,
} from '@datum/contracts'
import {
  type Analysis,
  analyse,
  buildStructure,
  findPath,
  type Participant,
  partOf,
  reachFrom,
  type Structure,
} from '@datum/graph'

export type Category = 'people' | 'places' | 'events' | 'projects' | 'other'

export const CATEGORIES: Array<{ key: Category; label: string; color: string }> = [
  { key: 'people', label: 'People', color: 'var(--viz-1)' },
  { key: 'places', label: 'Organizations and places', color: 'var(--viz-2)' },
  { key: 'events', label: 'Events and meetings', color: 'var(--viz-4)' },
  { key: 'projects', label: 'Projects and ideas', color: 'var(--viz-3)' },
  { key: 'other', label: 'Tasks and other things', color: 'var(--faint)' },
]

const CLUSTER_COLORS = ['var(--viz-1)', 'var(--viz-2)', 'var(--viz-3)', 'var(--viz-4)']

const CATEGORY_OF: Record<EntityNature, Category> = {
  person: 'people',
  organization: 'places',
  place: 'places',
  event: 'events',
  project: 'projects',
  idea: 'projects',
  task: 'other',
  thing: 'other',
}

export function categoryOf(node: GraphNode): Category {
  return node.nature ? CATEGORY_OF[node.nature] : 'other'
}

/** What a dot is called on the canvas: the owner is simply "You". */
export function shownName(node: SimNode): string {
  return node.you ? 'You' : node.node.label
}

/**
 * The letters on a person's disc: the first and last word that start with a capital ("Ines
 * Duarte" gives ID, "Lotte" gives L). Someone known only by a description ("the robotics guy
 * from the meetup") gets none, so the disc does not pretend to know a name.
 */
export function initialsOf(label: string): string {
  const [article, ...rest] = label.trim().split(/\s+/).filter(Boolean)
  // "The head" and "my neighbour" have no name, but a letter still tells them apart.
  if (article && rest.length === 1 && /^(the|an?|my|our)$/iu.test(article)) {
    return ([...(rest[0] ?? '')][0] ?? '').toLocaleUpperCase()
  }
  const words = article ? [article, ...rest] : []
  const [head] = words
  if (!head || words.length > 4 || /^\p{Ll}/u.test(head)) return ''
  // Scripts without capitals (\p{Lo}) count as named; particles such as "van" do not.
  const named = words.filter((word) => /^[\p{Lu}\p{Lt}\p{Lo}]/u.test(word))
  const letter = (word: string | undefined) => (word ? ([...word][0] ?? '') : '')
  if (named.length < 2) return letter(named[0] ?? head).toLocaleUpperCase()
  return (letter(named[0]) + letter(named[named.length - 1])).toLocaleUpperCase()
}

export function kindOf(relation: GraphNode): string {
  return relation.relationTypeKey ?? relation.typeKeys[0] ?? ''
}

export interface SimNode {
  id: string
  node: GraphNode
  /** A small joint standing for a connection between three or more things. */
  hub: boolean
  radius: number
  category: Category
  /** How many lines meet here in this drawing (the server's degree counts the whole database). */
  links: number
  /** Lines that do not go to the owner: what ties this to everything else. */
  ties: number
  /** The owner of the notes, drawn as "you". */
  you: boolean
  /** A person: drawn as a disc with initials and always named first. */
  person: boolean
  /** Letters on a person's disc; empty when they are known only by a description. */
  initials: string
  /** How this person stands to you, from a relation stated between you ("Family"). */
  caption: string | null
  /** How many of the owner's notes speak of it. */
  mentions: number
  /** The item this hangs from when it has no other tie; it is drawn beside that item. */
  satelliteOf: string | null
  /** 0..1, PageRank over what is drawn. */
  importance: number
  /** 0..1, how often shortest routes between other things pass through this. */
  bridge: number
  /** The group this belongs to, or -1 when it stands alone. */
  cluster: number
  x: number
  y: number
  vx?: number
  vy?: number
  fx?: number | null
  fy?: number | null
}

export interface SimLink {
  id: string
  source: SimNode
  target: SimNode
  /** The relation this line draws, when there is one. */
  relation: GraphNode | null
  /** Sideways offset in graph units, so parallel lines between one pair stay apart. */
  bend: number
  /**
   * A line to the owner. Everything is connected to you, so these say little about structure;
   * a line between you and an item the picture was drawn for is not one of them.
   */
  ego: boolean
}

export type Part = Participant

/** Something Datum worked out between two drawn items. It never shapes the layout. */
export interface PossibleLine {
  id: string
  source: SimNode
  target: SimNode
  connection: PossibleConnection
}

export interface Group {
  key: string
  label: string
  color: string
  ids: string[]
}

export interface Model {
  nodes: SimNode[]
  links: SimLink[]
  byId: Map<string, SimNode>
  relations: Structure['relations']
  memberOf: Map<string, string[]>
  entityCount: number
  /** The owner, when they are in the drawing. */
  you: SimNode | null
  /** How many items the graph was drawn from; with many, none of them is singled out. */
  focusCount: number
  clusters: Group[]
  islands: number
  kinds: Array<{ key: string; label: string; count: number }>
  /** Most important first, hubs and the owner excluded. */
  ranked: SimNode[]
  /** The people in the picture, most written about first. */
  people: SimNode[]
  /** Things that hold otherwise separate clusters together. */
  connectors: SimNode[]
  /** What the drawing means as a graph, shared with the assistant. */
  structure: Structure
  analysis: Analysis
  possible: PossibleLine[]
  /** The ways the drawn connections are held, for the key. */
  holdings: Set<ConnectionHolding>
}

/**
 * The drawable form of a graph: one dot per item, a joint for each relation among three or
 * more, one line per two-party relation. Everything it says about structure comes from
 * `@datum/graph`, so the assistant describes the same groups and importance.
 */
export function buildModel(data: GraphViewResponse, ownerId?: string): Model {
  const structure = buildStructure(data, { ownerId })
  const analysis = analyse(structure)

  const nodes: SimNode[] = []
  const byId = new Map<string, SimNode>()
  const topMentions = Math.max(
    1,
    ...[...structure.items.values()]
      .filter((item) => item.id !== structure.ownerId && partOf(item) === 'person')
      .map((item) => item.mentions ?? 0),
  )
  structure.full.forEachNode((id, attributes) => {
    const joint = attributes.hub !== null
    const graphNode = attributes.item ?? structure.relations.get(id)?.node
    if (!graphNode) return
    const you = id === structure.ownerId
    const person = !joint && !you && partOf(graphNode) === 'person'
    const importance = analysis.rank.get(id) ?? 0
    const mentions = graphNode.mentions ?? 0
    const satelliteOf = analysis.satellites.get(id) ?? null
    const node: SimNode = {
      id,
      node: graphNode,
      hub: joint,
      // People are sized by how much the owner writes about them; things by how they tie the
      // picture together, and smaller, so the people read first.
      radius: joint
        ? 4.5
        : you
          ? 15
          : person
            ? 10 + 8 * Math.sqrt(mentions / topMentions)
            : satelliteOf
              ? 4
              : 5 + 6 * Math.sqrt(importance),
      category: joint ? 'other' : you ? 'people' : categoryOf(graphNode),
      links: 0,
      ties: analysis.ties.get(id) ?? 0,
      you,
      person,
      initials: person || you ? initialsOf(graphNode.label) : '',
      caption: person ? (analysis.social.toYou.get(id) ?? null) : null,
      mentions,
      satelliteOf,
      importance,
      bridge: analysis.bridge.get(id) ?? 0,
      cluster: analysis.groupOf.get(id) ?? -1,
      x: Number.NaN,
      y: Number.NaN,
    }
    nodes.push(node)
    byId.set(id, node)
  })

  // Drawn for a few items, the lines between you and them are the point, not background.
  const fewRoots = nodes.filter((node) => node.node.isFocus).length <= 3
  const links: SimLink[] = []
  structure.full.forEachEdge((_key, edge, from, to) => {
    const a = byId.get(from)
    const b = byId.get(to)
    if (!a || !b) return
    const other = a.you ? b : a
    const ego = (a.you || b.you) && !(fewRoots && other.node.isFocus && !other.you)
    const joint = a.hub ? a : b.hub ? b : null
    if (joint) {
      const other = joint === a ? b : a
      links.push({
        id: `${joint.id}:${other.id}`,
        source: a,
        target: b,
        relation: joint.node,
        bend: 0,
        ego,
      })
      return
    }
    for (const tie of edge.ties) {
      links.push({
        id: tie.relationId,
        source: a,
        target: b,
        relation: structure.relations.get(tie.relationId)?.node ?? null,
        bend: 0,
        ego,
      })
    }
  })
  separateParallel(links)
  for (const link of links) {
    link.source.links += 1
    link.target.links += 1
  }

  const memberOf = new Map<string, string[]>()
  for (const [relationId, { parts }] of structure.relations) {
    for (const part of parts) memberOf.set(part.id, [...(memberOf.get(part.id) ?? []), relationId])
  }

  const nodeOf = (id: string) => byId.get(id)
  const clusters: Group[] = analysis.groups.map((group) => ({
    key: `cluster:${group.index}`,
    label: group.name,
    color: CLUSTER_COLORS[group.index % CLUSTER_COLORS.length] ?? 'var(--faint)',
    ids: group.members,
  }))
  if (analysis.loose.length) {
    clusters.push({
      key: 'cluster:loose',
      label: structure.ownerId ? 'Only through you' : 'On their own',
      color: 'var(--faint)',
      ids: analysis.loose,
    })
  }
  const present = (ids: string[]) => ids.flatMap((id) => nodeOf(id) ?? [])

  const kinds = new Map<string, { label: string; count: number }>()
  for (const { node } of structure.relations.values()) {
    const key = kindOf(node)
    const entry = kinds.get(key) ?? { label: node.typeLabels[0] ?? node.label, count: 0 }
    entry.count += 1
    kinds.set(key, entry)
  }

  return {
    nodes,
    links,
    byId,
    relations: structure.relations,
    memberOf,
    entityCount: structure.items.size,
    you: nodes.find((node) => node.you) ?? null,
    focusCount: nodes.filter((node) => node.node.isFocus).length,
    clusters,
    islands: analysis.islands,
    kinds: [...kinds.entries()]
      .map(([key, entry]) => ({ key, ...entry }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    ranked: present(analysis.ranked),
    people: nodes
      .filter((node) => node.person)
      .sort((a, b) => b.mentions - a.mentions || a.node.label.localeCompare(b.node.label)),
    connectors: present(analysis.connectors),
    structure,
    analysis,
    possible: data.possible.flatMap((connection) => {
      const [from, to] = connection.between.map((id) => byId.get(id))
      return from && to && !from.hub && !to.hub
        ? [{ id: connection.id, source: from, target: to, connection }]
        : []
    }),
    holdings: new Set(
      [...structure.relations.values()].flatMap(({ node }) => (node.held ? [node.held] : [])),
    ),
  }
}

/** Several lines between the same two things fan out as arcs instead of lying on top of each other. */
function separateParallel(links: SimLink[]): void {
  const lanes = new Map<string, SimLink[]>()
  for (const link of links) {
    const key =
      link.source.id < link.target.id
        ? `${link.source.id}|${link.target.id}`
        : `${link.target.id}|${link.source.id}`
    lanes.set(key, [...(lanes.get(key) ?? []), link])
  }
  for (const lane of lanes.values()) {
    lane.forEach((link, index) => {
      const offset = (index - (lane.length - 1) / 2) * 26
      link.bend = link.source.id < link.target.id ? offset : -offset
    })
  }
}

/** The group each drawn thing belongs to; a hub sits with the first thing it joins that has one. */
export function groupKeys(model: Model, groups: Group[]): Map<string, string> {
  const keys = new Map<string, string>()
  for (const group of groups) for (const id of group.ids) keys.set(id, group.key)
  for (const node of model.nodes) {
    if (!node.hub || keys.has(node.id)) continue
    const key = model.relations
      .get(node.id)
      ?.parts.map((part) => keys.get(part.id))
      .find(Boolean)
    if (key) keys.set(node.id, key)
  }
  return keys
}

export interface Reach {
  /** Steps from the focus items; a connection hub counts as half a step. */
  dist: Map<string, number>
  parent: Map<string, string>
  roots: SimNode[]
}

/** How far everything is from the focus: from you, unless a few specific items were asked about. */
export function reach(model: Model): Reach {
  let roots = model.nodes.filter((node) => node.node.isFocus && !node.hub)
  if (model.you && (model.you.node.isFocus || roots.length > 3 || !roots.length)) {
    roots = [model.you]
  }
  if (!roots.length) {
    const best = model.ranked[0]
    roots = best ? [best] : []
  }
  const { dist, parent } = reachFrom(
    model.structure,
    roots.map((root) => root.id),
  )
  return { dist, parent, roots }
}

export interface PathStep {
  from: string
  to: string
  via: string
}

export interface Path {
  nodes: Set<string>
  links: Set<string>
  steps: PathStep[]
  /** The only route goes through you, which explains little. */
  throughYou: boolean
}

/** The shortest route between two drawn things, going around you where it can. */
export function shortestPath(model: Model, fromId: string, toId: string): Path | null {
  const found = findPath(model.structure, fromId, toId)
  if (!found) return null
  const links = new Set<string>()
  const steps: PathStep[] = found.steps.map((step) => {
    const first = step.ties[0]
    if (step.joint) {
      links.add(`${step.joint}:${step.from}`)
      links.add(`${step.joint}:${step.to}`)
    } else if (first) {
      links.add(first.relationId)
    }
    return { from: step.from, to: step.to, via: first?.label ?? 'Connected' }
  })
  return { nodes: new Set(found.ids), links, steps, throughYou: found.throughOwner }
}

export interface Focus {
  nodes: Set<string>
  relations: Set<string>
  /** When set, only these lines light up. */
  links?: Set<string>
}

export function focusOf(model: Model, id: string | null): Focus | null {
  if (!id) return null
  const possible = model.possible.find((line) => line.id === id)
  if (possible)
    return { nodes: new Set([possible.source.id, possible.target.id]), relations: new Set() }
  const nodes = new Set<string>([id])
  const relations = new Set<string>()
  const relation = model.relations.get(id)
  if (relation) {
    relations.add(id)
    for (const part of relation.parts) nodes.add(part.id)
  } else {
    for (const relationId of model.memberOf.get(id) ?? []) {
      relations.add(relationId)
      for (const part of model.relations.get(relationId)?.parts ?? []) nodes.add(part.id)
    }
  }
  for (const link of model.links) {
    if (!link.relation && (link.source.id === id || link.target.id === id)) {
      nodes.add(link.source.id)
      nodes.add(link.target.id)
    }
  }
  return { nodes, relations }
}

export function focusOfPath(model: Model, path: Path): Focus {
  const relations = new Set<string>()
  for (const link of model.links) {
    if (path.links.has(link.id) && link.relation) relations.add(link.relation.id)
  }
  return { nodes: path.nodes, relations, links: path.links }
}
