import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceRadial,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
} from 'd3-force'
import {
  type Focus,
  type Group,
  groupKeys,
  type Model,
  type Reach,
  reach,
  type SimLink,
  type SimNode,
  shownName,
} from './graph-model'
import { networkLayout } from './graph-stress'

export type Arrange = 'network' | 'rings' | 'clusters'

export const RING_NAMES = ['', 'Directly connected', 'Two steps away', 'Three steps away']

export interface Arrangement {
  simulation: Simulation<SimNode, SimLink>
  /** Radii of the guide rings drawn behind the "rings" arrangement. */
  rings: Array<{ step: number; radius: number }>
  /** The outlines drawn behind the "clusters" arrangement. */
  groups: Group[]
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5))

/**
 * Give every node without a position a start next to something it is linked to.
 * Returns how many nodes already had one (those keep it, so redrawing does not
 * throw away the picture the person has in their head).
 */
export function seedPositions(model: Model, remembered: Map<string, { x: number; y: number }>) {
  let kept = 0
  for (const node of model.nodes) {
    const known = remembered.get(node.id)
    if (Number.isFinite(node.x) && Number.isFinite(node.y)) kept += 1
    else if (known) {
      node.x = known.x
      node.y = known.y
      kept += 1
    }
  }
  if (kept === 0) return 0
  for (let pass = 0; pass < 3; pass += 1) {
    let placed = 0
    for (const link of model.links) {
      for (const [from, to] of [
        [link.source, link.target],
        [link.target, link.source],
      ] as const) {
        if (Number.isFinite(to.x) || !Number.isFinite(from.x)) continue
        const angle = (placed + model.nodes.indexOf(to)) * GOLDEN
        to.x = from.x + Math.cos(angle) * 36
        to.y = from.y + Math.sin(angle) * 36
        placed += 1
      }
    }
    if (!placed) break
  }
  return kept
}

/**
 * Place the nodes of a radial tree: each node's sector is a share of its
 * parent's, sized by how many leaves hang below it, so branches never cross.
 */
function radialSeed(model: Model, reached: Reach, radiusOf: (step: number) => number, far: number) {
  const { dist, parent, roots } = reached
  const children = new Map<string, string[]>()
  const stray: string[] = []
  for (const node of model.nodes) {
    const up = parent.get(node.id)
    if (up) children.set(up, [...(children.get(up) ?? []), node.id])
    else if (!dist.has(node.id)) stray.push(node.id)
  }
  const leaves = new Map<string, number>()
  const weigh = (id: string): number => {
    const below = children.get(id) ?? []
    const value = below.length ? below.reduce((sum, child) => sum + weigh(child), 0) : 1
    leaves.set(id, value)
    return value
  }
  const rootIds = roots.map((root) => root.id)
  const forest = [...rootIds, ...stray]
  const total = forest.reduce((sum, id) => sum + weigh(id), 0) || 1
  const place = (id: string, from: number, to: number) => {
    const node = model.byId.get(id)
    if (!node) return
    const angle = (from + to) / 2
    const step = Math.ceil(dist.get(id) ?? far + 1)
    const radius = radiusOf(step)
    node.x = Math.cos(angle) * radius
    node.y = Math.sin(angle) * radius
    let cursor = from
    for (const child of children.get(id) ?? []) {
      const span = ((to - from) * (leaves.get(child) ?? 1)) / (leaves.get(id) ?? 1)
      place(child, cursor, cursor + span)
      cursor += span
    }
  }
  let cursor = -Math.PI / 2
  for (const id of forest) {
    const span = (2 * Math.PI * (leaves.get(id) ?? 1)) / total
    place(id, cursor, cursor + span)
    cursor += span
  }
}

