import * as React from 'react'
import {
  type Arrangement,
  CAPTION_LINE,
  clip,
  DIAGONAL,
  hull,
  placeLabels,
  RING_NAMES,
  ringNameAngle,
  ringOf,
  type Side,
} from './graph-layout'
import {
  CATEGORIES,
  type Category,
  type Focus,
  type Group,
  kindOf,
  type Model,
  type SimLink,
  type SimNode,
  shownName,
} from './graph-model'
import { Shape } from './graph-shape'

export function isLit(link: SimLink, focus: Focus | null): boolean {
  if (!focus) return false
  if (focus.links) return focus.links.has(link.id)
  return link.relation
    ? focus.relations.has(link.relation.id)
    : focus.nodes.has(link.source.id) && focus.nodes.has(link.target.id)
}

/** The curve a line takes; parallel lines between one pair arc to either side. */
export function route(link: SimLink): { d: string; mx: number; my: number } {
  const { source: a, target: b, bend } = link
  const mx = (a.x + b.x) / 2
  const my = (a.y + b.y) / 2
  if (!bend) return { d: `M${a.x} ${a.y}L${b.x} ${b.y}`, mx, my }
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1
  const nx = -(b.y - a.y) / length
  const ny = (b.x - a.x) / length
  return {
    d: `M${a.x} ${a.y}Q${mx + nx * bend * 2} ${my + ny * bend * 2} ${b.x} ${b.y}`,
    mx: mx + nx * bend,
    my: my + ny * bend,
  }
}

/** Nothing is drawn before the layout has given it a place. */
export const placed = (node: SimNode) => Number.isFinite(node.x) && Number.isFinite(node.y)

export function lineShown(
  link: SimLink,
  visible: Set<string>,
  hiddenKinds: Set<string>,
  focus: Focus | null,
  showEgo: boolean,
): boolean {
  // Everything is connected to you, so those lines stay out of the way until asked for or
  // until the thing they belong to is picked.
  if (link.ego && !showEgo && !(focus && isLit(link, focus))) return false
  return (
    placed(link.source) &&
    placed(link.target) &&
    visible.has(link.source.id) &&
    visible.has(link.target.id) &&
    !(link.relation && hiddenKinds.has(kindOf(link.relation)))
  )
}

export function labelProps(side: Side, r: number, k: number) {
  const gap = 6 / k
  const d = r * DIAGONAL
  if (side === 'right') return { x: r + gap, y: 0, textAnchor: 'start' as const, central: true }
  if (side === 'left') return { x: -r - gap, y: 0, textAnchor: 'end' as const, central: true }
  if (side === 'above') return { x: 0, y: -r - gap, textAnchor: 'middle' as const, central: false }
  if (side === 'below-right')
    return { x: d + gap, y: d + 11 / k, textAnchor: 'start' as const, central: false }
  if (side === 'below-left')
    return { x: -d - gap, y: d + 11 / k, textAnchor: 'end' as const, central: false }
  if (side === 'above-right')
    return { x: d + gap, y: -d - gap, textAnchor: 'start' as const, central: false }
  if (side === 'above-left')
    return { x: -d - gap, y: -d - gap, textAnchor: 'end' as const, central: false }
  return { x: 0, y: r + 13 / k, textAnchor: 'middle' as const, central: false }
}

export const HALO_PAD = 20

