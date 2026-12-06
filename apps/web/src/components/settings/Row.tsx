import type * as React from 'react'
import { cn } from '../../lib/utils'

export function Row({
  label,
  value,
  mono,
}: {
  label: string
  value: React.ReactNode
  mono?: boolean
}): React.ReactElement {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className={cn('min-w-0 truncate text-right text-ink', mono && 'font-mono text-xs')}>
        {value}
      </dd>
    </div>
  )
}