export function arrangement(model: Model, arrange: Arrange, wide: boolean): Arrangement {
  const simulation = forceSimulation<SimNode>(model.nodes).stop()
  let rings: Arrangement['rings'] = []
  let groups: Group[] = []
  const collide = forceCollide<SimNode>().radius((node) => node.radius + (node.hub ? 4 : 10))

  if (arrange === 'rings') {
    const reached = reach(model)
    const { dist } = reached
    const far = Math.max(1, ...[...dist.values()].map((value) => Math.ceil(value)))
    const perRing = new Map<number, number>()
    for (const node of model.nodes) {
      const step = Math.ceil(dist.get(node.id) ?? far + 1)
      perRing.set(step, (perRing.get(step) ?? 0) + 1)
    }
    const rootCount = perRing.get(0) ?? 0
    const radius = new Map<number, number>([
      [0, rootCount > 1 ? (rootCount * 46) / (2 * Math.PI) : 0],
    ])
    for (let step = 1; step <= far + 1; step += 1) {
      const needed = ((perRing.get(step) ?? 0) * 46) / (2 * Math.PI)
      radius.set(step, Math.max((radius.get(step - 1) ?? 0) + 120, needed))
    }
    rings = [...radius.entries()]
      .filter(([step]) => step > 0 && step <= far && (perRing.get(step) ?? 0) > 0)
      .map(([step, value]) => ({ step, radius: value }))
    radialSeed(model, reached, (step) => radius.get(step) ?? 0, far)
    simulation
      .force(
        'link',
        linkForce(model, () => 70, 0.03),
      )
      .force('charge', forceManyBody<SimNode>().strength(-30))
      .force(
        'radial',
        forceRadial<SimNode>(
          (node) => radius.get(Math.ceil(dist.get(node.id) ?? far + 1)) ?? 0,
          0,
          0,
        ).strength(0.9),
      )
      .force('collide', collide)
  } else if (arrange === 'clusters') {
    groups = model.clusters
    const keyOf = groupKeys(model, groups)
    const size = new Map(groups.map((group) => [group.key, group.ids.length]))
    const order = [...groups].sort((a, b) => b.ids.length - a.ids.length)
    // Each group gets room for its outline; the ring they sit on grows to fit them all.
    const reachOf = (key: string) => 34 * Math.sqrt(size.get(key) ?? 1) + 46
    const around =
      order.reduce((sum, group) => sum + 2 * reachOf(group.key) + 30, 0) / (2 * Math.PI)
    const spread =
      order.length > 1 ? Math.max(around, 1.5 * Math.max(...order.map((g) => reachOf(g.key)))) : 0
    let angle = -Math.PI / 2
    const centers = new Map<string, { x: number; y: number }>()
    for (const group of order) {
      const share = (2 * reachOf(group.key) + 30) / Math.max(spread, 1)
      const mid = angle + share / 2
      centers.set(group.key, { x: Math.cos(mid) * spread, y: Math.sin(mid) * spread })
      angle += share
    }
    const centerOf = (node: SimNode) => centers.get(keyOf.get(node.id) ?? '') ?? { x: 0, y: 0 }
    model.nodes.forEach((node, i) => {
      if (Number.isFinite(node.x) && Number.isFinite(node.y)) return
      const center = centerOf(node)
      node.x = center.x + Math.cos(i * GOLDEN) * 12 * Math.sqrt(i + 1)
      node.y = center.y + Math.sin(i * GOLDEN) * 12 * Math.sqrt(i + 1)
    })
    const sameGroup = (link: SimLink) => keyOf.get(link.source.id) === keyOf.get(link.target.id)
    simulation
      .force(
        'link',
        forceLink<SimNode, SimLink>(model.links)
          .id((node) => node.id)
          .distance((link) => (sameGroup(link) ? 56 : 120))
          .strength((link) => (sameGroup(link) ? 0.12 : 0.008)),
      )
      .force('charge', forceManyBody<SimNode>().strength(-70).distanceMax(120))
      .force('x', forceX<SimNode>((node) => centerOf(node).x).strength(0.14))
      .force('y', forceY<SimNode>((node) => centerOf(node).y).strength(0.14))
      .force('collide', collide)
  } else {
    const unit = wide ? 40 : 54
    networkLayout(model, unit)
    // The picture is already solved. The simulation only has to keep things where they are,
    // give way when one is dragged, and keep dots from overlapping.
    simulation
      .force(
        'link',
        forceLink<SimNode, SimLink>(model.links.filter((link) => !link.ego))
          .id((node) => node.id)
          .distance(
            (link) =>
              Math.hypot(link.target.x - link.source.x, link.target.y - link.source.y) || unit,
          )
          .strength(0.35),
      )
      .force('collide', collide)
  }
  return { simulation, rings, groups }
}

function linkForce(model: Model, distance: (link: SimLink) => number, strength: number) {
  return forceLink<SimNode, SimLink>(model.links)
    .id((node) => node.id)
    .distance(distance)
    .strength(strength)
}