export function Outline({
  group,
  nodes,
  k,
}: {
  group: Group
  nodes: SimNode[]
  k: number
}): React.ReactElement | null {
  if (nodes.length < 2 || group.key === 'cluster:loose') return null
  const points = hull(
    nodes.flatMap(
      (node): Array<[number, number]> => [
        [node.x - node.radius, node.y - node.radius],
        [node.x + node.radius, node.y - node.radius],
        [node.x - node.radius, node.y + node.radius],
        [node.x + node.radius, node.y + node.radius],
      ],
    ),
  )
  const top = Math.min(...nodes.map((node) => node.y - node.radius))
  const cx = nodes.reduce((sum, node) => sum + node.x, 0) / nodes.length
  // The name may be as wide as the outline, at about 6.5 screen pixels a character.
  const xs = nodes.map((node) => node.x)
  const room = Math.floor(((Math.max(...xs) - Math.min(...xs) + HALO_PAD * 2) * k) / 6.5) - 4
  return (
    <g pointerEvents="none">
      <g opacity={0.1}>
        <polygon
          points={points.map(([x, y]) => `${x},${y}`).join(' ')}
          fill={group.color}
          stroke={group.color}
          strokeWidth={HALO_PAD * 2}
          strokeLinejoin="round"
        />
      </g>
      <text
        x={cx}
        y={top - HALO_PAD - 7 / k}
        textAnchor="middle"
        fontSize={12 / k}
        fontWeight={600}
        fill={group.color}
        stroke="var(--panel)"
        strokeWidth={4 / k}
        paintOrder="stroke"
      >
        {clip(group.label, Math.max(34, room))} · {nodes.length}
      </text>
    </g>
  )
}

/** A ring's name, set just outside the ring where nothing else sits. */
function RingName({
  ring,
  k,
  angle,
  children,
}: {
  ring: Arrangement['rings'][number]
  k: number
  angle: number
  children: React.ReactNode
}): React.ReactElement {
  const out = ring.radius + 10 / k
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  return (
    <text
      x={cos * out}
      y={sin * out + (sin > 0.3 ? 9 / k : sin < -0.3 ? 0 : 4 / k)}
      textAnchor={cos > 0.3 ? 'start' : cos < -0.3 ? 'end' : 'middle'}
      fontSize={11 / k}
      fill="var(--muted)"
      stroke="var(--panel)"
      strokeWidth={4 / k}
      paintOrder="stroke"
    >
      {children}
    </text>
  )
}

