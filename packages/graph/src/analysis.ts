import louvain from 'graphology-communities-louvain'
import { connectedComponents } from 'graphology-components'
import betweenness from 'graphology-metrics/centrality/betweenness.js'
import pagerank from 'graphology-metrics/centrality/pagerank.js'
import { isJoint, type Structure, type StructureGraph } from './structure'

export interface Group {
  /** Stable within one analysis: 0 is the biggest. */
  index: number
  /** The member the group is organised around. */
  anchor: string
  /** What to call it: the pair for two, otherwise the member it is organised around. */
  name: string
  /** Most important first. */
  members: string[]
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
}

/** A small seeded generator, so the same graph always gets the same groups. */
function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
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

  // Groups are the communities with more than one real member; the rest stand alone.
  const members = new Map<number, string[]>()
  for (const id of ranked) {
    const index = community[id]
    if (index !== undefined) members.set(index, [...(members.get(index) ?? []), id])
  }
  const real = [...members.values()].filter((list) => list.length > 1).sort(bySize)
  const groupOf = new Map<string, number>()
  const groups: Group[] = real.map((list, index) => {
    for (const id of list) groupOf.set(id, index)
    const [first, second] = list as [string, string]
    return {
      index,
      anchor: first,
      name: list.length === 2 ? `${name(first)} & ${name(second)}` : `Around ${name(first)}`,
      members: list,
    }
  })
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
  }
}

function piecesOf(graph: StructureGraph): string[][] {
  if (graph.order === 0) return []
  return connectedComponents(graph)
    .map((ids) => [...ids].sort())
    .sort(bySize)
}