/** Runs the simulation to rest right away, from the given heat, so the result never depends on timers. */
export function settle(simulation: Simulation<SimNode, SimLink>, alpha = 1): void {
  simulation.alpha(alpha)
  const ticks = Math.ceil(
    Math.log(simulation.alphaMin() / alpha) / Math.log(1 - simulation.alphaDecay()),
  )
  for (let i = 0; i < ticks; i += 1) simulation.tick()
}

export interface View {
  x: number
  y: number
  k: number
}

export const MIN_K = 0.08
export const MAX_K = 4

/**
 * Names stick out from the dots by a fixed size on screen, whatever the zoom, so the picture
 * keeps a margin for them. On a narrow screen the margin is smaller, or nothing would be left.
 */
const NAME_MARGIN_PX = 96
const NAME_MARGIN_SHARE = 0.28

export function fit(nodes: SimNode[], width: number, height: number, pad = 56): View {
  const placed = nodes.filter((node) => Number.isFinite(node.x) && Number.isFinite(node.y))
  if (!placed.length || !width || !height) return { x: 0, y: 0, k: 1 }
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const node of placed) {
    minX = Math.min(minX, node.x - node.radius)
    maxX = Math.max(maxX, node.x + node.radius)
    minY = Math.min(minY, node.y - node.radius)
    maxY = Math.max(maxY, node.y + node.radius)
  }
  const padX = Math.max(pad, Math.min(NAME_MARGIN_PX, width * NAME_MARGIN_SHARE))
  const k = Math.max(
    MIN_K,
    Math.min(
      2,
      (width - padX * 2) / Math.max(1, maxX - minX),
      (height - pad * 2) / Math.max(1, maxY - minY),
    ),
  )
  return {
    k,
    x: width / 2 - ((minX + maxX) / 2) * k,
    y: height / 2 - ((minY + maxY) / 2) * k,
  }
}

export interface Box {
  x0: number
  y0: number
  x1: number
  y1: number
}

const CELL = 48

/** A coarse grid so each new label is only tested against its neighbours. */
class Occupancy {
  private cells = new Map<string, Array<{ box: Box; owner: string }>>()

  private each(box: Box, visit: (cell: Array<{ box: Box; owner: string }>) => boolean): boolean {
    for (let cx = Math.floor(box.x0 / CELL); cx <= Math.floor(box.x1 / CELL); cx += 1) {
      for (let cy = Math.floor(box.y0 / CELL); cy <= Math.floor(box.y1 / CELL); cy += 1) {
        const cell = this.cells.get(`${cx},${cy}`)
        if (cell && visit(cell)) return true
      }
    }
    return false
  }

  add(box: Box, owner: string): void {
    for (let cx = Math.floor(box.x0 / CELL); cx <= Math.floor(box.x1 / CELL); cx += 1) {
      for (let cy = Math.floor(box.y0 / CELL); cy <= Math.floor(box.y1 / CELL); cy += 1) {
        const key = `${cx},${cy}`
        const cell = this.cells.get(key)
        if (cell) cell.push({ box, owner })
        else this.cells.set(key, [{ box, owner }])
      }
    }
  }

  hits(box: Box, ignore?: string): boolean {
    return this.each(box, (cell) =>
      cell.some(
        (other) =>
          other.owner !== ignore &&
          box.x0 < other.box.x1 &&
          box.x1 > other.box.x0 &&
          box.y0 < other.box.y1 &&
          box.y1 > other.box.y0,
      ),
    )
  }
}

export type Side =
  | 'below'
  | 'right'
  | 'left'
  | 'above'
  | 'below-right'
  | 'below-left'
  | 'above-right'
  | 'above-left'
const SIDES: Side[] = [
  'below',
  'right',
  'left',
  'above',
  'below-right',
  'below-left',
  'above-right',
  'above-left',
]

/** How far along the radius a corner label starts, so it sits off the dot's shoulder. */
export const DIAGONAL = 0.75

export function clip(label: string, max = 26): string {
  return label.length > max ? `${label.slice(0, max - 1)}…` : label
}

