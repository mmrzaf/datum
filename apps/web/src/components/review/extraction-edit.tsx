import type {
  ExtractionRef,
  ExtractionResult,
  ExtractionValue,
  ProposalDetail as ProposalDetailView,
} from '@datum/contracts'
import { X } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { usePruneInvalidProposal, useReviseProposal } from '../../lib/hooks'
import { cn } from '../../lib/utils'
import {
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Textarea,
} from '../ui'

export function isTempRef(ref: ExtractionRef | undefined, tempId: string): boolean {
  return ref?.kind === 'temp' && ref.id === tempId
}

export function isTempValue(value: ExtractionValue, tempId: string): boolean {
  return value.kind === 'tempReference' && value.id === tempId
}

export function withoutTempRefs<
  T extends { assertedBy?: ExtractionRef | undefined; context?: ExtractionRef | undefined },
>(item: T, tempId: string): T {
  if (!isTempRef(item.assertedBy, tempId) && !isTempRef(item.context, tempId)) return item
  const { assertedBy, context, ...rest } = item
  return {
    ...rest,
    ...(assertedBy && !isTempRef(assertedBy, tempId) ? { assertedBy } : {}),
    ...(context && !isTempRef(context, tempId) ? { context } : {}),
  } as T
}

export function refKey(ref: ExtractionRef): string {
  if (ref.kind === 'me') return 'me'
  return `${ref.kind}:${ref.id}`
}

export function refFromKey(key: string): ExtractionRef {
  if (key === 'me') return { kind: 'me' }
  const [kind, ...rest] = key.split(':')
  const id = rest.join(':')
  return kind === 'existing' ? { kind: 'existing', id } : { kind: 'temp', id }
}

export function refLabel(ref: ExtractionRef, labels: Map<string, string>): string {
  if (ref.kind === 'me') return 'you'
  if (ref.kind === 'existing') return `existing ${ref.id.slice(0, 8)}`
  return labels.get(ref.id) ?? `unknown entity ${ref.id}`
}

export function valueLabel(value: ExtractionValue, labels: Map<string, string>): string {
  if (value.kind === 'tempReference') {
    return labels.get(value.id) ?? `unknown entity ${value.id}`
  }
  if (value.kind === 'reference') return `existing ${value.id.slice(0, 8)}`
  if (value.kind === 'text') return value.value
  if (value.kind === 'boolean') return String(value.value)
  if (value.kind === 'integer' || value.kind === 'decimal') return value.value
  if (value.kind === 'money') return `${value.amount} ${value.currency}`
  if (value.kind === 'rate') return `${value.amount} ${value.currency}/${value.per}`
  if (value.kind === 'quantity') return `${value.amount} ${value.unit}`
  if (value.kind === 'date') return value.value
  if (value.kind === 'instant') return value.value
  return JSON.stringify(value)
}

export function RefSelect({
  value,
  labels,
  entityIds,
  onChange,
  ariaLabel,
}: {
  value: ExtractionRef
  labels: Map<string, string>
  entityIds: string[]
  onChange: (ref: ExtractionRef) => void
  ariaLabel: string
}): React.ReactElement {
  const key = refKey(value)
  const known = key === 'me' || entityIds.includes(value.kind === 'temp' ? value.id : '')
  return (
    <Select value={key} onValueChange={(next) => onChange(refFromKey(next))}>
      <SelectTrigger ariaLabel={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="me">you</SelectItem>
        {entityIds.map((tempId) => (
          <SelectItem key={tempId} value={`temp:${tempId}`}>
            {labels.get(tempId) ?? tempId}
          </SelectItem>
        ))}
        {!known ? <SelectItem value={key}>{refLabel(value, labels)}</SelectItem> : null}
      </SelectContent>
    </Select>
  )
}

export function TypePicker({
  options,
  value,
  onChange,
}: {
  options: Array<{ key: string; label: string }>
  value: string[]
  onChange: (types: string[]) => void
}): React.ReactElement {
  const known = new Set(options.map((option) => option.key))
  return (
    <div className="flex flex-wrap gap-1">
      {options.map((option) => {
        const active = value.includes(option.key)
        return (
          <button
            key={option.key}
            type="button"
            aria-pressed={active}
            onClick={() =>
              onChange(active ? value.filter((key) => key !== option.key) : [...value, option.key])
            }
            className={cn(
              'rounded-full border px-2 py-0.5 text-xs font-medium transition-colors',
              active
                ? 'border-accent/40 bg-accent-soft text-accent'
                : 'border-line text-muted hover:border-line-strong hover:text-ink',
            )}
          >
            {option.label}
          </button>
        )
      })}
      {value
        .filter((key) => !known.has(key))
        .map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => onChange(value.filter((item) => item !== key))}
            className="rounded-full border border-danger/30 bg-danger-soft px-2 py-0.5 text-xs font-medium text-danger"
          >
            {key} ×
          </button>
        ))}
    </div>
  )
}

const rowIdCounter = { value: 0 }

