import type { SuggestedDefinition, UnresolvedMention } from '@datum/contracts'
import type * as React from 'react'
import { Button } from '../ui'

const row =
  'flex flex-wrap items-start justify-between gap-2 rounded border border-line px-2.5 py-1.5'

/** What the model could not settle on its own: shown the same way whether reading or editing. */
export function UnresolvedSection({
  items,
  keys,
  disabled,
  onDismiss,
}: {
  items: readonly UnresolvedMention[]
  /** Stable keys for rows being edited; otherwise the content is the key. */
  keys?: readonly string[]
  disabled?: boolean
  onDismiss: (index: number) => void
}): React.ReactElement | null {
  if (!items.length) return null
  return (
    <section>
      <div className="section-title mb-2">To check</div>
      <div className="space-y-1.5">
        {items.map((item, index) => (
          <div key={keys?.[index] ?? `${item.mention}:${item.reason}`} className={row}>
            <div className="min-w-0">
              <div className="text-sm font-medium text-ink">{item.mention}</div>
              <div className="text-xs text-muted">{item.reason || 'Needs a closer look'}</div>
            </div>
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Dismiss ${item.mention}`}
              disabled={disabled}
              onClick={() => onDismiss(index)}
            >
              Dismiss
            </Button>
          </div>
        ))}
      </div>
    </section>
  )
}

export function SuggestionSection({
  items,
  keys,
  disabled,
  onDismiss,
  addButton,
}: {
  items: readonly SuggestedDefinition[]
  keys?: readonly string[]
  disabled?: boolean
  onDismiss: (index: number) => void
  /** Offered beside Dismiss when the type can be created straight away. */
  addButton?: (item: SuggestedDefinition) => React.ReactNode
}): React.ReactElement | null {
  if (!items.length) return null
  return (
    <section>
      <div className="section-title mb-2">Suggested definitions</div>
      <div className="space-y-1.5">
        {items.map((item, index) => (
          <div key={keys?.[index] ?? item.key} className={row}>
            <div className="min-w-0">
              <div className="text-sm font-medium text-ink">
                {item.label} <span className="font-mono text-xs text-faint">{item.key}</span>
              </div>
              <div className="text-xs text-muted">
                Suggested {item.kind.replace('_', ' ')} · {item.description}
              </div>
            </div>
            <div className="flex items-center gap-1">
              {addButton?.(item)}
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Dismiss ${item.label}`}
                disabled={disabled}
                onClick={() => onDismiss(index)}
              >
                Dismiss
              </Button>
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
