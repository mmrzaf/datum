import louvain from 'graphology-communities-louvain'
import { connectedComponents } from 'graphology-components'
import betweenness from 'graphology-metrics/centrality/betweenness.js'
import pagerank from 'graphology-metrics/centrality/pagerank.js'
import { partOf, type Social, seeded, socialOf } from './social'
import { isJoint, type Structure, type StructureGraph } from './structure'

export interface Group {
  /** Stable within one analysis: 0 is the biggest. */
  index: number
  /** The member the group is organised around. */
  anchor: string
  /** What to call it: the setting its people share, or its people, or what it is organised around. */
  name: string
  /** Most important first. */
  members: string[]
  /** The people in it, most mentioned first; empty for a group of things. */
  people: string[]
  /** The setting it is named after, when there is one. */
  setting: string | null
}

export interface Analysis {
  /** 0..1, PageRank over the structure (owner and joints excluded from the scale). */
  rank: Map<string, number>
  /** 0..1, how often shortest routes between other things pass through this. */
  bridge: Map<string, number>
  /** Lines to other things, not counting the owner. */
  ties: Map<string, number>
  /** The group each item belongs to; items on their own are absent. */
  groupOf: Map<string, number>
  groups: Group[]
  /** Items that stand alone once the owner is set aside. */
  loose: string[]
  /** Items that hold otherwise separate groups together, strongest first. */
  connectors: string[]
  /** Every item but the owner, most important first. */
  ranked: string[]
  /** Pieces of the structure that are tied together (joints included), biggest first. */
  pieces: string[][]
  /** Separate pieces of the whole picture, owner included. */
  islands: number
  /** The people and what binds them. */
  social: Social
  /**
   * Things tied to exactly one other item, by that item: they belong to it and are drawn
   * beside it instead of being given a place of their own. People are never satellites.
   */
  satellites: Map<string, string>
}

/** Largest first, then by the first id, so numbering never depends on iteration order. */
const bySize = (a: string[], b: string[]) =>
  b.length - a.length || ((a[0] ?? '') < (b[0] ?? '') ? -1 : 1)

function normalised(values: Record<string, number>, skip: (id: string) => boolean) {
  const out = new Map<string, number>()
  let top = 0
  for (const [id, value] of Object.entries(values)) if (!skip(id)) top = Math.max(top, value)
  for (const [id, value] of Object.entries(values)) {
    out.set(id, skip(id) || top <= 0 ? 0 : value / top)
  }
  return out
}

export function analyse(structure: Structure): Analysis {
  const { full, structural, ownerId } = structure
  const joint = (id: string) => isJoint(structural, id)

  const empty = structural.order === 0
  const edgeless = structural.size === 0
  const rank = empty
    ? {}
    : pagerank(structural, { getEdgeWeight: 'strength', alpha: 0.85, maxIterations: 1000 })
  // Distance, not affinity: a route through a joint is shorter than one through a person.
  const between = empty || edgeless ? {} : betweenness(structural, { getEdgeWeight: 'length' })
  const community: Record<string, number> = edgeless
    ? {}
    : louvain(structural, { getEdgeWeight: 'strength', randomWalk: false, rng: seeded(1) })

  const rankOf = normalised(rank, joint)
  const bridgeOf = normalised(between, joint)

  // Equal importance is settled by name, so a group is named after something readable and the
  // same one every time.
  const name = (id: string) => structure.items.get(id)?.label ?? id
  const ranked = structural
    .filterNodes((id) => !joint(id))
    .sort(
      (a, b) =>
        (rankOf.get(b) ?? 0) - (rankOf.get(a) ?? 0) ||
        name(a).localeCompare(name(b)) ||
        (a < b ? -1 : 1),
    )

  const social = socialOf(structure)
  const satellites = satellitesOf(structure, ranked)
  const { groups, groupOf } = grouping(structure, social, satellites, ranked, community, name)
  const loose = ranked.filter((id) => !groupOf.has(id))

  const connectors =
    groups.length > 1 ? ranked.filter((id) => (bridgeOf.get(id) ?? 0) >= 0.2).slice(0, 4) : []

  const ties = new Map<string, number>()
  structural.forEachNode((id) => ties.set(id, structural.degree(id)))
  if (ownerId) ties.set(ownerId, 0)

  return {
    rank: rankOf,
    bridge: bridgeOf,
    ties,
    groupOf,
    groups,
    loose,
    connectors,
    ranked,
    pieces: piecesOf(structural),
    islands: piecesOf(full).length,
    social,
    satellites,
  }
}