/**
 * Stable render keys for editable rows. The list state is positional, so a key
 * that follows the row while a field is edited avoids remounting inputs; the
 * ids are not part of the proposal payload.
 */
export function useRowIds(count: number): readonly string[] {
  const ids = React.useRef<string[]>([])
  while (ids.current.length < count) {
    rowIdCounter.value += 1
    ids.current.push(`row-${rowIdCounter.value}`)
  }
  if (ids.current.length > count) ids.current = ids.current.slice(0, count)
  return ids.current
}

export function EvidenceEditor({
  evidence,
  onRemove,
}: {
  evidence: Array<{ quote: string; relation: string }>
  onRemove: (index: number) => void
}): React.ReactElement {
  const keys = useRowIds(evidence.length)
  return (
    <div className="space-y-1">
      {evidence.map((item, index) => (
        <div key={keys[index]} className="flex items-start gap-2">
          <blockquote className="flex-1 border-l-2 border-accent/40 pl-2 text-xs italic text-muted">
            “{item.quote}”
          </blockquote>
          <button
            type="button"
            aria-label="Remove evidence quote"
            className="rounded p-0.5 text-faint hover:bg-panel-sunken hover:text-danger"
            onClick={() => onRemove(index)}
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ))}
    </div>
  )
}

export function startEditing(
  data: ProposalDetailView,
  setDraft: (draft: ExtractionResult) => void,
  setEditing: (editing: boolean) => void,
): void {
  setDraft(structuredClone(data.extraction))
  setEditing(true)
}

export function FixByText({
  proposalId,
  broken,
}: {
  proposalId: string
  broken: boolean
}): React.ReactElement {
  const revise = useReviseProposal()
  const prune = usePruneInvalidProposal()
  const [text, setText] = React.useState('')
  const [startedAt, setStartedAt] = React.useState<number | null>(null)
  const [elapsed, setElapsed] = React.useState(0)
  const abortRef = React.useRef<AbortController | null>(null)

  React.useEffect(() => {
    if (!revise.isPending || startedAt === null) {
      setElapsed(0)
      return
    }
    const update = () => setElapsed(Math.floor((Date.now() - startedAt) / 1000))
    update()
    const timer = window.setInterval(update, 1_000)
    return () => window.clearInterval(timer)
  }, [revise.isPending, startedAt])

  React.useEffect(() => () => abortRef.current?.abort(), [])

  const send = (override?: string) => {
    const instruction = override ?? text.trim()
    if (!instruction || revise.isPending) return
    const controller = new AbortController()
    abortRef.current = controller
    setStartedAt(Date.now())
    revise.mutate(
      { id: proposalId, instruction, signal: controller.signal },
      {
        onSuccess: () => {
          setText('')
          toast.success('Proposal updated', {
            description: 'Check the changes, then approve or discard.',
          })
        },
        onError: (error) => {
          if (error.name === 'AbortError') {
            toast.message('Correction cancelled', {
              description: 'The proposal was not changed.',
            })
            return
          }
          toast.error(error.message)
        },
        onSettled: () => {
          abortRef.current = null
          setStartedAt(null)
        },
      },
    )
  }

  const cancel = () => {
    abortRef.current?.abort()
  }
  return (
    <div className="rounded-lg border border-line bg-panel-sunken/50 p-3">
      <label htmlFor="fix-by-text" className="text-sm font-medium text-ink">
        Something wrong? Just say so
      </label>
      <div className="mt-2 flex items-end gap-2">
        <Textarea
          id="fix-by-text"
          value={text}
          rows={2}
          disabled={revise.isPending}
          placeholder="e.g. They are my partner, not just a friend."
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) send()
          }}
        />
        <Button
          variant="primary"
          disabled={!text.trim() || revise.isPending}
          onClick={() => send()}
        >
          {revise.isPending ? <Spinner /> : null}
          {revise.isPending ? 'Fixing…' : 'Fix it'}
        </Button>
      </div>
      {revise.isPending ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
          <span>Rewriting the proposal… {elapsed}s</span>
          <button type="button" onClick={cancel} className="text-accent hover:underline">
            Cancel
          </button>
          <span>Nothing changes until you approve.</span>
        </div>
      ) : null}
      {broken ? (
        <button
          type="button"
          disabled={revise.isPending}
          onClick={() => send('Fix the problems listed. Keep everything else.')}
          className="mt-2 text-sm text-accent hover:underline disabled:opacity-50"
        >
          Or let Datum fix the blocking items itself
        </button>
      ) : null}
      {broken ? (
        <button
          type="button"
          disabled={prune.isPending || revise.isPending}
          onClick={() =>
            prune.mutate(proposalId, {
              onSuccess: () => toast.success('Invalid items removed'),
              onError: (error) => toast.error(error.message),
            })
          }
          className="mt-2 block text-sm text-muted hover:text-ink hover:underline disabled:opacity-50"
        >
          {prune.isPending ? 'Removing invalid items…' : 'Or remove the invalid items instead'}
        </button>
      ) : null}
    </div>
  )
}
