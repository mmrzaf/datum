import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Merge, Search, Trash2 } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { api } from '../../lib/api'
import { cn } from '../../lib/utils'
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogTrigger,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
} from '../ui'

export function MergeDialog({
  objectId,
  onDone,
}: {
  objectId: string
  onDone: () => void
}): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const [query, setQuery] = React.useState('')
  const [targetId, setTargetId] = React.useState('')
  const candidates = useQuery({
    queryKey: ['merge-candidates', query],
    queryFn: () => api.search({ query, mode: 'lexical', kinds: ['entity'], limit: 8 }),
    enabled: open && query.trim().length > 1,
  })
  const preview = useQuery({
    queryKey: ['merge-preview', objectId, targetId],
    queryFn: () => api.mergePreview(objectId, targetId),
    enabled: open && !!targetId && targetId !== objectId,
  })
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const navigate = useNavigate()
  const submit = async () => {
    if (!targetId) return
    setBusy(true)
    setError(null)
    try {
      await api.merge(objectId, targetId)
      toast.success('Merged')
      setOpen(false)
      setQuery('')
      setTargetId('')
      onDone()
      void navigate({ to: '/objects/$id', params: { id: targetId } })
    } catch (mutationError) {
      setError(mutationError instanceof Error ? mutationError.message : String(mutationError))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setQuery('')
          setTargetId('')
          setError(null)
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <Merge className="h-3.5 w-3.5" />
          Merge duplicates
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Merge duplicates"
        description="Merge only when two items are clearly the same. You can undo it later."
        className="max-w-xl"
      >
        <div className="space-y-4">
          <div>
            <Label>Keep which one?</Label>
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-faint" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search for the one to keep"
                aria-label="Search for the one to keep"
                className="pl-8"
              />
            </div>
          </div>
          {candidates.data?.hits.filter((hit) => hit.id !== objectId).length ? (
            <div className="max-h-48 space-y-1 overflow-y-auto rounded-md border border-line p-1">
              {candidates.data.hits
                .filter((hit) => hit.id !== objectId)
                .map((hit) => (
                  <button
                    key={hit.id}
                    type="button"
                    onClick={() => setTargetId(hit.id)}
                    className={cn(
                      'flex w-full items-center justify-between rounded px-2 py-2 text-left text-sm',
                      targetId === hit.id
                        ? 'bg-accent-soft text-accent'
                        : 'text-ink-soft hover:bg-panel-sunken',
                    )}
                  >
                    <span>{hit.label}</span>
                    <span className="text-xs text-faint">{hit.typeKeys.join(', ')}</span>
                  </button>
                ))}
            </div>
          ) : query.length > 1 ? (
            <p className="text-sm text-muted">Nothing found. Try another name.</p>
          ) : null}
          {preview.data ? (
            <div className="rounded-lg border border-line bg-panel-sunken/50 p-3.5">
              <div className="flex items-center justify-between text-sm">
                <span className="text-ink">{preview.data.from.label}</span>
                <span className="text-faint">→</span>
                <span className="text-ink">{preview.data.into.label}</span>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-1 text-xs text-muted sm:grid-cols-4">
                <span>{preview.data.counts.assertions} claims</span>
                <span>{preview.data.counts.aliases} aliases</span>
                <span>{preview.data.counts.relationParticipants} roles</span>
                <span>{preview.data.counts.perspectives} perspectives</span>
              </div>
              {preview.data.warnings.map((warning) => (
                <p key={warning} className="mt-2 text-xs text-warning">
                  {warning}
                </p>
              ))}
            </div>
          ) : null}
          {error ? <p className="text-sm text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="danger" disabled={!targetId || busy} onClick={() => void submit()}>
              {busy ? <Spinner /> : null}
              Merge
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function SplitDialog({
  object,
  assertions,
  onDone,
}: {
  object: { id: string; label: string }
  assertions: Array<{ id: string; summary: string; status: string }>
  onDone: (newId: string) => void
}): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const [label, setLabel] = React.useState('')
  const [typeKey, setTypeKey] = React.useState('core.person')
  const [selected, setSelected] = React.useState<string[]>([])
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      const outcome = await api.splitEntity(object.id, {
        label,
        typeKeys: [typeKey],
        assertionIds: selected,
        reason: 'Split a conflated identity in the object view',
      })
      const created = outcome.affectedObjects.find(
        (item) => item.kind === 'entity' && item.label === label,
      )
      toast.success('Split done')
      setOpen(false)
      if (created) onDone(created.id)
    } catch (mutationError) {
      setError(mutationError instanceof Error ? mutationError.message : String(mutationError))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setLabel('')
          setSelected([])
          setError(null)
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          Split into two
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Split ${object.label}`}
        description="Creates a new item and moves the facts you pick to it. History is kept."
        className="max-w-xl"
      >
        <div className="space-y-4">
          <div>
            <Label>Name of the new item</Label>
            <Input
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder="The other person"
            />
          </div>
          <div>
            <Label>Type</Label>
            <Select value={typeKey} onValueChange={setTypeKey}>
              <SelectTrigger ariaLabel="Type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="core.person">Person</SelectItem>
                <SelectItem value="core.organization">Organization</SelectItem>
                <SelectItem value="core.concept">Concept</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Facts to move</Label>
            <div className="max-h-56 space-y-1 overflow-y-auto rounded-md border border-line p-2">
              {assertions.length ? (
                assertions.map((assertion) => (
                  <Checkbox
                    key={assertion.id}
                    checked={selected.includes(assertion.id)}
                    onCheckedChange={(checked) =>
                      setSelected((current) =>
                        checked
                          ? [...new Set([...current, assertion.id])]
                          : current.filter((id) => id !== assertion.id),
                      )
                    }
                    label={`${assertion.summary} · ${assertion.status}`}
                  />
                ))
              ) : (
                <p className="text-sm text-muted">No facts to move.</p>
              )}
            </div>
          </div>
          {error ? <p className="text-sm text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!label.trim() || busy}
              onClick={() => void submit()}
            >
              {busy ? <Spinner /> : null}
              Split into two
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function DeleteDialog({
  objectId,
  label,
  onDeleted,
}: {
  objectId: string
  label: string
  onDeleted: () => void
}): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const [confirm, setConfirm] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const preview = useQuery({
    queryKey: ['deletion-preview', objectId],
    queryFn: () => api.deletionPreview(objectId),
    enabled: open,
  })
  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.deleteObject(objectId, true)
      toast.success('Deleted')
      setOpen(false)
      onDeleted()
    } catch (mutationError) {
      setError(mutationError instanceof Error ? mutationError.message : String(mutationError))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setConfirm(false)
          setError(null)
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="text-danger">
          <Trash2 className="h-3.5 w-3.5" />
          Delete
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Permanently delete ${label}?`}
        description="This removes the item, its facts and its source links from Datum. Your own backups are not touched."
      >
        {preview.isLoading ? (
          <Spinner />
        ) : preview.data ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
              {Object.entries(preview.data.counts).map(([key, value]) => (
                <div key={key} className="rounded border border-line bg-panel-sunken px-2.5 py-2">
                  <div className="font-mono text-base text-ink">{value}</div>
                  <div className="text-xs text-faint">{key}</div>
                </div>
              ))}
            </div>
            {preview.data.warnings.map((warning) => (
              <p
                key={warning}
                className="rounded border border-warning/25 bg-warning-soft px-3 py-2 text-xs text-warning"
              >
                {warning}
              </p>
            ))}
            <Checkbox
              checked={confirm}
              onCheckedChange={setConfirm}
              label="I understand this is permanent and removes its facts and sources too."
            />
            {error ? <p className="text-sm text-danger">{error}</p> : null}
            <div className="flex justify-end gap-2">
              <Button onClick={() => setOpen(false)}>Cancel</Button>
              <Button
                variant="danger"
                disabled={!confirm || busy || !preview.data.canDelete}
                onClick={() => void submit()}
              >
                {busy ? <Spinner /> : null}
                Delete permanently
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-sm text-danger">{preview.error?.message}</p>
        )}
      </DialogContent>
    </Dialog>
  )
}
