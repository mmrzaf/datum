import type { GraphNode, GraphResponse } from '@datum/contracts'
import Graph from 'graphology'

/** One relation as the graph sees it: what it is called and which kind it is. */
export interface Tie {
  relationId: string
  label: string
  typeKey: string
}

export interface Participant {
  id: string
  role: string
}

export interface NodeAttributes {
  /** The item itself; absent for the joint that stands for a many-way relation. */
  item: GraphNode | null
  /** Set for a joint: the relation it stands for and everyone it joins. */
  hub: { tie: Tie; parts: Participant[] } | null
}

export interface EdgeAttributes {
  /** How firmly two things are tied: the number of relations between them. For ranking and grouping. */
  strength: number
  /** How far apart they are: a joint counts half, so passing through one is a single step. For routes. */
  length: number
  ties: Tie[]
}

export type StructureGraph = Graph<NodeAttributes, EdgeAttributes>

/**
 * What a graph response means as a graph, defined once so the picture and the assistant
 * agree. Two-party relations are plain lines (several between the same two merge into one
 * stronger tie); relations among three or more keep a joint node; and the owner is left out
 * of `structural`, because everything is connected to them and those lines say nothing about
 * how the rest hangs together.
 */
export interface Structure {
  /** Everything, owner included. */
  full: StructureGraph
  /** Everything but the owner. */
  structural: StructureGraph
  ownerId: string | null
  items: Map<string, GraphNode>
  /** Every relation that joins at least two things, with who takes part and in what role. */
  relations: Map<string, { node: GraphNode; parts: Participant[] }>
  /** Number of relations drawn, one per relation however many things it joins. */
  relationCount: number
}

export const JOINT_LENGTH = 0.5

const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

function tieOf(relation: GraphNode): Tie {
  return {
    relationId: relation.id,
    label: relation.label,
    typeKey: relation.relationTypeKey ?? relation.typeKeys[0] ?? '',
  }
}

export function buildStructure(
  response: Pick<GraphResponse, 'nodes' | 'edges'>,
  options: { ownerId?: string | undefined } = {},
): Structure {
  const relations = new Map(
    response.nodes.filter((node) => node.kind === 'relation').map((node) => [node.id, node]),
  )
  const items = new Map(
    response.nodes.filter((node) => node.kind !== 'relation').map((node) => [node.id, node]),
  )

  // Who takes part in each relation. The server only ever joins a relation to its participants.
  const parts = new Map<string, Participant[]>()
  for (const edge of response.edges) {
    const fromRelation = relations.has(edge.from)
    if (fromRelation === relations.has(edge.to)) continue
    const relationId = fromRelation ? edge.from : edge.to
    const other = fromRelation ? edge.to : edge.from
    if (!items.has(other)) continue
    const list = parts.get(relationId) ?? []
    if (!list.some((part) => part.id === other)) list.push({ id: other, role: edge.roleLabel })
    parts.set(relationId, list)
  }

  const full: StructureGraph = new Graph({ type: 'undirected', multi: false })
  // Sorted insertion makes every result below independent of the order the server answered in.
  for (const item of [...items.values()].sort(byId)) {
    full.addNode(item.id, { item, hub: null })
  }
  const link = (a: string, b: string, tie: Tie, length: number) => {
    if (a === b || !full.hasNode(a) || !full.hasNode(b)) return
    if (full.hasEdge(a, b)) {
      const edge = full.getEdgeAttributes(a, b)
      if (!edge.ties.some((existing) => existing.relationId === tie.relationId)) {
        edge.ties.push(tie)
        edge.strength += 1
      }
      edge.length = Math.min(edge.length, length)
    } else {
      full.addEdge(a, b, { strength: 1, length, ties: [tie] })
    }
  }

  const joined = new Map<string, { node: GraphNode; parts: Participant[] }>()
  let relationCount = 0
  for (const [relationId, list] of [...parts.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const node = relations.get(relationId)
    if (list.length < 2 || !node) continue
    joined.set(relationId, { node, parts: list })
    relationCount += 1
    const tie = tieOf(node)
    const [first, second] = list
    if (list.length === 2 && first && second) {
      link(first.id, second.id, tie, 1)
    } else {
      full.addNode(relationId, { item: null, hub: { tie, parts: list } })
      for (const part of [...list].sort(byId)) link(relationId, part.id, tie, JOINT_LENGTH)
    }
  }

  const structural = full.copy()
  const ownerId = options.ownerId && items.has(options.ownerId) ? options.ownerId : null
  if (ownerId) structural.dropNode(ownerId)
  return { full, structural, ownerId, items, relations: joined, relationCount }
}

export const isJoint = (graph: StructureGraph, id: string): boolean =>
  graph.hasNode(id) && graph.getNodeAttribute(id, 'hub') !== null
