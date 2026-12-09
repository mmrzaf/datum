import type { ConnectionHolding } from '@datum/contracts'
import { Link } from '@tanstack/react-router'
import { Search, X } from 'lucide-react'
import * as React from 'react'
import { useObject } from '../../lib/hooks'
import { ObjectLink } from '../../lib/shell'
import { ProvenanceDialog } from '../ProvenanceDialog'
import { Button } from '../ui'
import { PossibleConnectionCard } from '../understanding/PossibleConnectionCard'
import {
  CATEGORIES,
  type Category,
  type Model,
  type Path,
  type SimNode,
  shownName,
} from './graph-model'
import { Shape } from './graph-shape'

/** A search box over the things in the picture. Picking one calls `onPick`. */
export function FindBox({
  model,
  onPick,
  placeholder,
  label,
  exclude,
  className,
}: {
  model: Model
  onPick: (id: string) => void
  placeholder: string
  label: string
  exclude?: string | null
  className?: string
}): React.ReactElement {
  const [text, setText] = React.useState('')
  const query = text.trim().toLowerCase()
  const matches = query
    ? model.ranked
        .filter((node) => node.id !== exclude && node.node.label.toLowerCase().includes(query))
        .slice(0, 6)
    : []
  const pick = (id: string) => {
    onPick(id)
    setText('')
  }
  return (
    <div className={`relative ${className ?? ''}`}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
      <input
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          const first = matches[0]
          if (event.key === 'Enter' && first) pick(first.id)
          else if (event.key === 'Escape') setText('')
        }}
        placeholder={placeholder}
        aria-label={label}
        className="h-9 w-full rounded-lg border border-line bg-panel pl-9 pr-3 text-sm text-ink outline-none placeholder:text-faint focus:border-accent"
      />
      {matches.length ? (
        <ul className="absolute z-20 mt-1 w-full overflow-hidden rounded-lg border border-line bg-panel py-1 shadow-lg">
          {matches.map((match) => (
            <li key={match.id}>
              <button
                type="button"
                onClick={() => pick(match.id)}
                className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm text-ink hover:bg-panel-sunken"
              >
                <span className="truncate">{match.node.label}</span>
                <span className="shrink-0 text-xs text-faint">{match.node.typeLabels[0]}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function Heading({ children }: { children: React.ReactNode }): React.ReactElement {
  return <div className="text-xs font-medium uppercase tracking-wide text-faint">{children}</div>
}

function Pick({
  node,
  onSelect,
  hover,
  note,
}: {
  node: SimNode
  onSelect: (id: string) => void
  hover: (id: string | null) => void
  note?: string | undefined
}): React.ReactElement {
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(node.id)}
        onPointerEnter={() => hover(node.id)}
        onPointerLeave={() => hover(null)}
        className="flex w-full items-baseline justify-between gap-2 rounded px-1 py-0.5 text-left text-sm text-ink-soft hover:bg-panel-sunken hover:text-ink"
      >
        <span className="truncate">{node.node.label}</span>
        {note ? <span className="shrink-0 text-xs text-faint">{note}</span> : null}
      </button>
    </li>
  )
}

/** An item's name in the panel; the owner is "You" here as on the canvas. */
function nameOf(model: Model, id: string): string {
  const node = model.byId.get(id)
  return node ? shownName(node) : ''
}

const notes = (count: number) => (count === 1 ? 'in 1 note' : `in ${count} notes`)

function Overview({
  model,
  onSelect,
  onFitGroup,
  hover,
}: {
  model: Model
  onSelect: (id: string) => void
  onFitGroup: (ids: string[]) => void
  hover: (id: string | null) => void
}): React.ReactElement {
  const people = model.people.slice(0, 8)
  // With people in the picture, what matters about things is which of them people share.
  const shared = model.analysis.social.shared.flatMap(({ id, people: who }) => {
    const node = model.byId.get(id)
    return node ? [{ node, note: `${who.length} people` }] : []
  })
  const things = people.length
    ? shared.slice(0, 4)
    : model.ranked.slice(0, 5).map((node) => ({ node, note: node.node.typeLabels[0] }))
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        People are the round discs, sized by how often you write about them. Select anything to see
        how it connects.
      </p>
      {model.islands > 1 ? (
        <p className="text-sm text-muted">
          This picture holds {model.islands} separate pieces that are not connected to each other.
        </p>
      ) : null}
      {people.length ? (
        <div>
          <Heading>People</Heading>
          <ul className="mt-1 space-y-0.5">
            {people.map((node) => (
              <Pick
                key={node.id}
                node={node}
                onSelect={onSelect}
                hover={hover}
                note={node.caption ?? notes(node.mentions)}
              />
            ))}
          </ul>
        </div>
      ) : null}
      {things.length ? (
        <div>
          <Heading>{people.length ? 'What they share' : 'Most connected'}</Heading>
          <ul className="mt-1 space-y-0.5">
            {things.map(({ node, note }) => (
              <Pick key={node.id} node={node} onSelect={onSelect} hover={hover} note={note} />
            ))}
          </ul>
        </div>
      ) : null}
      {model.connectors.length ? (
        <div>
          <Heading>Holding groups together</Heading>
          <ul className="mt-1 space-y-0.5">
            {model.connectors.map((node) => (
              <Pick key={node.id} node={node} onSelect={onSelect} hover={hover} />
            ))}
          </ul>
        </div>
      ) : null}
      {model.clusters.length > 1 ? (
        <div>
          <Heading>Groups</Heading>
          <ul className="mt-1 space-y-0.5">
            {model.clusters.map((group) => (
              <li key={group.key}>
                <button
                  type="button"
                  onClick={() => onFitGroup(group.ids)}
                  className="flex w-full items-baseline justify-between gap-2 rounded px-1 py-0.5 text-left text-sm text-ink-soft hover:bg-panel-sunken hover:text-ink"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ background: group.color }}
                    />
                    <span className="truncate">{group.label}</span>
                  </span>
                  <span className="shrink-0 text-xs text-faint">{group.ids.length}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

function PathPanel({
  model,
  from,
  to,
  path,
  onPick,
}: {
  model: Model
  from: SimNode
  to: string | null
  path: Path | null
  onPick: (id: string | null) => void
}): React.ReactElement {
  const name = (id: string) => nameOf(model, id)
  return (
    <div className="mt-4 border-t border-line pt-4">
      <Heading>How is it connected to…</Heading>
      <FindBox
        model={model}
        onPick={onPick}
        placeholder="Another item"
        label="Find a path to"
        exclude={from.id}
        className="mt-2"
      />
      {to ? (
        <div className="mt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-sm font-medium text-ink">
              {from.node.label} to {name(to)}
            </span>
            <button
              type="button"
              onClick={() => onPick(null)}
              className="shrink-0 rounded p-1 text-faint hover:bg-panel-sunken hover:text-ink"
              aria-label="Clear path"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {path ? (
            <Link
              to="/"
              search={{
                ask: `How is ${from.node.label} connected to ${name(to)}? In the graph the route goes: ${path.steps
                  .map((step) => `${name(step.from)} (${step.via}) ${name(step.to)}`)
                  .join('; ')}. Explain what actually links them.`,
              }}
              className="mt-2 inline-block text-sm font-medium text-accent hover:underline"
            >
              Ask how they connect
            </Link>
          ) : null}
          {path?.throughYou ? (
            <p className="mt-2 text-xs text-faint">
              Nothing connects them except you, so the route goes through you.
            </p>
          ) : null}
          {path ? (
            <ol className="mt-2 space-y-1.5 text-sm">
              {path.steps.map((step) => (
                <li key={`${step.from}:${step.to}`} className="leading-snug">
                  <span className="text-ink">{name(step.from)}</span>
                  <span className="text-accent"> · {step.via} · </span>
                  <span className="text-ink">{name(step.to)}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="mt-2 text-sm text-muted">
              Nothing in this picture connects them. Try more steps, or expand one of them.
            </p>
          )}
        </div>
      ) : (
        <p className="mt-2 text-xs text-faint">Or hold Shift and click another dot.</p>
      )}
    </div>
  )
}

/** Who a person is grouped with, by name: says more than the group's own name. */
function groupFact(model: Model, node: SimNode, ids: string[]): string {
  if (!node.person) return ''
  const others = model.people.filter((other) => other.id !== node.id && ids.includes(other.id))
  if (!others.length) return ''
  const names = others.slice(0, 3).map((other) => other.node.label)
  const rest = others.length - names.length
  const listed =
    rest > 0
      ? `${names.join(', ')} and ${rest} more`
      : names.length > 1
        ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
        : (names[0] as string)
  return `Grouped with ${listed}`
}

function Role({ model, node }: { model: Model; node: SimNode }): React.ReactElement | null {
  if (node.you) {
    return (
      <p className="mt-3 text-sm text-muted">
        This is you. Everything is connected to you, so lines to you stay out of the layout; use
        “Lines to you” to see them.
      </p>
    )
  }
  const rank = model.ranked.findIndex((entry) => entry.id === node.id) + 1
  const group = model.clusters.find((entry) => entry.ids.includes(node.id))
  const reached = new Set<number>()
  for (const link of model.links) {
    const other =
      link.source.id === node.id ? link.target : link.target.id === node.id ? link.source : null
    if (other && other.cluster !== node.cluster) reached.add(other.cluster)
  }
  const hangsFrom = node.satelliteOf ? model.byId.get(node.satelliteOf) : undefined
  const last = node.node.lastMentioned
    ? new Date(node.node.lastMentioned).toLocaleDateString(undefined, {
        month: 'long',
        year: 'numeric',
      })
    : null
  const facts = [
    node.caption ? `To you: ${node.caption}` : '',
    node.mentions
      ? `${notes(node.mentions).replace(/^in/, 'In')}${last ? `, last in ${last}` : ''}`
      : '',
    !node.person && rank && model.ranked.length > 2
      ? `Number ${rank} of ${model.ranked.length} by connections`
      : '',
    hangsFrom ? `Hangs from ${hangsFrom.node.label} in this picture` : '',
    group && group.key !== 'cluster:loose'
      ? groupFact(model, node, group.ids) || `In the group ${group.label}`
      : '',
    reached.size ? `Reaches ${reached.size} other ${reached.size === 1 ? 'group' : 'groups'}` : '',
  ].filter(Boolean)
  if (!facts.length) return null
  return (
    <ul className="mt-3 space-y-0.5 text-sm text-muted">
      {facts.map((fact) => (
        <li key={fact}>{fact}</li>
      ))}
    </ul>
  )
}

function Neighbours({
  model,
  selectedId,
  onSelect,
  hover,
}: {
  model: Model
  selectedId: string
  onSelect: (id: string) => void
  hover: (id: string | null) => void
}): React.ReactElement | null {
  const direct = model.relations.get(selectedId)
  const groups: Array<{ key: string; label: string; items: Array<{ id: string; text: string }> }> =
    []
  if (direct) {
    groups.push({
      key: selectedId,
      label: 'Involves',
      items: direct.parts.map((part) => ({
        id: part.id,
        text: `${nameOf(model, part.id)} · ${part.role}`,
      })),
    })
  } else {
    for (const relationId of model.memberOf.get(selectedId) ?? []) {
      const relation = model.relations.get(relationId)
      if (!relation) continue
      const role = relation.parts.find((part) => part.id === selectedId)?.role
      groups.push({
        key: relationId,
        label: role ? `${relation.node.label} · as ${role}` : relation.node.label,
        items: relation.parts
          .filter((part) => part.id !== selectedId)
          .map((part) => ({
            id: part.id,
            text: `${nameOf(model, part.id)} · ${part.role}`,
          })),
      })
    }
    const linked: Array<{ id: string; text: string }> = []
    for (const link of model.links) {
      if (link.relation) continue
      const other =
        link.source.id === selectedId
          ? link.target
          : link.target.id === selectedId
            ? link.source
            : null
      if (other) linked.push({ id: other.id, text: shownName(other) })
    }
    if (linked.length) groups.push({ key: 'direct', label: 'Linked', items: linked })
  }
  if (!groups.length) return null
  return (
    <div className="mt-4 max-h-72 space-y-3 overflow-y-auto border-t border-line pt-4">
      {groups.map((group) => (
        <div key={group.key}>
          <Heading>{group.label}</Heading>
          <ul className="mt-1 space-y-0.5">
            {group.items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => onSelect(item.id)}
                  onPointerEnter={() => hover(item.id)}
                  onPointerLeave={() => hover(null)}
                  className="w-full truncate rounded px-1 py-0.5 text-left text-sm text-ink-soft hover:bg-panel-sunken hover:text-ink"
                >
                  {item.text}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}

export interface SelectionProps {
  model: Model
  selectedId: string | null
  pinned: Set<string>
  path: Path | null
  pathTo: string | null
  onSelect: (id: string) => void
  onHover: (id: string | null) => void
  onCenter: (id: string) => void
  onExpand: (id: string) => void
  onUnpin: (id: string) => void
  onPathTo: (id: string | null) => void
}

export function hasSelection(model: Model, selectedId: string | null): boolean {
  return (
    !!selectedId &&
    (model.byId.has(selectedId) ||
      model.relations.has(selectedId) ||
      model.possible.some((line) => line.id === selectedId))
  )
}

/** What is chosen in the graph: an item, a connection, or a possible connection. */
export function GraphSelection({
  model,
  selectedId,
  pinned,
  path,
  pathTo,
  onSelect,
  onHover,
  onCenter,
  onExpand,
  onUnpin,
  onPathTo,
}: SelectionProps): React.ReactElement | null {
  const selectedNode = selectedId ? model.byId.get(selectedId) : undefined
  const selectedRelation = selectedId ? model.relations.get(selectedId) : undefined
  const selectedPossible = model.possible.find((line) => line.id === selectedId)
  if (selectedPossible) {
    return <PossibleConnectionCard connection={selectedPossible.connection} framed={false} />
  }
  if (!selectedNode && !selectedRelation) return null
  return (
    <>
      <h3 className="text-lg font-semibold leading-tight text-ink">
        {(selectedNode ?? selectedRelation)?.node.label}
      </h3>
      <p className="mt-1 text-sm text-muted">
        {selectedRelation
          ? HELD[selectedRelation.node.held ?? 'own']
          : selectedNode?.node.typeLabels.slice(0, 2).join(', ')}
      </p>
      {selectedNode && !selectedNode.hub ? <Role model={model} node={selectedNode} /> : null}
      <div className="mt-4 flex flex-col items-start gap-2">
        {selectedNode && !selectedNode.hub ? (
          <ObjectLink
            id={selectedNode.id}
            className="text-sm font-medium text-accent hover:underline"
          >
            Open details
          </ObjectLink>
        ) : selectedRelation ? (
          <WhyConnected relationId={selectedRelation.node.id} />
        ) : null}
        {selectedNode && !selectedNode.hub ? (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => onExpand(selectedNode.id)}>
              Show more around it
            </Button>
            <Button size="sm" onClick={() => onCenter(selectedNode.id)}>
              Center graph here
            </Button>
          </div>
        ) : null}
        {selectedNode && !selectedNode.hub ? (
          <Link
            to="/"
            search={{ ask: `Tell me about ${selectedNode.node.label}.` }}
            className="text-sm font-medium text-accent hover:underline"
          >
            Ask about it
          </Link>
        ) : null}
        {selectedNode && pinned.has(selectedNode.id) ? (
          <button
            type="button"
            onClick={() => onUnpin(selectedNode.id)}
            className="text-sm text-muted hover:text-ink"
          >
            Pinned in place · release
          </button>
        ) : null}
      </div>
      {selectedNode && !selectedNode.hub ? (
        <PathPanel model={model} from={selectedNode} to={pathTo} path={path} onPick={onPathTo} />
      ) : null}
      <Neighbours
        model={model}
        selectedId={selectedId as string}
        onSelect={onSelect}
        hover={onHover}
      />
    </>
  )
}

/** A connection's evidence opens over the graph, so reading why keeps your place in it. */
function WhyConnected({ relationId }: { relationId: string }): React.ReactElement {
  const detail = useObject(relationId)
  const [open, setOpen] = React.useState<string | null>(null)
  const existence = detail.data?.relation?.existence?.id
  return (
    <>
      {existence ? (
        <button
          type="button"
          onClick={() => setOpen(existence)}
          className="text-sm font-medium text-accent hover:underline"
        >
          Why we know this
        </button>
      ) : null}
      <ObjectLink id={relationId} className="text-sm text-muted hover:text-ink hover:underline">
        Open the connection
      </ObjectLink>
      <ProvenanceDialog assertionId={open} onClose={() => setOpen(null)} />
    </>
  )
}

export function GraphPanel({
  model,
  selectedId,
  pinned,
  hidden,
  hiddenKinds,
  counts,
  path,
  pathTo,
  onSelect,
  onHover,
  onCenter,
  onExpand,
  onUnpin,
  onPathTo,
  onFitGroup,
  onToggleCategory,
  onToggleKind,
  showPossible,
}: {
  model: Model
  selectedId: string | null
  pinned: Set<string>
  hidden: Set<Category>
  hiddenKinds: Set<string>
  counts: Map<Category, number>
  path: Path | null
  pathTo: string | null
  onSelect: (id: string) => void
  onHover: (id: string | null) => void
  onCenter: (id: string) => void
  onExpand: (id: string) => void
  onUnpin: (id: string) => void
  onPathTo: (id: string | null) => void
  onFitGroup: (ids: string[]) => void
  onToggleCategory: (key: Category) => void
  onToggleKind: (key: string) => void
  showPossible: boolean
}): React.ReactElement {
  const selection = {
    model,
    selectedId,
    pinned,
    path,
    pathTo,
    onSelect,
    onHover,
    onCenter,
    onExpand,
    onUnpin,
    onPathTo,
  }
  const selected = hasSelection(model, selectedId)
  const present = CATEGORIES.filter((entry) => counts.has(entry.key))
  return (
    <aside className="surface p-4 lg:h-0 lg:min-h-full lg:overflow-y-auto">
      <FindBox
        model={model}
        onPick={onSelect}
        placeholder="Find in this graph…"
        label="Find in this graph"
        className="mb-4 hidden lg:block"
      />
      {selected ? (
        <div className="hidden lg:block">
          <GraphSelection {...selection} />
        </div>
      ) : null}
      <div className={selected ? 'lg:hidden' : undefined}>
        <Overview model={model} onSelect={onSelect} onFitGroup={onFitGroup} hover={onHover} />
      </div>
      <div className="mt-5 border-t border-line pt-4">
        <ul className="space-y-0.5 text-sm">
          {present.map((entry) => {
            const off = hidden.has(entry.key)
            return (
              <li key={entry.key}>
                <button
                  type="button"
                  aria-pressed={!off}
                  onClick={() => onToggleCategory(entry.key)}
                  className="flex w-full items-center gap-2 rounded px-1 py-1 text-left hover:bg-panel-sunken"
                >
                  <svg viewBox="-8 -8 16 16" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
                    <Shape
                      category={entry.key}
                      r={6}
                      fill={off ? 'transparent' : entry.color}
                      stroke={entry.color}
                      strokeWidth={off ? 1.5 : 0}
                    />
                  </svg>
                  <span className={off ? 'text-faint line-through' : 'text-muted'}>
                    {entry.label}
                  </span>
                  <span className="ml-auto text-xs text-faint">{counts.get(entry.key)}</span>
                </button>
              </li>
            )
          })}
        </ul>
        {model.kinds.length > 1 ? (
          <>
            <div className="mt-4">
              <Heading>Kinds of connection</Heading>
            </div>
            <ul className="mt-1 space-y-0.5 text-sm">
              {model.kinds.map((kind) => {
                const off = hiddenKinds.has(kind.key)
                return (
                  <li key={kind.key}>
                    <button
                      type="button"
                      aria-pressed={!off}
                      onClick={() => onToggleKind(kind.key)}
                      className="flex w-full items-center gap-2 rounded px-1 py-1 text-left hover:bg-panel-sunken"
                    >
                      <span className={off ? 'text-faint line-through' : 'text-muted'}>
                        {kind.label}
                      </span>
                      <span className="ml-auto text-xs text-faint">{kind.count}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </>
        ) : null}
        <LineKey model={model} showPossible={showPossible} />
        <p className="mt-3 text-xs leading-relaxed text-faint">Click a kind to hide or show it.</p>
      </div>
    </aside>
  )
}

/** How a selected connection is held, in the owner's terms. */
const HELD: Record<ConnectionHolding, string> = {
  own: 'Connection · in your words',
  told: 'Connection · someone told you',
  inferred: 'Connection · worked out, and you confirmed it',
  theirs: 'Connection · only someone else says so',
}

/** What the kinds of line mean, for the ones in this picture. */
function LineKey({
  model,
  showPossible,
}: {
  model: Model
  showPossible: boolean
}): React.ReactElement | null {
  const rows: Array<{ key: string; label: string; line: React.ReactNode }> = []
  const faint = [...model.holdings].some((held) => held !== 'own')
  const social = model.links.some((link) => link.source.person && link.target.person)
  if (!faint && !social && !(showPossible && model.possible.length)) return null
  rows.push({
    key: 'own',
    label: 'In your words',
    line: <line x1="1" y1="5" x2="23" y2="5" stroke="var(--graph-edge)" strokeWidth="1.6" />,
  })
  if (social) {
    rows.push({
      key: 'social',
      label: 'Between two people',
      line: <line x1="1" y1="5" x2="23" y2="5" stroke="var(--viz-1)" strokeWidth="2" />,
    })
  }
  if (faint) {
    rows.push({
      key: 'faint',
      label: 'Someone told you, or you confirmed a suggestion',
      line: (
        <line
          x1="1"
          y1="5"
          x2="23"
          y2="5"
          stroke="var(--graph-edge)"
          strokeWidth="1.2"
          opacity="0.5"
        />
      ),
    })
  }
  if (showPossible && model.possible.length) {
    rows.push({
      key: 'possible',
      label: 'Possible, not yet known',
      line: (
        <line
          x1="1"
          y1="5"
          x2="23"
          y2="5"
          stroke="var(--accent)"
          strokeWidth="1.4"
          strokeDasharray="4 5"
          opacity="0.8"
        />
      ),
    })
  }
  return (
    <>
      <div className="mt-4">
        <Heading>Lines</Heading>
      </div>
      <ul className="mt-1 space-y-1 text-sm text-muted">
        {rows.map((row) => (
          <li key={row.key} className="flex items-center gap-2 px-1">
            <svg viewBox="0 0 24 10" className="h-2.5 w-6 shrink-0" aria-hidden="true">
              {row.line}
            </svg>
            {row.label}
          </li>
        ))}
      </ul>
    </>
  )
}
