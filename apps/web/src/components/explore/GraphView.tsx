import type { GraphResponse } from '@datum/contracts'
import * as React from 'react'
import { useGraphQuery } from '../../lib/hooks'
import { EmptyState, Segmented, Spinner } from '../ui'
import { Canvas, type Memory } from './GraphCanvas'
import { buildModel } from './graph-model'

export function GraphView({
  roots,
  ownerId,
  onFocus,
  compact,
  leading,
}: {
  roots: string[]
  /** The owner of the notes, drawn as "you" and kept out of the layout. */
  ownerId?: string | undefined
  onFocus: (id: string) => void
  /** A small preview: just the canvas, and picking a dot opens that item. */
  compact?: boolean
  /** Sits first in the toolbar, so the page's own view switch shares its row. */
  leading?: React.ReactNode
}): React.ReactElement {
  // Around the owner a single step is only a star; the ties among their people need two. The
  // owner is known only once settings load, so the default follows the roots until a pick.
  const [picked, setDepth] = React.useState<'1' | '2' | '3' | null>(null)
  const depth = picked ?? (compact || (ownerId && roots.includes(ownerId)) ? '2' : '1')
  const rootsKey = roots.join()
  const [added, setAdded] = React.useState<{ key: string; ids: string[] }>({ key: '', ids: [] })
  const expanded = added.key === rootsKey ? added.ids : []
  const from = [...new Set([...roots, ...expanded])].slice(0, 50)
  const memory = React.useRef<Memory>(new Map())
  const graph = useGraphQuery(
    from.length ? { from, depth: Number(depth), limits: { nodes: 220, relations: 440 } } : null,
  )
  const model = React.useMemo(
    () => (graph.data ? buildModel(graph.data, ownerId) : null),
    [graph.data, ownerId],
  )

  if (!roots.length) {
    return (
      <EmptyState
        title="Nothing to draw yet"
        description="Search for something or pick a type, then switch to Graph to see how it connects."
      />
    )
  }
  if (graph.isLoading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Spinner className="h-5 w-5" />
      </div>
    )
  }
  if (graph.isError) {
    return <p className="py-10 text-center text-sm text-danger">{graph.error.message}</p>
  }
  if (!graph.data || !model || model.nodes.length === 0) {
    return (
      <EmptyState
        title="No connections yet"
        description="Nothing is connected to this yet. Connections appear as you write about people, projects and places."
      />
    )
  }

  return (
    <div className={graph.isPlaceholderData ? 'opacity-70 transition-opacity' : undefined}>
      <Canvas
        model={model}
        leading={leading}
        memory={memory.current}
        onFocus={onFocus}
        onExpand={(id) => setAdded({ key: rootsKey, ids: [...new Set([...expanded, id])] })}
        compact={!!compact}
        partial={partialNote(graph.data)}
        lead={
          <Segmented
            value={depth}
            onChange={setDepth}
            options={[
              { value: '1', label: 'Direct' },
              { value: '2', label: 'Two steps' },
              { value: '3', label: 'Three steps' },
            ]}
          />
        }
      />
    </div>
  )
}

/** The server fills the picture in an order of its own, so a cut-off one is a part, not the best part. */
function partialNote(data: GraphResponse): string | null {
  return data.truncated ? (data.truncationReason ?? 'A limit was reached') : null
}