/**
 * Groups, people first: the communities among people, each joined by the settings and subjects
 * tied straight to its members; what no group of people reaches is grouped by the communities of
 * the whole structure, and a satellite goes where the item it hangs from goes. Groups have more
 * than one member; the rest stand alone.
 */
function grouping(
  structure: Structure,
  social: Social,
  satellites: Map<string, string>,
  ranked: string[],
  community: Record<string, number>,
  name: (id: string) => string,
): { groups: Group[]; groupOf: Map<string, number> } {
  const { structural, items } = structure
  const groupOf = new Map<string, number>()
  const order = new Map(ranked.map((id, i) => [id, i]))
  const byRank = (a: string, b: string) => (order.get(a) ?? 0) - (order.get(b) ?? 0)
  const groups: Group[] = social.groups.map((group, index) => {
    for (const id of group.people) groupOf.set(id, index)
    return {
      index,
      anchor: group.setting ?? (group.people[0] as string),
      name: group.name,
      members: [...group.people],
      people: group.people,
      setting: group.setting,
    }
  })

  // Items next to a group's people join the group most of their people belong to.
  const near = (id: string) =>
    structural
      .neighbors(id)
      .flatMap((next) => (isJoint(structural, next) ? structural.neighbors(next) : [next]))
      .filter((next) => next !== id)
  for (const id of ranked) {
    if (groupOf.has(id) || satellites.has(id) || partOf(items.get(id)) === 'person') continue
    const votes = new Map<number, number>()
    for (const next of near(id)) {
      const index = partOf(items.get(next)) === 'person' ? groupOf.get(next) : undefined
      if (index !== undefined) votes.set(index, (votes.get(index) ?? 0) + 1)
    }
    const [winner] = [...votes].sort(([a, x], [b, y]) => y - x || a - b)
    if (winner) groupOf.set(id, winner[0])
  }

  // The rest keep the communities of the whole structure, counted with their satellites.
  const rest = new Map<number, string[]>()
  for (const id of ranked) {
    const index = community[satellites.get(id) ?? id]
    if (groupOf.has(id) || index === undefined) continue
    rest.set(index, [...(rest.get(index) ?? []), id])
  }
  for (const list of [...rest.values()].filter((list) => list.length > 1).sort(bySize)) {
    if (list.some((id) => groupOf.has(satellites.get(id) ?? ''))) continue
    const members = list.sort(byRank)
    const index = groups.length
    for (const id of members) groupOf.set(id, index)
    const [first, second] = members as [string, string]
    groups.push({
      index,
      anchor: first,
      name: members.length === 2 ? `${name(first)} & ${name(second)}` : `Around ${name(first)}`,
      members,
      people: members.filter((id) => partOf(items.get(id)) === 'person'),
      setting: null,
    })
  }
  for (const [id, anchor] of satellites) {
    const index = groupOf.get(anchor)
    if (index === undefined) groupOf.delete(id)
    else groupOf.set(id, index)
  }
  for (const group of groups) {
    group.members = ranked.filter((id) => groupOf.get(id) === group.index)
  }
  // An item and what hangs from it alone are not a group.
  const kept = groups.filter(
    (group) => group.members.filter((id) => !satellites.has(id)).length > 1,
  )
  const renumber = new Map(kept.map((group, index) => [group.index, index]))
  for (const [id, index] of groupOf) {
    const next = renumber.get(index)
    if (next === undefined) groupOf.delete(id)
    else groupOf.set(id, next)
  }
  return { groups: kept.map((group, index) => ({ ...group, index })), groupOf }
}

/** Things with a single tie, outside the focus, by the one item they hang from. */
function satellitesOf(structure: Structure, ranked: string[]): Map<string, string> {
  const { structural, items } = structure
  const satellites = new Map<string, string>()
  for (const id of [...ranked].reverse()) {
    const item = items.get(id)
    if (!item || item.isFocus || partOf(item) === 'person' || structural.degree(id) !== 1) continue
    const [anchor] = structural.neighbors(id) as [string]
    if (isJoint(structural, anchor) || satellites.has(anchor)) continue
    satellites.set(id, anchor)
  }
  return satellites
}

function piecesOf(graph: StructureGraph): string[][] {
  if (graph.order === 0) return []
  return connectedComponents(graph)
    .map((ids) => [...ids].sort())
    .sort(bySize)
}
