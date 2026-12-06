import { useNavigate } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import * as React from 'react'
import { api, invalidateKnowledge } from '../../lib/api'
import { newIdempotencyKey } from '../../lib/utils'
import {
  Button,
  Dialog,
  DialogContent,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
} from '../ui'

/**
 * Adds a person, place or thing directly, without writing a note. Useful when
 * no model is set up, or when you already know exactly what you want to add.
 */
export function NewItem({
  types,
  defaultType,
}: {
  types: Array<{ key: string; label: string }>
  defaultType?: string | undefined
}): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const [name, setName] = React.useState('')
  const [typeKey, setTypeKey] = React.useState(defaultType ?? '')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const navigate = useNavigate()

  React.useEffect(() => {
    if (open) setTypeKey(defaultType ?? '')
  }, [open, defaultType])

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    setBusy(true)
    try {
      const outcome = await api.commands({
        idempotencyKey: newIdempotencyKey(),
        commands: [
          { kind: 'createEntity', label: name.trim(), typeKeys: typeKey ? [typeKey] : [] },
        ],
      })
      const created = outcome.affectedObjects.find((object) => object.kind === 'entity')
      invalidateKnowledge()
      setOpen(false)
      setName('')
      if (created) void navigate({ to: '/objects/$id', params: { id: created.id } })
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button size="lg" onClick={() => setOpen(true)} aria-label="New item">
        <Plus className="h-4 w-4" />
        <span className="hidden sm:inline">New item</span>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title="New item"
          description="Add a person, place, project or anything else."
        >
          <form className="space-y-4" onSubmit={submit}>
            <div>
              <Label htmlFor="new-item-name">Name</Label>
              <Input
                id="new-item-name"
                autoFocus
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Daniel Fischer"
                required
              />
            </div>
            <div>
              <Label htmlFor="new-item-type">Type</Label>
              <Select value={typeKey} onValueChange={setTypeKey}>
                <SelectTrigger id="new-item-type" ariaLabel="Type">
                  <SelectValue placeholder="No type yet" />
                </SelectTrigger>
                <SelectContent>
                  {types.map((type) => (
                    <SelectItem key={type.key} value={type.key}>
                      {type.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {error ? <p className="text-sm text-danger">{error}</p> : null}
            <div className="flex justify-end gap-2">
              <Button onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
                {busy ? <Spinner className="h-3.5 w-3.5" /> : null}
                Create
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
