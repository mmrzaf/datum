import type { GraphEdge, GraphNode } from '@datum/contracts'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force'
import { ArrowUpRight, GitBranch, Maximize2, Minus, Plus, Search } from 'lucide-react'
import * as React from 'react'
import { ObjectIcon, TypeBadge } from '../components/knowledge'
import {
  Badge,
  Button,
  EmptyState,
  Input,
  PageHeader,
  Segmented,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../components/ui'
import { api } from '../lib/api'
import { useGraphQuery, useSettings } from '../lib/hooks'
import { cn } from '../lib/utils'

interface SimNode extends GraphNode, SimulationNodeDatum {}
type SimLink = SimulationLinkDatum<SimNode> & GraphEdge

const WIDTH = 960
const HEIGHT = 600

function fitTransform(nodes: SimNode[]): { zoom: number; pan: { x: number; y: number } } {
  if (!nodes.length) return { zoom: 1, pan: { x: 0, y: 0 } }
  const xs = nodes.map((node) => node.x ?? WIDTH / 2)
  const ys = nodes.map((node) => node.y ?? HEIGHT / 2)
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  const spanX = Math.max(maxX - minX, 80)
  const spanY = Math.max(maxY - minY, 80)
  const zoom = Math.max(
    0.6,
    Math.min(1.55, Math.min((WIDTH - 180) / spanX, (HEIGHT - 160) / spanY)),
  )
  const centerX = (minX + maxX) / 2
  const centerY = (minY + maxY) / 2
  return {
    zoom,
    pan: { x: WIDTH / 2 - centerX * zoom, y: HEIGHT / 2 - centerY * zoom },
  }
}

function nodeColor(node: GraphNode): string {
  if (node.kind === 'relation') return 'var(--brass)'
  const key = node.typeKeys[0] ?? ''
  if (key.includes('person')) return 'var(--accent)'
  if (key.includes('organization')) return 'var(--info)'
  if (key.includes('project')) return 'var(--brass)'
  if (key.includes('idea')) return 'var(--warning)'
  if (key.includes('task') || key.includes('goal')) return 'var(--success)'
  if (key.includes('concept') || key.includes('skill')) return '#8b7bb8'
  return 'var(--muted)'
}

function FocusPicker(): React.ReactElement {
  const [query, setQuery] = React.useState('')
  const navigate = useNavigate()
  const settings = useSettings()
  const results = useQuery({
    queryKey: ['graph-focus-search', query],
    queryFn: () => api.search({ query, mode: 'hybrid', limit: 8 }),
    enabled: query.trim().length > 1,
  })
  return (
    <div className="surface mx-auto max-w-xl p-6">
      <div className="eyebrow">Graph</div>
      <h2 className="display mt-1 text-[24px] text-ink">Start from an object</h2>
      <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
        Datum shows focused, role-aware neighborhoods, not a global hairball. Start with a person,
        project, idea or any record.
      </p>
      <div className="relative mt-5">
        <Search className="absolute left-3 top-3 h-4 w-4 text-faint" />
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search for a starting object…"
          aria-label="Search for a graph focus"
          className="h-10 pl-9"
          autoFocus
        />
      </div>
      {results.data?.hits.length ? (
        <div className="mt-2 space-y-1">
          {results.data.hits.map((hit) => (
            <button
              key={hit.id}
              type="button"
              onClick={() => void navigate({ to: '/graph', search: { focus: hit.id } })}
              className="flex w-full items-center justify-between rounded-md border border-line px-3 py-2 text-left text-[12.5px] text-ink-soft hover:border-line-strong"
            >
              <span>{hit.label}</span>
              <span className="text-[10px] text-faint">{hit.typeKeys.join(', ') || hit.kind}</span>
            </button>
          ))}
        </div>
      ) : null}
      {results.isLoading ? (
        <p className="mt-3 text-[11.5px] text-faint">Searching…</p>
      ) : results.isError ? (
        <p className="mt-3 text-[11.5px] text-danger">Search failed: {results.error.message}</p>
      ) : query.trim().length > 1 && !results.data?.hits.length ? (
        <p className="mt-3 text-[11.5px] text-faint">No object matches that search.</p>
      ) : null}
      {settings.data?.ownerEntityId ? (
        <Button
          variant="secondary"
          className="mt-4"
          onClick={() =>
            void navigate({ to: '/graph', search: { focus: settings.data?.ownerEntityId } })
          }
        >
          Center on me
        </Button>
      ) : null}
    </div>
  )
}

export function GraphPage(): React.ReactElement {
  const search = useSearch({ from: '/graph' })
  const navigate = useNavigate()
  const [focus, setFocus] = React.useState<string | null>(search.focus ?? null)
  const [depth, setDepth] = React.useState(1)
  const [relationType, setRelationType] = React.useState<string>('all')
  const [selected, setSelected] = React.useState<GraphNode | null>(null)
  const [view, setView] = React.useState<'graph' | 'table'>('graph')
  const [zoom, setZoom] = React.useState(1)
  const [pan, setPan] = React.useState({ x: 0, y: 0 })
  const [dragging, setDragging] = React.useState<{ x: number; y: number } | null>(null)
  const [simNodes, setSimNodes] = React.useState<SimNode[]>([])
  const [simLinks, setSimLinks] = React.useState<SimLink[]>([])
  const [hover, setHover] = React.useState<string | null>(null)
  const svgRef = React.useRef<SVGSVGElement>(null)
  const definitions = useQuery({ queryKey: ['definitions'], queryFn: () => api.definitions() })
  const relationTypes = (definitions.data ?? []).filter(
    (definition) => definition.kind === 'relation_type' && definition.status !== 'retired',
  )

  React.useEffect(() => {
    setFocus(search.focus ?? null)
  }, [search.focus])

  const graph = useGraphQuery(
    focus
      ? {
          from: [focus],
          depth,
          ...(relationType !== 'all' ? { relationTypes: [relationType] } : {}),
          limits: { nodes: 120, relations: 240 },
        }
      : null,
  )

  React.useEffect(() => {
    if (!graph.data) {
      setSimNodes([])
      setSimLinks([])
      return
    }
    const nodes: SimNode[] = graph.data.nodes.map((node) => ({
      ...node,
      x: WIDTH / 2 + (Math.random() - 0.5) * 200,
      y: HEIGHT / 2 + (Math.random() - 0.5) * 200,
    }))
    const nodeIds = new Set(nodes.map((node) => node.id))
    const links: SimLink[] = graph.data.edges
      .filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to))
      .map((edge) => ({ ...edge, source: edge.from, target: edge.to }))
    setSimNodes(nodes)
    setSimLinks(links)
    const simulation = forceSimulation(nodes)
      .force(
        'link',
        forceLink<SimNode, SimLink>(links)
          .id((node) => node.id)
          .distance((link) => (link.roleKey ? 62 : 90))
          .strength(0.55),
      )
      .force('charge', forceManyBody().strength(-190))
      .force('center', forceCenter(WIDTH / 2, HEIGHT / 2))
      .force(
        'collide',
        forceCollide<SimNode>().radius((node) => (node.kind === 'relation' ? 14 : 24)),
      )
      .stop()
    for (let i = 0; i < 260; i += 1) simulation.tick()
    for (const node of nodes) {
      node.x = Math.max(30, Math.min(WIDTH - 30, node.x ?? WIDTH / 2))
      node.y = Math.max(30, Math.min(HEIGHT - 30, node.y ?? HEIGHT / 2))
    }
    setSimNodes([...nodes])
    setSimLinks([...links])
    const fitted = fitTransform(nodes)
    setZoom(fitted.zoom)
    setPan(fitted.pan)
    return () => {
      simulation.stop()
    }
  }, [graph.data])

  const nodeMap = React.useMemo(() => new Map(simNodes.map((node) => [node.id, node])), [simNodes])

  const zoomBy = (delta: number) => setZoom((value) => Math.max(0.5, Math.min(2.5, value + delta)))

  React.useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      setZoom((value) => Math.max(0.5, Math.min(2.5, value + (event.deltaY > 0 ? -0.08 : 0.08))))
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
  }, [])

  const onPointerDown = (event: React.PointerEvent) => {
    if ((event.target as Element).closest('[data-node]')) return
    setDragging({ x: event.clientX, y: event.clientY })
  }
  const onPointerMove = (event: React.PointerEvent) => {
    if (!dragging) return
    setPan((current) => ({
      x: current.x + (event.clientX - dragging.x),
      y: current.y + (event.clientY - dragging.y),
    }))
    setDragging({ x: event.clientX, y: event.clientY })
  }
  const endDrag = () => setDragging(null)

  if (!focus) {
    return (
      <div>
        <PageHeader
          eyebrow="Connections"
          title="Follow meaning, not proximity"
          description="A focused, role-aware neighborhood of accepted records. Relation hubs preserve n-ary semantics and evidence."
          back={
            <Link to="/explore" className="text-[11.5px] text-muted hover:text-ink">
              ← Explore
            </Link>
          }
        />
        <FocusPicker />
      </div>
    )
  }

  return (
    <div>
      <PageHeader
        eyebrow="Connections"
        title="A focused neighborhood"
        description="Relation hubs are real relation instances, not invented pairwise edges. Adjacency is not causality or friendship."
        back={
          <Link to="/explore" className="text-[11.5px] text-muted hover:text-ink">
            ← Explore
          </Link>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void navigate({ to: '/graph', search: {} })}
            >
              Change focus
            </Button>
            <Segmented
              value={view}
              onChange={setView}
              options={[
                { value: 'graph', label: 'Graph' },
                { value: 'table', label: 'Table' },
              ]}
            />
          </div>
        }
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented
          value={String(depth) as '1' | '2' | '3'}
          onChange={(value) => setDepth(Number(value))}
          options={[
            { value: '1', label: '1 hop' },
            { value: '2', label: '2 hops' },
            { value: '3', label: '3 hops' },
          ]}
        />
        <div className="w-52">
          <Select value={relationType} onValueChange={setRelationType}>
            <SelectTrigger ariaLabel="Relation type filter" className="h-8 text-[12px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All relation types</SelectItem>
              {relationTypes.map((type) => (
                <SelectItem key={type.key} value={type.key}>
                  {type.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {graph.data ? (
          <span className="text-[11px] text-faint">
            {graph.data.nodes.length} nodes · {graph.data.edges.length} edges · depth{' '}
            {graph.data.depth}
          </span>
        ) : null}
      </div>
      {graph.data?.truncated ? (
        <div className="mb-3 rounded-md border border-warning/25 bg-warning-soft px-3 py-2 text-[11.5px] text-warning">
          {graph.data.truncationReason ?? 'The graph was truncated'} and is not the whole connected
          component. Narrow the relation filter or depth.
        </div>
      ) : null}
      {graph.data?.incompleteRelations.length ? (
        <div className="mb-3 rounded-md border border-line bg-panel-sunken px-3 py-2 text-[11.5px] text-muted">
          {graph.data.incompleteRelations.length} relation
          {graph.data.incompleteRelations.length === 1 ? '' : 's'} in this view are missing a
          required role. An incomplete relation is shown as recorded, not as a complete fact.
        </div>
      ) : null}
      {graph.isLoading ? (
        <div className="flex h-64 items-center justify-center">
          <Spinner />
        </div>
      ) : graph.isError ? (
        <div className="surface p-5">
          <div className="eyebrow">Graph</div>
          <h2 className="display mt-1 text-[19px] text-ink">The graph could not be loaded</h2>
          <p className="mt-2 text-[12.5px] text-muted">{graph.error.message}</p>
          <Button className="mt-4" onClick={() => void graph.refetch()}>
            Retry
          </Button>
        </div>
      ) : !graph.data || graph.data.nodes.length === 0 ? (
        <div className="surface">
          <EmptyState
            icon={<GitBranch className="h-6 w-6" />}
            title="Nothing connected yet"
            description="The focus object has no accepted relations in this scope. Record one from the object page."
          />
        </div>
      ) : view === 'table' ? (
        <Tabs defaultValue="nodes">
          <TabsList>
            <TabsTrigger value="nodes">Nodes</TabsTrigger>
            <TabsTrigger value="edges">Edges</TabsTrigger>
          </TabsList>
          <TabsContent value="nodes">
            <div className="surface divide-y divide-line overflow-hidden">
              {graph.data.nodes.map((node) => (
                <Link
                  key={node.id}
                  to="/objects/$id"
                  params={{ id: node.id }}
                  className="flex items-center gap-3 px-4 py-2.5 hover:bg-panel-sunken/50"
                >
                  <ObjectIcon
                    typeKeys={node.typeKeys}
                    kind={node.kind}
                    className="h-4 w-4 text-faint"
                  />
                  <span className="text-[13px] text-ink-soft">{node.label}</span>
                  <span className="ml-auto flex gap-1">
                    {node.typeLabels.slice(0, 2).map((label) => (
                      <Badge key={label} tone="outline">
                        {label}
                      </Badge>
                    ))}
                  </span>
                </Link>
              ))}
            </div>
          </TabsContent>
          <TabsContent value="edges">
            <div className="surface divide-y divide-line overflow-hidden">
              {graph.data.edges.map((edge) => {
                const relation = nodeMap.get(edge.relationId)
                const from = nodeMap.get(edge.from)
                const to = nodeMap.get(edge.to)
                return (
                  <div
                    key={edge.id}
                    className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-[12px]"
                  >
                    <span className="text-ink-soft">{from?.label ?? edge.from.slice(0, 8)}</span>
                    <Badge tone="brass">{edge.roleLabel}</Badge>
                    <span className="text-ink-soft">{to?.label ?? edge.to.slice(0, 8)}</span>
                    {relation ? (
                      <span className="text-[10.5px] text-faint">via {relation.label}</span>
                    ) : null}
                  </div>
                )
              })}
            </div>
          </TabsContent>
        </Tabs>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
          <div className="surface relative overflow-hidden">
            <div className="absolute right-3 top-3 z-10 flex flex-col gap-1">
              <Button
                variant="secondary"
                size="icon"
                onClick={() => zoomBy(0.15)}
                aria-label="Zoom in"
              >
                <Plus className="h-3.5 w-3.5" />
              </Button>
              <Button
                variant="secondary"
                size="icon"
                onClick={() => zoomBy(-0.15)}
                aria-label="Zoom out"
              >
                <Minus className="h-3.5 w-3.5" />
              </Button>
              <Button
                variant="secondary"
                size="icon"
                onClick={() => {
                  const fitted = fitTransform(simNodes)
                  setZoom(fitted.zoom)
                  setPan(fitted.pan)
                }}
                aria-label="Reset view"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </Button>
            </div>
            <svg
              ref={svgRef}
              viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
              className={cn(
                'h-[min(68vh,620px)] w-full touch-none select-none',
                dragging ? 'cursor-grabbing' : 'cursor-grab',
              )}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerLeave={endDrag}
              role="img"
              aria-label="Knowledge graph. Use the table view for an accessible list."
            >
              <g transform={`translate(${pan.x} ${pan.y}) scale(${zoom})`}>
                {simLinks.map((link) => {
                  const from =
                    typeof link.source === 'object' ? link.source : nodeMap.get(link.from)
                  const to = typeof link.target === 'object' ? link.target : nodeMap.get(link.to)
                  if (!from || !to) return null
                  return (
                    <line
                      key={link.id}
                      x1={from.x}
                      y1={from.y}
                      x2={to.x}
                      y2={to.y}
                      stroke="var(--line-strong)"
                      strokeWidth={0.8}
                      opacity={hover && hover !== link.from && hover !== link.to ? 0.25 : 0.6}
                    />
                  )
                })}
                {simNodes.map((node) => {
                  const isRelation = node.kind === 'relation'
                  const isFocus = node.isFocus
                  const isSelected = selected?.id === node.id
                  const radius = isRelation ? 6 : 7 + Math.min(node.degree, 8) * 0.8
                  return (
                    // biome-ignore lint/a11y/useSemanticElements: SVG graph nodes cannot be HTML buttons
                    <g
                      key={node.id}
                      data-node
                      transform={`translate(${node.x ?? 0} ${node.y ?? 0})`}
                      onClick={() => setSelected(node)}
                      onPointerEnter={() => setHover(node.id)}
                      onPointerLeave={() => setHover(null)}
                      className="cursor-pointer"
                      role="button"
                      tabIndex={0}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') setSelected(node)
                      }}
                    >
                      <title>{`${node.label}${node.typeLabels.length ? ` · ${node.typeLabels.join(', ')}` : ''}`}</title>
                      {isRelation ? (
                        <rect
                          x={-radius}
                          y={-radius}
                          width={radius * 2}
                          height={radius * 2}
                          transform="rotate(45)"
                          rx={1.5}
                          fill={nodeColor(node)}
                          opacity={isSelected ? 1 : 0.85}
                          stroke={isSelected ? 'var(--ink)' : 'var(--panel)'}
                          strokeWidth={1.2}
                        />
                      ) : (
                        <circle
                          r={radius}
                          fill={nodeColor(node)}
                          opacity={isSelected || isFocus ? 1 : 0.82}
                          stroke={isFocus ? 'var(--brass)' : 'var(--panel)'}
                          strokeWidth={isFocus ? 2.4 : 1.4}
                        />
                      )}
                      {isFocus ? (
                        <circle
                          r={radius + 5}
                          fill="none"
                          stroke="var(--brass)"
                          strokeWidth={0.8}
                          opacity={0.55}
                        />
                      ) : null}
                      {simNodes.length <= 60 ? (
                        <text
                          y={radius + 11}
                          textAnchor="middle"
                          fontSize={9.5}
                          fill="var(--ink-soft)"
                          stroke="var(--panel)"
                          strokeWidth={2.5}
                          paintOrder="stroke"
                          style={{ pointerEvents: 'none' }}
                        >
                          {node.label.length > 26 ? `${node.label.slice(0, 25)}…` : node.label}
                        </text>
                      ) : null}
                    </g>
                  )
                })}
              </g>
            </svg>
            <div className="absolute bottom-3 left-3 flex flex-wrap gap-3 rounded-md border border-line bg-panel/90 px-2.5 py-1.5 text-[9.5px] text-muted backdrop-blur">
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-accent" /> Person
              </span>
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-info" /> Organization
              </span>
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rotate-45 bg-brass" /> Relation
              </span>
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full border border-brass" /> Focus
              </span>
            </div>
          </div>
          <aside className="space-y-3">
            {selected ? (
              <div className="surface p-4">
                <div className="eyebrow">
                  {selected.kind === 'relation' ? 'Relation' : 'Object'}
                </div>
                <h3 className="display mt-1 text-[19px] leading-tight text-ink">
                  {selected.label}
                </h3>
                <div className="mt-2 flex flex-wrap gap-1">
                  {selected.typeKeys.map((key) => (
                    <TypeBadge key={key} typeKey={key} />
                  ))}
                </div>
                <div className="mt-3 flex flex-col gap-2">
                  <Link
                    to="/objects/$id"
                    params={{ id: selected.id }}
                    className="inline-flex items-center gap-1 text-[12px] text-brass hover:underline"
                  >
                    Open object <ArrowUpRight className="h-3 w-3" />
                  </Link>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setFocus(selected.id)
                      void navigate({ to: '/graph', search: { focus: selected.id } })
                    }}
                  >
                    Make this the focus
                  </Button>
                </div>
              </div>
            ) : (
              <div className="surface p-4">
                <div className="eyebrow">Inspect</div>
                <p className="mt-2 text-[12px] leading-relaxed text-muted">
                  Select a node to inspect it. Relation hubs reveal role-aware semantics; entity
                  nodes are independently referable objects.
                </p>
              </div>
            )}
            <div className="surface p-4">
              <div className="eyebrow">Scope</div>
              <div className="mt-2 space-y-1 text-[11.5px] text-muted">
                <div className="flex justify-between">
                  <span>Valid</span>
                  <span className="font-mono text-ink-soft">
                    {graph.data?.scope.validFrom}
                    {graph.data?.scope.validTo !== graph.data?.scope.validFrom
                      ? ` → ${graph.data?.scope.validTo}`
                      : ''}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Snapshot</span>
                  <span className="font-mono text-ink-soft">
                    {graph.data?.scope.current ? 'current' : `#${graph.data?.scope.knownAtSeq}`}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Claims</span>
                  <span className="text-ink-soft">{graph.data?.scope.assertions}</span>
                </div>
                <div className="flex justify-between">
                  <span>Modality</span>
                  <span className="text-ink-soft">
                    {Array.isArray(graph.data?.scope.modality)
                      ? graph.data?.scope.modality.join(', ')
                      : graph.data?.scope.modality}
                  </span>
                </div>
              </div>
            </div>
          </aside>
        </div>
      )}
    </div>
  )
}
