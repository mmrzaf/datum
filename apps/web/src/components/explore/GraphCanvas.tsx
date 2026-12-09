import { useNavigate } from '@tanstack/react-router'
import type { Simulation } from 'd3-force'
import { Maximize2, Minus, Plus, RotateCcw, X } from 'lucide-react'
import * as React from 'react'
import { Button, Segmented } from '../ui'
import { Layer } from './GraphLayer'
import { FindBox, GraphPanel, GraphSelection, hasSelection } from './GraphPanel'
import {
  type Arrange,
  type Arrangement,
  arrangement,
  fit,
  MAX_K,
  MIN_K,
  neighbourToward,
  seedPositions,
  settle,
  type View,
} from './graph-layout'
import {
  type Category,
  focusOf,
  focusOfPath,
  type Group,
  type Model,
  type SimLink,
  type SimNode,
  shortestPath,
} from './graph-model'

export type Memory = Map<string, { x: number; y: number }>

/**
 * What the first view frames. On a phone the whole picture is too small to read, so it opens on
 * the people in the piece where most of them are tied together, and you; the rest is a pan or
 * "fit" away.
 */
/**
 * What a phone opens on: a dozen people around the one written about most, in the piece that
 * holds the most people, so names are readable at once. The rest is a pinch away.
 */
function framing(model: Model, width: number): SimNode[] {
  if (width >= 640) return model.nodes
  const pieces = model.analysis.pieces.map((ids) => new Set(ids))
  const peopleIn = (piece: Set<string>) => model.people.filter((node) => piece.has(node.id)).length
  const core = [...pieces].sort((a, b) => peopleIn(b) - peopleIn(a))[0]
  if (!core || peopleIn(core) < 2) return model.nodes
  const people = model.people.filter((node) => core.has(node.id))
  const lead = model.nodes.find((node) => node.node.isFocus && !node.you) ?? people[0]
  if (!lead) return model.nodes
  const near = [...people]
    .sort((a, b) => Math.hypot(a.x - lead.x, a.y - lead.y) - Math.hypot(b.x - lead.x, b.y - lead.y))
    .slice(0, PHONE_PEOPLE)
  return [lead, ...near, ...model.nodes.filter((node) => node.node.isFocus)]
}

const PHONE_PEOPLE = 12

export function addTo<T>(set: Set<T>, value: T): Set<T> {
  const next = new Set(set)
  if (next.has(value)) next.delete(value)
  else next.add(value)
  return next
}

