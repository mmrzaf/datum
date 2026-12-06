import type { ObjectDetail, Value } from '@datum/contracts'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { PencilLine, Plus, Search } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { api } from '../../lib/api'
import { useDefinitions } from '../../lib/hooks'
import { newIdempotencyKey } from '../../lib/utils'
import { ObjectIcon } from '../knowledge'
import {
  Button,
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

export type RoleTarget = { id: string; label: string }

export function RolePicker({
  role,
  selected,
  onSelect,
}: {
  role: { key: string; label: string; accepts: string[] }
  selected: RoleTarget | undefined
  onSelect: (target: RoleTarget | null) => void
}): React.ReactElement {
  const [query, setQuery] = React.useState('')
  const [hits, setHits] = React.useState<Awaited<ReturnType<typeof api.search>>['hits']>([])
  const [busy, setBusy] = React.useState(false)
  const search = async () => {
    if (!query.trim()) return
    setBusy(true)
    try {
      const result = await api.search({ query: query.trim(), mode: 'lexical', limit: 12 })
      setHits(result.hits.filter((hit) => hit.kind === 'entity'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="rounded-md border border-line p-3">
      <div className="flex items-center justify-between gap-2">
        <Label className="mb-0">
          {role.label} <span className="font-mono text-xs text-faint">{role.key}</span>
        </Label>
        {selected ? (
          <button
            type="button"
            className="text-xs text-accent hover:underline"
            onClick={() => onSelect(null)}
          >
            Change
          </button>
        ) : null}
      </div>
      {selected ? (
        <div className="mt-2 flex items-center gap-2 text-sm text-ink">
          <ObjectIcon typeKeys={[]} kind="entity" className="h-3.5 w-3.5 text-faint" />
          {selected.label}
        </div>
      ) : (
        <div className="mt-2 flex gap-2">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void search()
              }
            }}
            placeholder={`Search for ${role.label.toLowerCase()}`}
            aria-label={`Search ${role.label}`}
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void search()}
            disabled={busy}
            aria-label={`Run search for ${role.label}`}
          >
            {busy ? <Spinner /> : <Search className="h-3.5 w-3.5" />}
          </Button>
        </div>
      )}
      {!selected && role.accepts.length ? (
        <p className="mt-1 text-xs text-faint">
          Normally accepts {role.accepts.join(', ')}. The server warns about a mismatched type
          instead of hiding a valid identity.
        </p>
      ) : null}
      {!selected && hits.length ? (
        <div className="mt-2 max-h-32 space-y-1 overflow-y-auto">
          {hits.map((hit) => (
            <button
              key={hit.id}
              type="button"
              onClick={() => {
                onSelect({ id: hit.id, label: hit.label })
                setHits([])
                setQuery('')
              }}
              className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-sm text-ink-soft hover:bg-panel-sunken"
            >
              <span>{hit.label}</span>
              <span className="text-xs text-faint">{hit.typeKeys.join(', ')}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export function ReviseRelationDialog({
  object,
  relation,
  onDone,
}: {
  object: { id: string; label: string }
  relation: NonNullable<ObjectDetail['relation']>
  onDone: () => void
}): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const definitions = useDefinitions()
  const definition = (definitions.data ?? []).find((item) => item.key === relation.typeKey)
  const detail = useQuery({
    queryKey: ['definition-roles', definition?.id],
    queryFn: () => api.definition(definition?.id ?? ''),
    enabled: !!definition?.id && open,
  })
  const roles = detail.data?.definition?.roleDescriptions ?? []
  const [targets, setTargets] = React.useState<Record<string, RoleTarget>>({})
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const duplicateRoles = new Set(
    relation.roles
      .map((role) => role.roleKey)
      .filter((roleKey, index, all) => all.indexOf(roleKey) !== index),
  )
  const literals = new Map(
    relation.roles
      .filter((role) => role.value)
      .map((role) => [role.roleKey, role.value as NonNullable<typeof role.value>]),
  )
  React.useEffect(() => {
    if (!open) return
    const next: Record<string, RoleTarget> = {}
    for (const role of relation.roles) {
      if (role.object) next[role.roleKey] = { id: role.object.id, label: role.object.label }
    }
    setTargets(next)
    setError(null)
  }, [open, relation.roles])
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    if (duplicateRoles.size) {
      setError(
        'This relation has multi-valued roles. Revise it through the SDK so every participant is preserved explicitly.',
      )
      return
    }
    const bindings: Record<string, { entityId: string } | { value: Value }> = {}
    for (const role of roles) {
      const literal = literals.get(role.key)
      if (literal) {
        bindings[role.key] = { value: literal }
        continue
      }
      const target = targets[role.key]
      if (!target) {
        if (role.cardinality === 'optional') continue
        setError(`Choose a target for ${role.label}.`)
        return
      }
      bindings[role.key] = { entityId: target.id }
    }
    setBusy(true)
    try {
      const outcome = await api.command({
        kind: 'reviseRelation',
        relationId: object.id,
        expectedRevision: relation.relationRevision,
        roles: bindings,
      })
      for (const warning of outcome.warnings) toast.warning(warning.message)
      toast.success('Connection updated')
      setOpen(false)
      onDone()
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
          setTargets({})
          setError(null)
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm">
          <PencilLine className="h-3.5 w-3.5" />
          Edit connection
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Revise ${relation.typeLabel}`}
        description="Earlier versions are kept in history."
        className="max-w-xl"
      >
        <form className="space-y-4" onSubmit={submit}>
          {duplicateRoles.size ? (
            <p className="text-sm text-warning">
              This relation uses multi-valued roles. The direct editor preserves one participant per
              role; use the SDK reviseRelation command to change all participants explicitly.
            </p>
          ) : null}
          {roles.map((role) => (
            <div key={role.key}>
              {literals.has(role.key) ? (
                <div className="rounded-md border border-line p-3">
                  <Label className="mb-0">{role.label}</Label>
                  <p className="mt-2 text-sm text-ink-soft">
                    Literal value is preserved; edit it through a claim command.
                  </p>
                </div>
              ) : (
                <RolePicker
                  role={role}
                  selected={targets[role.key]}
                  onSelect={(target) =>
                    setTargets((current) => {
                      if (!target) {
                        const next = { ...current }
                        delete next[role.key]
                        return next
                      }
                      return { ...current, [role.key]: target }
                    })
                  }
                />
              )}
            </div>
          ))}
          {error ? <p className="text-sm text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              type="submit"
              variant="primary"
              disabled={busy || !roles.length || duplicateRoles.size > 0}
            >
              {busy ? <Spinner /> : null}
              Save
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function AddRelationDialog({
  object,
  onDone,
}: {
  object: { id: string; label: string }
  onDone: () => void
}): React.ReactElement {
  const definitions = useDefinitions()
  const [open, setOpen] = React.useState(false)
  const [typeId, setTypeId] = React.useState('')
  const [typeKey, setTypeKey] = React.useState('')
  const [targets, setTargets] = React.useState<Record<string, RoleTarget>>({})
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const navigate = useNavigate()
  const relationTypes = (definitions.data ?? []).filter(
    (definition) => definition.kind === 'relation_type' && definition.status !== 'retired',
  )
  const detail = useQuery({
    queryKey: ['definition-roles', typeId],
    queryFn: () => api.definition(typeId),
    enabled: !!typeId && open,
  })
  const roles = detail.data?.definition?.roleDescriptions ?? []
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    if (!typeKey) {
      setError('Choose a kind.')
      return
    }
    const bindings: Record<string, { entityId: string }> = {}
    for (const role of roles) {
      const target = targets[role.key]
      if (!target) {
        setError('Choose a target for each role.')
        return
      }
      bindings[role.key] = { entityId: target.id }
    }
    setBusy(true)
    try {
      const result = await api.commands({
        idempotencyKey: newIdempotencyKey(),
        commands: [
          {
            kind: 'recordRelation',
            typeKey,
            roles: bindings,
            basis: 'stated',
            status: 'accepted',
            modality: 'actual',
            polarity: 'positive',
          },
        ],
      })
      const relation = result.affectedObjects.find((item) => item.kind === 'relation')
      toast.success('Connection added')
      for (const warning of result.warnings) toast.warning(warning.message)
      setOpen(false)
      setTargets({})
      setTypeId('')
      setTypeKey('')
      onDone()
      if (relation) void navigate({ to: '/objects/$id', params: { id: relation.id } })
    } catch (mutationError) {
      setError(mutationError instanceof Error ? mutationError.message : String(mutationError))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm">
          <Plus className="h-3.5 w-3.5" />
          Add connection
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Connect ${object.label}`}
        description="Choose the kind of connection, then who or what fills each role."
        className="max-w-xl"
      >
        <form className="space-y-4" onSubmit={submit}>
          <div>
            <Label htmlFor="relation-type">Kind of connection</Label>
            <Select
              value={typeId}
              onValueChange={(value) => {
                const definition = relationTypes.find((item) => item.id === value)
                setTypeId(value)
                setTypeKey(definition?.key ?? '')
                setTargets({})
              }}
            >
              <SelectTrigger ariaLabel="Kind of connection">
                <SelectValue placeholder="Choose a kind" />
              </SelectTrigger>
              <SelectContent>
                {relationTypes.map((definition) => (
                  <SelectItem key={definition.id} value={definition.id}>
                    {definition.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {roles.map((role) => (
            <RolePicker
              key={role.key}
              role={role}
              selected={targets[role.key]}
              onSelect={(target) =>
                setTargets((current) => {
                  if (!target) {
                    const next = { ...current }
                    delete next[role.key]
                    return next
                  }
                  return { ...current, [role.key]: target }
                })
              }
            />
          ))}
          {error ? <p className="text-sm text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={busy || !typeKey || !roles.length}>
              {busy ? <Spinner /> : null}
              Add connection
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
