import { distancesWithin } from '@datum/graph'
import type { Model, SimNode } from './graph-model'

const GOLDEN = Math.PI * (3 - Math.sqrt(5))

/**
 * Stress majorization: every pair of things ends up as far apart as the route between
 * them is long, so tightly tied things sit together and distant things sit apart. Unlike a
 * force simulation it has no random start and no settling time, and the same graph always
 * gives the same picture.
 */
function stress(
  members: SimNode[],
  dist: Float64Array[],
  unit: number,
  seeded: boolean,
  anchor: number,
) {
  const n = members.length
  if (!seeded) {
    // Start on rings around the best-tied member, by distance, spread by golden angle.
    const order = members
      .map((_, i) => i)
      .sort((a, b) => (dist[anchor]?.[a] ?? 0) - (dist[anchor]?.[b] ?? 0))
    order.forEach((i, rank) => {
      const node = members[i] as SimNode
      const r = (dist[anchor]?.[i] ?? 0) * unit
      node.x = Math.cos(rank * GOLDEN) * r
      node.y = Math.sin(rank * GOLDEN) * r
    })
  }
  for (let round = 0; round < 220; round += 1) {
    let moved = 0
    for (let i = 0; i < n; i += 1) {
      const a = members[i] as SimNode
      let sumX = 0
      let sumY = 0
      let sumW = 0
      for (let j = 0; j < n; j += 1) {
        if (i === j) continue
        const want = (dist[i]?.[j] ?? 1) * unit
        const w = 1 / (want * want)
        const b = members[j] as SimNode
        let dx = a.x - b.x
        let dy = a.y - b.y
        let len = Math.hypot(dx, dy)
        if (len < 1e-6) {
          dx = Math.cos(i * GOLDEN)
          dy = Math.sin(i * GOLDEN)
          len = 1
        }
        sumX += w * (b.x + (want * dx) / len)
        sumY += w * (b.y + (want * dy) / len)
        sumW += w
      }
      if (!sumW) continue
      const x = sumX / sumW
      const y = sumY / sumW
      moved += Math.hypot(x - a.x, y - a.y)
      a.x = x
      a.y = y
    }
    if (moved / n < unit * 0.002) break
  }
}

/**
 * Places everything for the "network" arrangement:
 * - every tied piece of the drawing is laid out by stress majorization;
 * - pieces are packed around the biggest one so nothing floats off alone;
 * - things connected to nothing but the owner stand on an outer orbit, grouped by kind;
 * - the owner sits in the middle of what they are connected to.
 * Lines to the owner are left out of the layout: everything has one, so they say nothing
 * about how the rest hangs together.
 */
export function networkLayout(model: Model, unit: number): void {
  const { structural } = model.structure
  const tied = model.analysis.pieces.filter((piece) => piece.length > 1)
  const lone = model.analysis.pieces
    .filter((piece) => piece.length === 1)
    .flatMap((piece) => model.byId.get(piece[0] as string) ?? [])

  type Piece = { cx: number; cy: number; radius: number; nodes: SimNode[] }
  const placed: Piece[] = []
  for (const ids of tied) {
    const members = ids.flatMap((id) => model.byId.get(id) ?? [])
    const dist = members.map((from) => {
      const lengths = distancesWithin(structural, from.id)
      return Float64Array.from(members, (to) => lengths.get(to.id) ?? Number.POSITIVE_INFINITY)
    })
    const seeded = members.every((node) => Number.isFinite(node.x) && Number.isFinite(node.y))
    let anchor = 0
    members.forEach((node, i) => {
      if (!node.hub && node.importance > (members[anchor]?.importance ?? -1)) anchor = i
    })
    stress(members, dist, unit, seeded, anchor)
    const cx = members.reduce((sum, node) => sum + node.x, 0) / members.length
    const cy = members.reduce((sum, node) => sum + node.y, 0) / members.length
    for (const node of members) {
      node.x -= cx
      node.y -= cy
    }
    const radius = Math.max(...members.map((node) => Math.hypot(node.x, node.y) + node.radius)) + 16
    placed.push({ cx: 0, cy: 0, radius, nodes: members })
  }
  // Things tied to nothing but the owner are small pieces of their own, grouped by kind so
  // neighbours in the packing are alike. They pack in after the bigger pieces.
  const you = model.you
  const singles = [...lone].sort(
    (a, b) => a.category.localeCompare(b.category) || a.node.label.localeCompare(b.node.label),
  )
  // With nothing else to stand in the middle, the owner holds the centre.
  const youPiece: Piece | null =
    you && !placed.length ? { cx: 0, cy: 0, radius: 30, nodes: [you] } : null
  if (youPiece) placed.push(youPiece)
  for (const node of singles) {
    node.x = 0
    node.y = 0
    placed.push({ cx: 0, cy: 0, radius: Math.max(node.radius + 14, 26), nodes: [node] })
  }

  // The biggest piece stays at the centre; the others settle as near it as they fit.
  const gap = unit * 0.3
  placed.forEach((piece, i) => {
    if (i === 0) return
    for (let ring = 0; ; ring += 8) {
      const steps = Math.max(1, Math.round((2 * Math.PI * ring) / 20))
      let found = false
      for (let s = 0; s < steps && !found; s += 1) {
        const angle = (s / steps) * 2 * Math.PI + i * GOLDEN
        const x = Math.cos(angle) * ring
        const y = Math.sin(angle) * ring
        if (
          placed.slice(0, i).every((other) => {
            return Math.hypot(x - other.cx, y - other.cy) >= piece.radius + other.radius + gap
          })
        ) {
          piece.cx = x
          piece.cy = y
          found = true
        }
      }
      if (found) break
    }
  })
  for (const piece of placed) {
    for (const node of piece.nodes) {
      node.x += piece.cx
      node.y += piece.cy
    }
  }

  if (you && !youPiece) {
    const mine = model.links
      .filter((link) => link.ego)
      .map((link) => (link.source === you ? link.target : link.source))
      .filter((node) => !node.hub && Number.isFinite(node.x))
    const near = mine.length ? mine : model.nodes.filter((node) => Number.isFinite(node.x))
    you.x = near.reduce((sum, node) => sum + node.x, 0) / Math.max(1, near.length)
    you.y = near.reduce((sum, node) => sum + node.y, 0) / Math.max(1, near.length)
  }
}
