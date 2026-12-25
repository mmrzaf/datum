import type { ServiceContext } from '@datum/application'
import { todayIsoDate } from '@datum/contracts'
import { analyse, buildStructure, describe, findPath } from '@datum/graph'
import { type GraphContext, traverseGraph } from '@datum/query'
import { z } from 'zod'

/** What a graph tool found: the data for the model, which items it touched, a one-line summary. */
export interface GraphToolResult {
  payload: unknown
  objectIds: string[]
  summary: string
}

const needsId = (what: string): GraphToolResult => ({
  payload: { error: `${what} must be a valid object ID` },
  objectIds: [],
  summary: `${what} must be a valid object ID`,
})

const graphContextOf = (context: ServiceContext): GraphContext => ({
  db: context.db,
  ownerEntityId: context.ownerEntityId,
  timezone: context.timezone,
  locale: context.locale,
  baseCurrency: context.baseCurrency,
})

/** Earlier than anything a person's notes date. */
const EARLIEST = '1900-01-01'

const depthOf = (value: unknown, fallback: number, max: number) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.min(Math.max(Math.trunc(parsed), 1), max) : fallback
}

/**
 * The neighbourhood of one item, plus what the picture would show of it: who matters here,
 * which groups there are, what bridges them and what is tied to nothing but the owner. The
 * analysis is the same code the graph view runs, so both name the same groups.
 */
export async function traverseTool(
  context: ServiceContext,
  args: Record<string, unknown>,
): Promise<GraphToolResult> {
  const objectId = z.uuid().safeParse(args.objectId)
  if (!objectId.success) return needsId('objectId')
  const result = await traverseGraph(graphContextOf(context), {
    from: [objectId.data],
    depth: depthOf(args.depth, 1, 3),
    ...(Array.isArray(args.relationTypes)
      ? {
          relationTypes: args.relationTypes
            .slice(0, 20)
            .map(String)
            .filter((key) => key.length <= 200),
        }
      : {}),
    limits: { nodes: 100, relations: 180 },
    // What holds today by default; asked about the past, every period up to today, so a job
    // that ended is still there to answer "where did I work before".
    ...(args.past === true
      ? { scope: { validFrom: EARLIEST, validTo: todayIsoDate(context.timezone) } }
      : {}),
  })
  const structure = buildStructure(result, { ownerId: context.ownerEntityId })
  return {
    payload: {
      overview: describe(structure, analyse(structure)),
      ...result,
    },
    objectIds: result.nodes.map((node) => node.id),
    summary: `${result.nodes.length} node(s), ${result.edges.length} edge(s)${result.truncated ? ', truncated' : ''}`,
  }
}

/**
 * How two items are connected, as the shortest chain of relations. Routes around the owner
 * are preferred; when the only link is the owner, that is said so, because it explains little.
 */
export async function pathTool(
  context: ServiceContext,
  args: Record<string, unknown>,
): Promise<GraphToolResult> {
  const from = z.uuid().safeParse(args.from)
  const to = z.uuid().safeParse(args.to)
  if (!from.success) return needsId('from')
  if (!to.success) return needsId('to')
  const result = await traverseGraph(graphContextOf(context), {
    from: [from.data, to.data],
    depth: depthOf(args.depth, 3, 4),
    limits: { nodes: 200, relations: 360 },
  })
  const structure = buildStructure(result, { ownerId: context.ownerEntityId })
  const path = findPath(structure, from.data, to.data)
  const label = (id: string) => structure.items.get(id)?.label ?? id
  if (!path) {
    return {
      payload: {
        connected: false,
        note: `No chain of relations links them within ${depthOf(args.depth, 3, 4)} steps${result.truncated ? ', and the search was cut short' : ''}.`,
      },
      objectIds: [from.data, to.data],
      summary: 'No connection found',
    }
  }
  return {
    payload: {
      connected: true,
      throughOwner: path.throughOwner,
      ...(path.throughOwner
        ? { note: 'The only link is the owner, so they are connected only through the owner.' }
        : {}),
      steps: path.steps.map((step) => ({
        from: { id: step.from, label: label(step.from) },
        to: { id: step.to, label: label(step.to) },
        relations: step.ties.map((tie) => ({ id: tie.relationId, label: tie.label })),
      })),
    },
    objectIds: path.ids.filter((id) => structure.items.has(id)),
    summary: `${path.steps.length} step(s)${path.throughOwner ? ', through the owner' : ''}`,
  }
}