/** Which ring a node sits on in the Rings arrangement: the ring nearest its distance out. */
export function ringOf(node: SimNode, rings: Arrangement['rings']): number {
  const distance = Math.hypot(node.x, node.y)
  let best = 0
  let gap = distance
  for (const ring of rings) {
    const off = Math.abs(distance - ring.radius)
    if (off < gap) {
      gap = off
      best = ring.step
    }
  }
  return best
}

/**
 * Where a ring's name goes: the middle of the widest stretch of the ring with no item on it, so the
 * name never sits on an item's own. Returns the angle, upward when the ring is empty.
 */
export function ringNameAngle(ring: Arrangement['rings'][number], nodes: SimNode[]): number {
  const angles = nodes
    .filter((node) => Math.abs(Math.hypot(node.x, node.y) - ring.radius) < ring.radius * 0.2)
    .map((node) => Math.atan2(node.y, node.x))
    .sort((a, b) => a - b)
  if (!angles.length) return -Math.PI / 2
  let best = { mid: -Math.PI / 2, gap: -1 }
  for (let i = 0; i < angles.length; i += 1) {
    const from = angles[i] as number
    const to =
      i + 1 < angles.length ? (angles[i + 1] as number) : (angles[0] as number) + 2 * Math.PI
    // Prefer the upper half a little, where a reader looks for a heading.
    const mid = (from + to) / 2
    const gap = (to - from) * (Math.sin(mid) < 0 ? 1.15 : 1)
    if (gap > best.gap) best = { mid, gap }
  }
  return best.mid
}

/** The line under a name: a second, smaller line takes this much more room. */
export const CAPTION_LINE = 13

function labelBox(
  side: Side,
  cx: number,
  cy: number,
  radius: number,
  width: number,
  extra: number,
): Box {
  if (side === 'below') {
    return {
      x0: cx - width / 2,
      x1: cx + width / 2,
      y0: cy + radius + 1,
      y1: cy + radius + 21 + extra,
    }
  }
  if (side === 'above') {
    return {
      x0: cx - width / 2,
      x1: cx + width / 2,
      y0: cy - radius - 21 - extra,
      y1: cy - radius - 1,
    }
  }
  if (side === 'right') {
    return { x0: cx + radius + 3, x1: cx + radius + 3 + width, y0: cy - 10, y1: cy + 10 + extra }
  }
  if (side === 'left') {
    return { x0: cx - radius - 3 - width, x1: cx - radius - 3, y0: cy - 10, y1: cy + 10 + extra }
  }
  const d = radius * DIAGONAL
  const x0 = side.endsWith('right') ? cx + d + 3 : cx - d - 3 - width
  const y0 = side.startsWith('below') ? cy + d : cy - d - 20 - extra
  return { x0, x1: x0 + width, y0, y1: y0 + 20 + extra }
}

export interface Labels {
  nodes: Map<string, Side>
  edges: Set<string>
}

/** Close enough that the small things hanging from an item get their names too. */
export const SATELLITE_NAMES_K = 1.5

/**
 * Decide which names to print and where. What is in play comes first, then people (the ones
 * written about most first), then everything else by importance; a thing hanging from a single
 * item is named only when that item is in play or the view is close. A name tries below, right,
 * left, then above before giving up, so names never cover each other or a dot.
 */
