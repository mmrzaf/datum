import type { ObjectRef, QueryResult, Value } from '@datum/contracts'
import type * as React from 'react'
import { ObjectChip, ValueView } from '../knowledge'
import { Badge } from '../ui'

export function isObjectRef(value: unknown): value is ObjectRef {
  return (
    !!value && typeof value === 'object' && 'id' in value && 'kind' in value && 'label' in value
  )
}

export function isValue(value: unknown): value is Value {
  return !!value && typeof value === 'object' && 'kind' in value && !('id' in value)
}

export function Cell({
  value,
  objects,
}: {
  value: unknown
  objects?: Record<string, ObjectRef> | undefined
}): React.ReactElement {
  if (value === null || value === undefined) return <span className="text-faint">—</span>
  if (isObjectRef(value)) return <ObjectChip object={value} />
  if (value && typeof value === 'object' && 'objectId' in value) {
    const id = (value as { objectId?: unknown }).objectId
    if (typeof id === 'string') {
      const ref = objects?.[id]
      return ref ? (
        <ObjectChip object={ref} />
      ) : (
        <span className="text-sm text-faint">object {id.slice(0, 8)}</span>
      )
    }
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="text-faint">—</span>
    return (
      <span className="flex flex-wrap gap-1">
        {value.map((item) =>
          isObjectRef(item) ? (
            <ObjectChip key={item.id} object={item} />
          ) : item && typeof item === 'object' && 'objectId' in item ? (
            <Cell key={`role-${JSON.stringify(item)}`} value={item} objects={objects} />
          ) : isValue(item) ? (
            <span key={`value-${JSON.stringify(item)}`} className="text-sm">
              <ValueView value={item} />
            </span>
          ) : (
            <span key={`text-${String(item)}`} className="text-sm">
              {typeof item === 'string' && /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(item)
                ? humanizeKey(item)
                : String(item)}
            </span>
          ),
        )}
      </span>
    )
  }
  if (isValue(value)) return <ValueView value={value} />
  if (typeof value === 'boolean') return <span>{value ? 'yes' : 'no'}</span>
  if (typeof value === 'string' && /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(value)) {
    return <span className="text-sm">{humanizeKey(value)}</span>
  }
  return <span className="text-sm">{String(value)}</span>
}

export function humanizeKey(key: string): string {
  const last = key.split('.').pop() ?? key
  const words = last.replace(/_/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function cellText(value: unknown): string | null {
  if (isObjectRef(value)) return value.label
  return typeof value === 'string' ? value : null
}

export function QueryTable({ result }: { result: QueryResult }): React.ReactElement {
  const all = result.data.length ? Object.keys(result.data[0] ?? {}) : []
  // A plain "name" column that only repeats the item next to it adds nothing.
  const columns = all.filter(
    (column) =>
      !all.some(
        (other) =>
          other !== column &&
          result.data.every((row) => {
            const a = cellText(row[other])
            const b = cellText(row[column])
            return isObjectRef(row[other]) && !isObjectRef(row[column]) && a !== null && a === b
          }),
      ),
  )
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
        <span>
          {result.metadata.returned} {result.metadata.returned === 1 ? 'item' : 'items'}
        </span>
        {result.metadata.completeness !== 'complete' ? (
          <Badge tone="warning">Partial results</Badge>
        ) : null}
      </div>
      {result.warnings.map((warning) => (
        <div
          key={warning.code}
          className="rounded-md border border-warning/25 bg-warning-soft px-3 py-2 text-xs text-warning"
        >
          {warning.message}
        </div>
      ))}
      <div className="surface overflow-x-auto">
        <table className="w-full min-w-[520px] border-collapse text-left">
          <thead>
            <tr className="border-b border-line bg-panel-sunken/60">
              {columns.map((column) => (
                <th key={column} className="px-3 py-2 text-xs font-semibold text-faint">
                  {humanizeKey(column)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {result.data.map((row) => (
              <tr key={JSON.stringify(row)} className="align-top hover:bg-panel-sunken/30">
                {columns.map((column) => (
                  <td key={column} className="max-w-[360px] px-3 py-2.5">
                    <Cell value={row[column]} objects={result.objects} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {result.metadata.hasMore && result.metadata.nextCursor ? (
        <p className="text-xs text-muted">
          There are more results than fit here. Narrow the view with a filter to see the rest.
        </p>
      ) : null}
    </div>
  )
}
