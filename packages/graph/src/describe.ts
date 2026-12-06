import type { Analysis } from './analysis'
import type { Structure } from './structure'

export interface Mention {
  id: string
  label: string
  type: string | null
}

export interface GraphDigest {
  items: number
  connections: number
  /** The owner, when they are in the picture, and who they are tied to directly. */
  you: (Mention & { tiedTo: Mention[] }) | null
  /** Most important first, measured without the owner's own lines. */
  keyItems: Array<Mention & { ties: number }>
  groups: Array<{ name: string; size: number; members: Mention[] }>
  /** Hold otherwise separate groups together. */
  connectors: Mention[]
  /** Tied to nothing except the owner. */
  onlyThroughYou: Mention[]
  separatePieces: number
}

const LIMITS = { key: 8, groups: 6, members: 8, listed: 12 }

/**
 * A compact, factual summary of a graph for the assistant: who matters, what hangs together
 * and what bridges it. It is the same analysis the picture uses, so both name the same groups.
 */
export function describe(structure: Structure, analysis: Analysis): GraphDigest {
  const mention = (id: string): Mention => {
    const item = structure.items.get(id)
    return { id, label: item?.label ?? id, type: item?.typeLabels[0] ?? null }
  }
  const { ownerId } = structure
  const tiedToYou = ownerId
    ? structure.full
        .neighbors(ownerId)
        .flatMap((id) => (structure.items.has(id) ? [id] : structure.full.neighbors(id)))
        .filter(
          (id, at, all) => id !== ownerId && structure.items.has(id) && all.indexOf(id) === at,
        )
    : []
  return {
    items: structure.items.size,
    connections: structure.relationCount,
    you: ownerId
      ? { ...mention(ownerId), tiedTo: tiedToYou.slice(0, LIMITS.listed).map(mention) }
      : null,
    keyItems: analysis.ranked.slice(0, LIMITS.key).map((id) => ({
      ...mention(id),
      ties: analysis.ties.get(id) ?? 0,
    })),
    groups: analysis.groups.slice(0, LIMITS.groups).map((group) => ({
      name: group.name,
      size: group.members.length,
      members: group.members.slice(0, LIMITS.members).map(mention),
    })),
    connectors: analysis.connectors.map(mention),
    onlyThroughYou: ownerId ? analysis.loose.slice(0, LIMITS.listed).map(mention) : [],
    separatePieces: analysis.islands,
  }
}
