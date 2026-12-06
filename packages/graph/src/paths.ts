import { dijkstra } from 'graphology-shortest-path'
import type { Structure, StructureGraph, Tie } from './structure'

export interface PathStep {
  from: string
  to: string
  /** The relations that make this step; a step across a many-way relation has just that one. */
  ties: Tie[]
  /** The joint passed through, when the step crosses a many-way relation. */
  joint: string | null
}

export interface Path {
  /** Every node on the route, joints included, in order. */
  ids: string[]
  steps: PathStep[]
  /** True when the only route goes through the owner, which says little. */
  throughOwner: boolean
}

function stepsOf(graph: StructureGraph, ids: string[]): PathStep[] {
  const steps: PathStep[] = []
  let anchor = ids[0]
  let joint: string | null = null
  for (const id of ids.slice(1)) {
    const hub = graph.getNodeAttribute(id, 'hub')
    if (hub) {
      joint = id
      continue
    }
    if (anchor === undefined) break
    const ties = joint
      ? [graph.getNodeAttribute(joint, 'hub')?.tie].flatMap((tie) => (tie ? [tie] : []))
      : [...graph.getEdgeAttribute(anchor, id, 'ties')]
    steps.push({ from: anchor, to: id, ties, joint })
    anchor = id
    joint = null
  }
  return steps
}

/**
 * The shortest route between two things. Around the owner is tried first: once you are in the
 * picture almost any two things are "both connected to you", which explains nothing, so the
 * route through you is only a fallback and is flagged as such.
 */
export function findPath(structure: Structure, from: string, to: string): Path | null {
  if (from === to) return null
  const { full, structural, ownerId } = structure
  const around =
    structural.hasNode(from) && structural.hasNode(to)
      ? dijkstra.bidirectional(structural, from, to, 'length')
      : null
  if (around) return { ids: around, steps: stepsOf(structural, around), throughOwner: false }
  if (!full.hasNode(from) || !full.hasNode(to)) return null
  const through = dijkstra.bidirectional(full, from, to, 'length')
  if (!through) return null
  return {
    ids: through,
    steps: stepsOf(full, through),
    throughOwner: ownerId !== null && through.slice(1, -1).includes(ownerId),
  }
}

export interface Reach {
  /** Steps from the nearest root; a joint counts half. */
  dist: Map<string, number>
  parent: Map<string, string>
}

/** Every node reachable from `source`, with the length of the shortest route and the node before it. */
function routesFrom(graph: StructureGraph, source: string) {
  const routes: Array<{ to: string; length: number; before: string | undefined }> = []
  for (const path of Object.values(dijkstra.singleSource(graph, source, 'length'))) {
    let length = 0
    for (let i = 1; i < path.length; i += 1) {
      length += graph.getEdgeAttribute(path[i - 1] as string, path[i] as string, 'length')
    }
    routes.push({ to: path.at(-1) as string, length, before: path.at(-2) })
  }
  return routes
}

/** Distance and the way there from the nearest of several roots, over the whole picture. */
export function reachFrom(structure: Structure, roots: string[]): Reach {
  const dist = new Map<string, number>()
  const parent = new Map<string, string>()
  for (const root of roots) {
    if (!structure.full.hasNode(root)) continue
    for (const { to, length, before } of routesFrom(structure.full, root)) {
      if (length >= (dist.get(to) ?? Number.POSITIVE_INFINITY)) continue
      dist.set(to, length)
      if (before) parent.set(to, before)
      else parent.delete(to)
    }
  }
  return { dist, parent }
}

/** Distances from one node to every other in its piece, for laying the piece out. */
export function distancesWithin(graph: StructureGraph, source: string): Map<string, number> {
  const out = new Map<string, number>([[source, 0]])
  for (const { to, length } of routesFrom(graph, source)) out.set(to, length)
  return out
}
