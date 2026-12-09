import type { Analysis } from './analysis'
import { partOf } from './social'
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
  /** The people, most written about first, with how they stand to the owner when that is stated. */
  people: Array<Mention & { toYou: string | null; notes: number }>
  /** Most important first, measured without the owner's own lines. */
  keyItems: Array<Mention & { ties: number }>
  /** Named after the setting their people share, when one does. */
  groups: Array<{ name: string; size: number; people: Mention[]; members: Mention[] }>
  /** Settings two or more of the people share, with how many share each. */
  shared: Array<Mention & { people: number }>
  /** Hold otherwise separate groups together. */
  connectors: Mention[]
  /** Tied to nothing except the owner. */
  onlyThroughYou: Mention[]
  separatePieces: number
}

const LIMITS = { people: 12, key: 8, groups: 6, members: 8, listed: 12 }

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
    people: analysis.ranked
      .filter((id) => partOf(structure.items.get(id)) === 'person')
      .map((id) => ({
        ...mention(id),
        toYou: analysis.social.toYou.get(id) ?? null,
        notes: structure.items.get(id)?.mentions ?? 0,
      }))
      .sort((a, b) => b.notes - a.notes || a.label.localeCompare(b.label))
      .slice(0, LIMITS.people),
    keyItems: analysis.ranked.slice(0, LIMITS.key).map((id) => ({
      ...mention(id),
      ties: analysis.ties.get(id) ?? 0,
    })),
    groups: analysis.groups.slice(0, LIMITS.groups).map((group) => ({
      name: group.name,
      size: group.members.length,
      people: group.people.slice(0, LIMITS.members).map(mention),
      members: group.members.slice(0, LIMITS.members).map(mention),
    })),
    shared: analysis.social.shared
      .slice(0, LIMITS.listed)
      .map(({ id, people }) => ({ ...mention(id), people: people.length })),
    connectors: analysis.connectors.map(mention),
    onlyThroughYou: ownerId ? analysis.loose.slice(0, LIMITS.listed).map(mention) : [],
    separatePieces: analysis.islands,
  }
}