export function Canvas({
  model,
  memory,
  onFocus,
  onExpand,
  lead,
  leading,
  partial,
  compact,
}: {
  model: Model
  leading?: React.ReactNode
  memory: Memory
  onFocus: (id: string) => void
  onExpand: (id: string) => void
  compact: boolean
  lead: React.ReactNode
  partial: string | null
}): React.ReactElement {
  const navigate = useNavigate()
  const frame = React.useRef<HTMLDivElement>(null)
  const svgRef = React.useRef<SVGSVGElement>(null)
  const simulation = React.useRef<Simulation<SimNode, SimLink> | null>(null)
  const [size, setSize] = React.useState({ width: 0, height: 0 })
  const [view, setView] = React.useState<View>({ x: 0, y: 0, k: 1 })
  const viewRef = React.useRef(view)
  viewRef.current = view
  const [tick, setTick] = React.useState(0)
  const [epoch, setEpoch] = React.useState(0)
  const [selectedId, setSelectedId] = React.useState<string | null>(null)
  const [pathTo, setPathTo] = React.useState<string | null>(null)
  const [hoverId, setHoverId] = React.useState<string | null>(null)
  const [panning, setPanning] = React.useState(false)
  const [hidden, setHidden] = React.useState<Set<Category>>(new Set())
  const [hiddenKinds, setHiddenKinds] = React.useState<Set<string>>(new Set())
  const [showYou, setShowYou] = React.useState(false)
  // Possible connections are a question, not part of the picture, so they are shown on request.
  const [showPossible, setShowPossible] = React.useState(false)
  const [pinned, setPinned] = React.useState<Set<string>>(new Set())
  const lastTap = React.useRef<{ id: string; at: number } | null>(null)
  const fitted = React.useRef(false)
  const [arrange, setArrange] = React.useState<Arrange>('network')
  const [rings, setRings] = React.useState<Arrangement['rings']>([])
  const [groups, setGroups] = React.useState<Group[]>([])
  const [layoutRun, setLayoutRun] = React.useState(0)
  const lastRun = React.useRef(0)
  const lastArrange = React.useRef<Arrange>('network')
  const sizeRef = React.useRef({ width: 0, height: 0 })
  sizeRef.current = size

  React.useEffect(() => {
    const arrangeChanged = lastArrange.current !== arrange
    lastArrange.current = arrange
    if (lastRun.current !== layoutRun) {
      lastRun.current = layoutRun
      memory.clear()
      for (const node of model.nodes) {
        node.x = Number.NaN
        node.y = Number.NaN
      }
    }
    for (const node of model.nodes) {
      node.fx = null
      node.fy = null
    }
    const kept = seedPositions(model, memory)
    const next = arrangement(model, arrange, compact)
    const sim = next.simulation
    const pad = compact ? 28 : arrange === 'clusters' ? 84 : 56
    const remember = () => {
      for (const node of model.nodes) {
        if (Number.isFinite(node.x) && Number.isFinite(node.y)) {
          memory.set(node.id, { x: node.x, y: node.y })
        }
      }
    }
    setPinned(new Set())
    setRings(next.rings)
    setGroups(next.groups)
    simulation.current = sim
    // Only dragging heats the simulation again; layouts are solved up front and then animated.
    sim.on('tick', () => setTick((value) => value + 1))
    sim.on('end', () => {
      remember()
      setEpoch((value) => value + 1)
    })

    const from = new Map<string, { x: number; y: number }>()
    for (const node of model.nodes) {
      if (Number.isFinite(node.x) && Number.isFinite(node.y))
        from.set(node.id, { x: node.x, y: node.y })
    }
    const calm = !arrangeChanged && kept >= model.nodes.length / 2
    sim.stop()
    settle(sim, kept === 0 ? 1 : calm ? 0.35 : 0.8)
    remember()
    const { width, height } = sizeRef.current
    const target = width && height ? fit(framing(model, width), width, height, pad) : null
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    let frame = 0
    if (kept === 0 || reduced) {
      if (target) setView(target)
      setTick((value) => value + 1)
      setEpoch((value) => value + 1)
    } else {
      // Glide from where things were to where the layout put them, so the change stays readable.
      const goal = new Map(model.nodes.map((node) => [node.id, { x: node.x, y: node.y }]))
      const begin = viewRef.current
      const started = performance.now()
      const duration = 520
      const step = (now: number) => {
        const t = Math.min(1, (now - started) / duration)
        const e = 1 - (1 - t) ** 3
        for (const node of model.nodes) {
          const a = from.get(node.id)
          const b = goal.get(node.id)
          if (!b) continue
          node.x = a ? a.x + (b.x - a.x) * e : b.x
          node.y = a ? a.y + (b.y - a.y) * e : b.y
        }
        if (!calm && target) {
          setView({
            k: begin.k + (target.k - begin.k) * e,
            x: begin.x + (target.x - begin.x) * e,
            y: begin.y + (target.y - begin.y) * e,
          })
        }
        setTick((value) => value + 1)
        if (t < 1) frame = requestAnimationFrame(step)
        else setEpoch((value) => value + 1)
      }
      frame = requestAnimationFrame(step)
    }
    return () => {
      cancelAnimationFrame(frame)
      remember()
      sim.on('tick', null)
      sim.on('end', null)
      sim.stop()
    }
  }, [model, memory, compact, arrange, layoutRun])

  React.useEffect(() => {
    const element = frame.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  React.useEffect(() => {
    if (fitted.current || !size.width || !size.height) return
    fitted.current = true
    setView(fit(framing(model, size.width), size.width, size.height, compact ? 28 : 56))
  }, [model, size, compact])

  const zoomAt = React.useCallback((px: number, py: number, factor: number) => {
    setView((current) => {
      const k = Math.min(MAX_K, Math.max(MIN_K, current.k * factor))
      const ratio = k / current.k
      return { k, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio }
    })
  }, [])

  React.useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = svg.getBoundingClientRect()
      const speed = event.ctrlKey ? 0.01 : 0.0016
      zoomAt(event.clientX - rect.left, event.clientY - rect.top, Math.exp(-event.deltaY * speed))
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
  }, [zoomAt])

  const select = (id: string | null) => {
    setSelectedId(id)
    setPathTo(null)
  }

  const pointers = React.useRef(new Map<number, { x: number; y: number }>())
  const gesture = React.useRef<{
    nodeId: string | null
    linkId: string | null
    startX: number
    startY: number
    moved: boolean
    pinch: number
  } | null>(null)

  const local = (event: React.PointerEvent) => {
    const rect = svgRef.current?.getBoundingClientRect()
    return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) }
  }

  const onPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    const target = event.target as Element
    const point = local(event)
    pointers.current.set(event.pointerId, point)
    event.currentTarget.setPointerCapture(event.pointerId)
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      gesture.current = {
        nodeId: null,
        linkId: null,
        startX: 0,
        startY: 0,
        moved: true,
        pinch: Math.hypot((a?.x ?? 0) - (b?.x ?? 0), (a?.y ?? 0) - (b?.y ?? 0)),
      }
      return
    }
    gesture.current = {
      nodeId: target.closest('[data-node]')?.getAttribute('data-node') ?? null,
      linkId: target.closest('[data-link]')?.getAttribute('data-link') ?? null,
      startX: point.x,
      startY: point.y,
      moved: false,
      pinch: 0,
    }
    setPanning(true)
  }

  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const current = gesture.current
    const previous = pointers.current.get(event.pointerId)
    if (!current || !previous) return
    const point = local(event)
    pointers.current.set(event.pointerId, point)

    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      if (!a || !b) return
      const distance = Math.hypot(a.x - b.x, a.y - b.y)
      if (current.pinch > 0) zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, distance / current.pinch)
      current.pinch = distance
      return
    }
    if (!current.moved && Math.hypot(point.x - current.startX, point.y - current.startY) < 4) return
    current.moved = true
    const sim = simulation.current
    const node = current.nodeId ? model.byId.get(current.nodeId) : undefined
    if (node && sim) {
      const { x, y, k } = viewRef.current
      node.fx = (point.x - x) / k
      node.fy = (point.y - y) / k
      sim.alphaTarget(0.25).restart()
    } else {
      setView((value) => ({
        ...value,
        x: value.x + point.x - previous.x,
        y: value.y + point.y - previous.y,
      }))
    }
  }

  const endGesture = (event: React.PointerEvent<SVGSVGElement>) => {
    const current = gesture.current
    pointers.current.delete(event.pointerId)
    if (pointers.current.size > 0) {
      gesture.current = current ? { ...current, pinch: 0 } : null
      return
    }
    gesture.current = null
    setPanning(false)
    if (!current) return
    const node = current.nodeId ? model.byId.get(current.nodeId) : undefined
    if (node) simulation.current?.alphaTarget(0)
    if (node && current.moved) {
      setPinned((value) => new Set(value).add(node.id))
      return
    }
    if (current.moved) return
    const now = Date.now()
    if (node && lastTap.current?.id === node.id && now - lastTap.current.at < 400) {
      unpin(node.id)
      lastTap.current = null
      return
    }
    lastTap.current = node ? { id: node.id, at: now } : null
    if (compact && node) {
      void navigate({
        to: '.',
        search: (previous: Record<string, unknown>) => ({ ...previous, o: node.id }),
      })
      return
    }
    const from = selectedId ? model.byId.get(selectedId) : undefined
    if (event.shiftKey && node && !node.hub && from && !from.hub && from.id !== node.id) {
      setPathTo(node.id)
      return
    }
    select(current.nodeId ?? current.linkId)
  }

  const unpin = (id: string) => {
    const node = model.byId.get(id)
    if (!node) return
    node.fx = null
    node.fy = null
    simulation.current?.alpha(0.3).restart()
    setPinned((value) => {
      const next = new Set(value)
      next.delete(id)
      return next
    })
  }

  const padFor = compact ? 28 : arrange === 'clusters' ? 84 : 56
  const fitIds = (ids: string[]) => {
    const wanted = new Set(ids)
    setView(
      fit(
        model.nodes.filter((node) => wanted.has(node.id)),
        size.width,
        size.height,
        padFor,
      ),
    )
  }

  const reveal = (id: string) => {
    const node = model.byId.get(id)
    if (!node) return
    setHidden((value) => {
      if (!value.has(node.category)) return value
      const next = new Set(value)
      next.delete(node.category)
      return next
    })
    select(id)
    setView((value) => {
      const k = Math.max(value.k, 0.9)
      return { k, x: size.width / 2 - node.x * k, y: size.height / 2 - node.y * k }
    })
  }

  // On a phone the chosen item's card covers the lower part of the drawing; if the item itself is
  // under it, the drawing slides up so the item stays in sight above the card.
  const sheet = React.useRef<HTMLDivElement>(null)
  React.useLayoutEffect(() => {
    if (!selectedId || !sheet.current || !frame.current) return
    // An item, or the middle of a line between two.
    const line = model.links.find((link) => link.relation?.id === selectedId)
    const node =
      model.byId.get(selectedId) ?? (line ? { y: (line.source.y + line.target.y) / 2 } : null)
    if (!node || !Number.isFinite(node.y)) return
    const box = frame.current.getBoundingClientRect()
    const cover = sheet.current.getBoundingClientRect().top
    const { x, y, k } = viewRef.current
    const top = Math.max(box.top, 0)
    const screenY = box.top + y + node.y * k
    if (screenY < cover - 32 && screenY > top + 16) return
    const target = (top + Math.min(cover, box.bottom)) / 2
    setView({ k, x, y: y + target - screenY })
  }, [selectedId, model])

  const connectionCount = model.relations.size + model.links.filter((link) => !link.relation).length
  const zoomBy = (factor: number) => zoomAt(size.width / 2, size.height / 2, factor)

  const selectedNode = selectedId ? model.byId.get(selectedId) : undefined
  const path = React.useMemo(
    () =>
      selectedNode && !selectedNode.hub && pathTo
        ? shortestPath(model, selectedNode.id, pathTo)
        : null,
    [model, selectedNode, pathTo],
  )
  const focus = React.useMemo(
    () =>
      hoverId
        ? focusOf(model, hoverId)
        : path
          ? focusOfPath(model, path)
          : focusOf(model, selectedId),
    [model, hoverId, path, selectedId],
  )
  const counts = new Map<Category, number>()
  for (const node of model.nodes) {
    if (!node.hub) counts.set(node.category, (counts.get(node.category) ?? 0) + 1)
  }

  return (
    <>
      {compact ? null : (
        <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          {leading}
          <FindBox
            model={model}
            onPick={reveal}
            placeholder="Find in this graph…"
            label="Find in this graph"
            className="w-full lg:hidden"
          />
          <div className="rail -mx-4 w-[calc(100%+2rem)] px-4 sm:mx-0 sm:contents sm:w-auto sm:px-0">
            {lead}
            <Segmented
              value={arrange}
              onChange={setArrange}
              options={[
                { value: 'network', label: 'Network' },
                { value: 'clusters', label: 'Groups' },
                { value: 'rings', label: 'Rings' },
              ]}
            />
            {model.you ? (
              <Button
                size="sm"
                aria-pressed={showYou}
                onClick={() => setShowYou((value) => !value)}
                className={`shrink-0 ${showYou ? 'border-accent text-accent' : ''}`}
              >
                Lines to you
              </Button>
            ) : null}
            {model.possible.length ? (
              <Button
                size="sm"
                aria-pressed={showPossible}
                onClick={() => {
                  setShowPossible((value) => !value)
                  if (model.possible.some((line) => line.id === selectedId)) select(null)
                }}
                className={`shrink-0 ${showPossible ? 'border-accent text-accent' : ''}`}
              >
                Possible connections · {model.possible.length}
              </Button>
            ) : null}
          </div>
        </div>
      )}
      <div className={compact ? '' : 'grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_280px]'}>
        <div
          ref={frame}
          className={`surface relative overflow-hidden ${compact ? 'h-[380px]' : 'h-[clamp(420px,66dvh,720px)] lg:h-[clamp(520px,calc(100dvh-11rem),900px)]'}`}
          style={{
            backgroundImage: 'radial-gradient(var(--line) 1px, transparent 1px)',
            backgroundSize: '22px 22px',
          }}
        >
          <div className="absolute right-3 top-3 z-10 flex flex-col gap-1">
            <Button size="icon" onClick={() => zoomBy(1.4)} aria-label="Zoom in">
              <Plus className="h-4 w-4" />
            </Button>
            <Button size="icon" onClick={() => zoomBy(1 / 1.4)} aria-label="Zoom out">
              <Minus className="h-4 w-4" />
            </Button>
            <Button
              size="icon"
              aria-label="Reset layout"
              onClick={() => setLayoutRun((value) => value + 1)}
            >
              <RotateCcw className="h-4 w-4" />
            </Button>
            <Button
              size="icon"
              aria-label="Fit to screen"
              onClick={() => fitIds(model.nodes.map((node) => node.id))}
            >
              <Maximize2 className="h-4 w-4" />
            </Button>
          </div>
          {compact || !hasSelection(model, selectedId) ? null : (
            // On a phone the side panel sits below the canvas, out of sight; what is chosen
            // opens just above the tab bar instead, and the drawing stays usable above it.
            <div
              ref={sheet}
              className="fixed inset-x-2 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-30 max-h-[45dvh] overflow-y-auto rounded-xl border border-line bg-panel p-4 pr-11 shadow-lg sm:bottom-4 lg:hidden"
            >
              <button
                type="button"
                onClick={() => select(null)}
                aria-label="Close"
                className="absolute right-1.5 top-1.5 flex h-10 w-10 items-center justify-center rounded-full text-muted hover:bg-panel-sunken hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
              <GraphSelection
                model={model}
                selectedId={selectedId}
                pinned={pinned}
                path={path}
                pathTo={pathTo}
                onSelect={reveal}
                onHover={setHoverId}
                onCenter={onFocus}
                onExpand={onExpand}
                onUnpin={unpin}
                onPathTo={setPathTo}
              />
            </div>
          )}
          {compact ? null : (
            <p className="pointer-events-none absolute bottom-3 left-4 right-16 z-10 truncate text-xs text-faint">
              {model.entityCount} {model.entityCount === 1 ? 'item' : 'items'} · {connectionCount}{' '}
              {connectionCount === 1 ? 'connection' : 'connections'}
              {partial ? (
                <span title={partial}>
                  {' '}
                  · part of the whole, ask for more steps or expand an item
                </span>
              ) : null}
              <span className="hidden sm:inline">
                {' '}
                · Drag to move · drag a dot to pin it · Shift-click two dots to trace a path
              </span>
            </p>
          )}
          <svg
            ref={svgRef}
            width={size.width}
            height={size.height}
            className={`block touch-none select-none outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${panning ? 'cursor-grabbing' : 'cursor-grab'}`}
            onPointerDown={onPointerDown}
            onPointerMove={(event) => {
              onPointerMove(event)
              if (event.pointerType !== 'mouse' || gesture.current) return
              setHoverId(
                (event.target as Element).closest('[data-node]')?.getAttribute('data-node') ?? null,
              )
            }}
            onPointerUp={endGesture}
            onPointerCancel={endGesture}
            onPointerLeave={() => setHoverId(null)}
            onKeyDown={(event) => {
              const id = (event.target as Element).closest('[data-node]')?.getAttribute('data-node')
              const arrows: Record<string, [number, number]> = {
                ArrowRight: [1, 0],
                ArrowLeft: [-1, 0],
                ArrowDown: [0, 1],
                ArrowUp: [0, -1],
              }
              const heading = arrows[event.key]
              if (heading) {
                event.preventDefault()
                const here = id ?? selectedId
                // With nothing chosen yet an arrow starts at the most connected item.
                const target = here
                  ? neighbourToward(model, here, heading[0], heading[1])
                  : (model.ranked[0]?.id ?? null)
                if (target) {
                  select(target)
                  svgRef.current?.querySelector<SVGElement>(`[data-node="${target}"]`)?.focus()
                }
              } else if (id && event.key === 'Enter' && event.shiftKey) {
                event.preventDefault()
                const from = selectedId ? model.byId.get(selectedId) : undefined
                const to = model.byId.get(id)
                if (from && to && !from.hub && !to.hub && from.id !== to.id) setPathTo(id)
              } else if (id && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault()
                select(id)
              } else if (id && event.key.toLowerCase() === 'o') {
                void navigate({
                  to: '.',
                  search: (previous: Record<string, unknown>) => ({ ...previous, o: id }),
                })
              } else if (event.key === 'Escape') select(null)
            }}
            role="application"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: role=application marks the keyboard-driven canvas
            tabIndex={0}
            aria-label="Graph of connections. The list view shows the same items."
            aria-description="Arrow keys move between connected items, Enter selects, Shift and Enter traces a connection to the selected item, O opens an item, Escape clears."
          >
            <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
              <Layer
                model={model}
                tick={tick}
                epoch={epoch}
                k={view.k}
                selectedId={selectedId}
                focus={focus}
                hidden={hidden}
                hiddenKinds={hiddenKinds}
                rings={arrange === 'rings' ? rings : []}
                groups={groups}
                showEgo={showYou}
                showPossible={showPossible}
              />
            </g>
          </svg>
        </div>

        {compact ? null : (
          <GraphPanel
            model={model}
            selectedId={selectedId}
            pinned={pinned}
            hidden={hidden}
            hiddenKinds={hiddenKinds}
            counts={counts}
            path={path}
            pathTo={pathTo}
            onSelect={reveal}
            onHover={setHoverId}
            onCenter={onFocus}
            onExpand={onExpand}
            onUnpin={unpin}
            onPathTo={setPathTo}
            onFitGroup={fitIds}
            onToggleCategory={(key) => setHidden((value) => addTo(value, key))}
            onToggleKind={(key) => setHiddenKinds((value) => addTo(value, key))}
            showPossible={showPossible}
          />
        )}
      </div>
    </>
  )
}
