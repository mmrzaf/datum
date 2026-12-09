import type { GraphEdge, GraphNode, GraphViewResponse } from '@datum/contracts'

export const entity = (id: string, focus = false, label = id.toUpperCase()): GraphNode => ({
  id,
  kind: 'entity',
  label,
  typeKeys: ['core.person'],
  typeLabels: ['Person'],
  nature: 'person',
  isFocus: focus,
  degree: 1,
})

export const relation = (id: string, type = 'core.knows'): GraphNode => ({
  id,
  kind: 'relation',
  label: type,
  typeKeys: [type],
  typeLabels: [type],
  relationTypeKey: type,
  isFocus: false,
  degree: 0,
})

export const edge = (relationId: string, to: string, role = 'member'): GraphEdge => ({
  id: `${relationId}:${role}:${to}`,
  from: relationId,
  to,
  relationId,
  roleKey: role,
  roleLabel: role,
})

export const response = (nodes: GraphNode[], edges: GraphEdge[]): GraphViewResponse =>
  ({ nodes, edges, possible: [] }) as unknown as GraphViewResponse

/** Two-party relations among the given pairs, one relation node per pair. */
export function pairs(list: Array<[string, string]>, type = 'core.knows'): GraphViewResponse {
  const ids = [...new Set(list.flat())]
  const relations = list.map(([, ,], i) => relation(`rel${i}`, type))
  return response(
    [...ids.map((id) => entity(id)), ...relations],
    list.flatMap(([a, b], i) => [edge(`rel${i}`, a), edge(`rel${i}`, b)]),
  )
}