export const Layer = React.memo(function Layer({
  model,
  tick,
  epoch,
  k,
  selectedId,
  focus,
  hidden,
  hiddenKinds,
  rings,
  groups,
  showEgo,
  showPossible,
}: {
  model: Model
  tick: number
  epoch: number
  k: number
  selectedId: string | null
  focus: Focus | null
  hidden: Set<Category>
  hiddenKinds: Set<string>
  rings: Arrangement['rings']
  groups: Group[]
  showEgo: boolean
  showPossible: boolean
  // `tick` changes whenever the layout moves, so the memo re-renders then.
}): React.ReactElement {
  void tick
  const grow = (radius: number) => radius * k ** -0.4

  const visible = React.useMemo(() => {
    const shown = new Set<string>()
    for (const node of model.nodes) {
      if (!node.hub) {
        if (!hidden.has(node.category)) shown.add(node.id)
        continue
      }
      const relation = model.relations.get(node.id)
      if (!relation || hiddenKinds.has(kindOf(relation.node))) continue
      if (
        relation.parts.every((part) => !hidden.has(model.byId.get(part.id)?.category ?? 'other'))
      ) {
        shown.add(node.id)
      }
    }
    return shown
  }, [model, hidden, hiddenKinds])

  // Names are chosen when the layout has settled, the zoom changes by a visible step, or the
  // focus changes, never on every animation frame.
  const stepK = 2 ** (Math.round(Math.log2(k) * 3) / 3)
  const labels = React.useMemo(() => {
    void epoch
    const edgeLines = focus
      ? model.links.filter(
          (link) => lineShown(link, visible, hiddenKinds, focus, showEgo) && isLit(link, focus),
        )
      : []
    return placeLabels(model, stepK, { focus, selectedId, visible, edgeLines })
  }, [model, epoch, stepK, focus, selectedId, visible, hiddenKinds, showEgo])

  return (
    <>
      {rings.map((ring) => (
        <g key={ring.step} pointerEvents="none">
          <circle
            r={ring.radius}
            fill="none"
            stroke="var(--line-strong)"
            strokeDasharray="5 6"
            strokeWidth={1.2}
            vectorEffect="non-scaling-stroke"
          />
          {120 * k >= 40 || ring.step % 3 === 0 ? (
            <RingName ring={ring} k={k} angle={ringNameAngle(ring, model.nodes)}>
              {RING_NAMES[ring.step] ?? `${ring.step} steps away`}
            </RingName>
          ) : null}
        </g>
      ))}
      {groups.map((group) => (
        <Outline
          key={group.key}
          group={group}
          nodes={group.ids.flatMap((id) => {
            const node = model.byId.get(id)
            return node && visible.has(id) && placed(node) ? [node] : []
          })}
          k={k}
        />
      ))}
      {model.links.map((link) => {
        if (!lineShown(link, visible, hiddenKinds, focus, showEgo)) return null
        const lit = isLit(link, focus)
        const dim = !!focus && !lit
        const crowded =
          link.source.links > model.entityCount * 0.5 || link.target.links > model.entityCount * 0.5
        const { d } = route(link)
        // Held on someone's word or worked out: drawn fainter than what the owner said.
        const firm = (link.relation?.held ?? 'own') === 'own'
        const hanging = !!(link.source.satelliteOf || link.target.satelliteOf)
        // A relation between two people is the social fabric, drawn in the people colour.
        const social = link.source.person && link.target.person
        // In Rings a line that does not step from one ring to the next cuts across the picture.
        const across =
          rings.length > 0 &&
          Math.abs(ringOf(link.source, rings) - ringOf(link.target, rings)) !== 1
        const strength = dim
          ? 0.12
          : lit
            ? 0.95
            : link.ego
              ? 0.22
              : across
                ? 0.2
                : crowded || hanging
                  ? 0.35
                  : 0.8
        return (
          <g key={link.id}>
            <path
              d={d}
              fill="none"
              stroke={lit ? 'var(--accent)' : social ? 'var(--viz-1)' : 'var(--graph-edge)'}
              strokeWidth={(lit ? 2 : social ? 1.8 : 1.2) * (firm ? 1 : 0.75)}
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
              opacity={firm ? strength : strength * 0.55}
            />
            {link.relation ? (
              <path
                data-link={link.relation.id}
                d={d}
                fill="none"
                stroke="transparent"
                strokeWidth={14}
                vectorEffect="non-scaling-stroke"
                className="cursor-pointer"
              />
            ) : null}
          </g>
        )
      })}
      {showPossible
        ? model.possible.map((line) => {
            if (!visible.has(line.source.id) || !visible.has(line.target.id)) return null
            if (!placed(line.source) || !placed(line.target)) return null
            const chosen = selectedId === line.id
            const d = `M${line.source.x},${line.source.y}L${line.target.x},${line.target.y}`
            return (
              <g key={`possible:${line.id}`}>
                <path
                  d={d}
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth={chosen ? 2 : 1.4}
                  strokeDasharray="4 5"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                  opacity={focus && !chosen ? 0.25 : chosen ? 0.95 : 0.7}
                />
                <path
                  data-link={line.id}
                  d={d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={14}
                  vectorEffect="non-scaling-stroke"
                  className="cursor-pointer"
                />
              </g>
            )
          })
        : null}
      {model.links.map((link) => {
        if (!labels.edges.has(link.id) || !link.relation) return null
        const { mx, my } = route(link)
        return (
          <text
            key={`label:${link.id}`}
            x={mx}
            y={my}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize={11 / k}
            fill="var(--accent)"
            stroke="var(--panel)"
            strokeWidth={4 / k}
            paintOrder="stroke"
            pointerEvents="none"
          >
            {link.relation.label}
          </text>
        )
      })}
      {model.nodes.map((node) => {
        if (!visible.has(node.id) || !placed(node)) return null
        const r = grow(node.radius)
        const dim = !!focus && !focus.nodes.has(node.id)
        const active = selectedId === node.id
        const onPath = !!focus?.links && focus.nodes.has(node.id)
        const single = (node.node.isFocus && model.focusCount <= 3) || node.you
        const color =
          CATEGORIES.find((entry) => entry.key === node.category)?.color ?? 'var(--faint)'
        const side = labels.nodes.get(node.id)
        const place = side ? labelProps(side, r, k) : null
        return (
          // biome-ignore lint/a11y/useSemanticElements: SVG graph nodes cannot be HTML buttons
          <g
            key={node.id}
            data-node={node.id}
            transform={`translate(${node.x} ${node.y})`}
            opacity={dim ? 0.22 : 1}
            className="cursor-pointer outline-none [&:focus-visible_.ring]:opacity-100"
            role="button"
            tabIndex={0}
            aria-label={
              node.hub ? node.node.label : `${node.node.label}, ${node.node.typeLabels[0] ?? ''}`
            }
          >
            <circle r={Math.max(r + 4, 16 / k)} fill="transparent" />
            {node.hub ? (
              <rect
                x={-r}
                y={-r}
                width={r * 2}
                height={r * 2}
                rx={1.5}
                transform="rotate(45)"
                fill="var(--graph-edge)"
                stroke="var(--panel)"
                strokeWidth={1.5}
                vectorEffect="non-scaling-stroke"
              />
            ) : node.person || node.you ? (
              <Person node={node} r={r} k={k} color={color} single={single} />
            ) : (
              <Shape
                category={node.category}
                r={r}
                fill={color}
                stroke={single ? 'var(--ink)' : 'var(--panel)'}
                strokeWidth={single ? 2.5 : 1.5}
              />
            )}
            <circle
              className="ring opacity-0"
              r={r + 4 / k}
              fill="none"
              stroke="var(--accent)"
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
              style={active || onPath ? { opacity: 1 } : undefined}
            />
            {place ? (
              <text
                x={place.x}
                y={place.y - (side?.startsWith('above') && node.caption ? CAPTION_LINE / k : 0)}
                textAnchor={place.textAnchor}
                dominantBaseline={place.central ? 'central' : undefined}
                fontSize={(node.person || node.you ? 12.5 : 11.5) / k}
                fontWeight={node.node.isFocus || node.you || active ? 650 : node.person ? 550 : 420}
                fill={node.person || node.you ? 'var(--ink)' : 'var(--ink-soft)'}
                stroke="var(--panel)"
                strokeWidth={4 / k}
                strokeLinejoin="round"
                paintOrder="stroke"
                pointerEvents="none"
              >
                {clip(shownName(node))}
                {node.caption ? (
                  <tspan
                    x={place.x}
                    dy={CAPTION_LINE / k}
                    fontSize={10.5 / k}
                    fontWeight={450}
                    fill="var(--muted)"
                  >
                    {node.caption}
                  </tspan>
                ) : null}
              </text>
            ) : null}
          </g>
        )
      })}
    </>
  )
})

/**
 * A person: a tinted disc in the people colour with their initials, so people stand apart from
 * the things around them at any size. You are drawn solid.
 */
function Person({
  node,
  r,
  k,
  color,
  single,
}: {
  node: SimNode
  r: number
  k: number
  color: string
  single: boolean
}): React.ReactElement {
  const solid = node.you
  return (
    <>
      <circle r={r} fill="var(--panel)" />
      <circle
        r={r}
        fill={color}
        fillOpacity={solid ? 1 : 0.16}
        stroke={single && !solid ? 'var(--ink)' : color}
        strokeWidth={single ? 2.5 : 1.6}
        vectorEffect="non-scaling-stroke"
      />
      {node.initials && r * k >= 8 ? (
        <text
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={r * (node.initials.length > 1 ? 0.78 : 0.95)}
          fontWeight={650}
          fill={solid ? 'var(--panel)' : color}
          pointerEvents="none"
        >
          {node.initials}
        </text>
      ) : null}
    </>
  )
}