export function placeLabels(
  model: Model,
  k: number,
  options: {
    focus: Focus | null
    selectedId: string | null
    visible: Set<string>
    edgeLines: SimLink[]
  },
): Labels {
  const { focus, selectedId, visible, edgeLines } = options
  const nodes = new Map<string, Side>()
  const edges = new Set<string>()
  const occupied = new Occupancy()
  const screen = (node: SimNode) => ({
    cx: node.x * k,
    cy: node.y * k,
    radius: node.radius * k ** 0.6 + 2,
  })
  for (const node of model.nodes) {
    if (!visible.has(node.id)) continue
    const { cx, cy, radius } = screen(node)
    occupied.add({ x0: cx - radius, y0: cy - radius, x1: cx + radius, y1: cy + radius }, node.id)
  }
  const inPlay = (node: SimNode) => node.id === selectedId || !!focus?.nodes.has(node.id)
  const rank = (node: SimNode) =>
    (node.id === selectedId ? 4e6 : 0) +
    (focus?.nodes.has(node.id) ? 2e6 : 0) +
    (node.node.isFocus || node.you ? 1e6 : 0) +
    (node.person ? 5e5 + node.mentions : 0) +
    node.importance
  const candidates = model.nodes
    .filter((node) => !node.hub && visible.has(node.id))
    .filter((node) => {
      if (!node.satelliteOf || inPlay(node) || k >= SATELLITE_NAMES_K) return true
      // Around an item the picture was drawn for, what hangs from it is the point.
      return !!model.byId.get(node.satelliteOf)?.node.isFocus && model.focusCount <= 3
    })
    .sort((a, b) => rank(b) - rank(a))
  for (const node of candidates) {
    const forced = inPlay(node) || (node.node.isFocus && model.focusCount <= 3) || node.you
    const name = shownName(node)
    const width = Math.max(Math.min(name.length, 26) * 6.8, (node.caption?.length ?? 0) * 6) + 10
    const extra = node.caption ? CAPTION_LINE : 0
    const { cx, cy, radius } = screen(node)
    let chosen: { side: Side; box: Box } | null = null
    for (const side of SIDES) {
      const box = labelBox(side, cx, cy, radius, width, extra)
      if (!occupied.hits(box, node.id)) {
        chosen = { side, box }
        break
      }
    }
    if (!chosen && forced) {
      chosen = { side: 'below', box: labelBox('below', cx, cy, radius, width, extra) }
    }
    if (chosen) {
      nodes.set(node.id, chosen.side)
      occupied.add(chosen.box, node.id)
    }
  }
  for (const link of edgeLines) {
    const text = link.relation?.label
    if (!text || link.source.hub || link.target.hub) continue
    if (!visible.has(link.source.id) || !visible.has(link.target.id)) continue
    const mx = ((link.source.x + link.target.x) / 2) * k
    const my = ((link.source.y + link.target.y) / 2) * k
    const width = Math.min(text.length, 30) * 6.2 + 8
    const box = { x0: mx - width / 2, x1: mx + width / 2, y0: my - 9, y1: my + 9 }
    if (occupied.hits(box)) continue
    edges.add(link.id)
    occupied.add(box, link.id)
  }
  return { nodes, edges }
}

/** Convex hull (Andrew's monotone chain) of a set of points, counter-clockwise. */
export function hull(points: Array<[number, number]>): Array<[number, number]> {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  if (sorted.length < 3) return sorted
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const build = (list: Array<[number, number]>) => {
    const chain: Array<[number, number]> = []
    for (const point of list) {
      while (chain.length >= 2) {
        const a = chain[chain.length - 2]
        const b = chain[chain.length - 1]
        if (a && b && cross(a, b, point) <= 0) chain.pop()
        else break
      }
      chain.push(point)
    }
    chain.pop()
    return chain
  }
  return [...build(sorted), ...build([...sorted].reverse())]
}

/**
 * The connected item that lies most nearly in the direction of an arrow key, or null when
 * nothing lies within a quarter turn of it. Small diamonds standing for a connection are
 * passed through, so a key moves from one item to the next item, not to the connection.
 */
export function neighbourToward(model: Model, id: string, dx: number, dy: number): string | null {
  const from = model.byId.get(id)
  if (!from || !Number.isFinite(from.x) || !Number.isFinite(from.y)) return null
  const next = new Set<string>()
  for (const link of model.links) {
    for (const [a, b] of [
      [link.source, link.target],
      [link.target, link.source],
    ] as const) {
      if (a.id !== id) continue
      if (!b.hub) next.add(b.id)
      else {
        for (const other of model.links) {
          for (const end of [other.source, other.target]) {
            if (
              (other.source.id === b.id || other.target.id === b.id) &&
              !end.hub &&
              end.id !== id
            ) {
              next.add(end.id)
            }
          }
        }
      }
    }
  }
  const want = Math.atan2(dy, dx)
  let best: { id: string; cost: number } | null = null
  for (const other of next) {
    const node = model.byId.get(other)
    if (!node || !Number.isFinite(node.x) || !Number.isFinite(node.y)) continue
    const dist = Math.hypot(node.x - from.x, node.y - from.y)
    if (dist === 0) continue
    let turn = Math.abs(Math.atan2(node.y - from.y, node.x - from.x) - want)
    if (turn > Math.PI) turn = 2 * Math.PI - turn
    if (turn > Math.PI / 4) continue
    const cost = turn + dist / 2000
    if (!best || cost < best.cost) best = { id: other, cost }
  }
  return best?.id ?? null
}
