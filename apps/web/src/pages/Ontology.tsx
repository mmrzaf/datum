import type { DefinitionDetailView } from '@datum/contracts'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { ArrowRight, BookOpen, GitBranch, Layers, Plus, Search, Wrench } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { StatusBadge } from '../components/knowledge'
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogTrigger,
  EmptyState,
  FieldHint,
  Input,
  Label,
  PageHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Spinner,
  Textarea,
} from '../components/ui'
import { api } from '../lib/api'
import { useDefinitions, useObject } from '../lib/hooks'
import { DefinitionBody } from './Object'

type Kind = 'entity_type' | 'relation_type' | 'property'
type Status = 'provisional' | 'active' | 'deprecated' | 'retired'

interface RoleDraft {
  id: string
  key: string
  label: string
  description: string
  cardinality: 'one' | 'many' | 'optional'
  accepts: string
  acceptsValueKinds: string
  raw: Record<string, unknown>
}

const VALUE_KINDS = [
  'text',
  'boolean',
  'integer',
  'decimal',
  'money',
  'rate',
  'quantity',
  'date',
  'instant',
  'duration',
  'interval',
  'range',
  'reference',
  'location',
  'json',
]

function splitList(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

function DefinitionEditor({
  initial,
  trigger,
  onSaved,
}: {
  initial?: DefinitionDetailView
  trigger: React.ReactNode
  onSaved?: () => void
}): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const definitions = useDefinitions()
  const [kind, setKind] = React.useState<Kind>(initial?.kind ?? 'entity_type')
  const [key, setKey] = React.useState(initial?.key ?? '')
  const [label, setLabel] = React.useState(initial?.label ?? '')
  const [description, setDescription] = React.useState(initial?.description ?? '')
  const [aliases, setAliases] = React.useState(initial?.aliases.join(', ') ?? '')
  const [status, setStatus] = React.useState<Status>(initial?.status ?? 'active')
  const [parents, setParents] = React.useState<string[]>(initial?.parents ?? [])
  const [abstract, setAbstract] = React.useState(false)
  const [symmetric, setSymmetric] = React.useState(false)
  const [temporal, setTemporal] = React.useState(false)
  const [roles, setRoles] = React.useState<RoleDraft[]>([
    {
      id: crypto.randomUUID(),
      key: 'subject',
      label: 'Subject',
      description: '',
      cardinality: 'one',
      accepts: '',
      acceptsValueKinds: '',
      raw: {},
    },
    {
      id: crypto.randomUUID(),
      key: 'object',
      label: 'Object',
      description: '',
      cardinality: 'one',
      accepts: '',
      acceptsValueKinds: '',
      raw: {},
    },
  ])
  const [valueKinds, setValueKinds] = React.useState<string[]>(['text'])
  const [cardinality, setCardinality] = React.useState<'one' | 'many'>('one')
  const [appliesTo, setAppliesTo] = React.useState('')
  const [allowedValues, setAllowedValues] = React.useState('')
  const [unit, setUnit] = React.useState('')
  const [advanced, setAdvanced] = React.useState(false)
  const [bodyText, setBodyText] = React.useState('')
  const [note, setNote] = React.useState('')
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)

  React.useEffect(() => {
    if (!initial) return
    const body = initial.body as Record<string, unknown>
    setKind(initial.kind)
    setKey(initial.key)
    setLabel(initial.label)
    setDescription(initial.description)
    setAliases(initial.aliases.join(', '))
    setStatus(initial.status)
    setParents(initial.parents)
    setBodyText(JSON.stringify(initial.body, null, 2))
    setAbstract(body.abstract === true)
    setSymmetric(body.symmetric === true)
    setTemporal(body.temporal === true)
    if (initial.kind === 'relation_type' && body.roles) {
      setRoles(
        Object.entries(body.roles as Record<string, Record<string, unknown>>).map(
          ([roleKey, role]) => ({
            id: crypto.randomUUID(),
            key: roleKey,
            label: String(role.label ?? roleKey),
            description: String(role.description ?? ''),
            cardinality: (role.cardinality as RoleDraft['cardinality']) ?? 'one',
            accepts: Array.isArray(role.accepts) ? role.accepts.join(', ') : '',
            acceptsValueKinds: Array.isArray(role.acceptsValueKinds)
              ? role.acceptsValueKinds.join(', ')
              : '',
            raw: role,
          }),
        ),
      )
    }
    if (initial.kind === 'property') {
      setValueKinds(Array.isArray(body.valueKinds) ? (body.valueKinds as string[]) : ['text'])
      setCardinality((body.cardinality as 'one' | 'many') ?? 'one')
      setAppliesTo(Array.isArray(body.appliesTo) ? body.appliesTo.join(', ') : '')
      setAllowedValues(Array.isArray(body.allowedValues) ? body.allowedValues.join(', ') : '')
      setUnit(String(body.unit ?? ''))
    }
  }, [initial])

  const entityParents = (definitions.data ?? []).filter(
    (definition) =>
      definition.kind === (kind === 'relation_type' ? 'relation_type' : 'entity_type'),
  )

  const buildBody = (): unknown => {
    if (advanced) return JSON.parse(bodyText)
    const original = (initial?.body ?? {}) as Record<string, unknown>
    if (kind === 'entity_type') {
      return { ...original, parents, abstract }
    }
    if (kind === 'relation_type') {
      return {
        ...original,
        parents,
        roles: Object.fromEntries(
          roles
            .filter((role) => role.key.trim())
            .map((role) => [
              role.key.trim(),
              {
                ...role.raw,
                label: role.label || role.key,
                description: role.description || undefined,
                cardinality: role.cardinality,
                accepts: splitList(role.accepts),
                acceptsValueKinds: splitList(role.acceptsValueKinds),
              },
            ]),
        ),
        symmetric,
        temporal,
        abstract,
      }
    }
    return {
      ...original,
      valueKinds,
      cardinality,
      appliesTo: splitList(appliesTo),
      allowedValues: splitList(allowedValues),
      unit: unit || undefined,
    }
  }

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    setBusy(true)
    try {
      const body = buildBody()
      if (initial) {
        await api.reviseDefinition(initial.id, {
          expectedRevision: initial.revision,
          label,
          description,
          aliases: splitList(aliases),
          body,
          status,
          note: note || 'Definition revised',
        })
        toast.success('Definition revised')
      } else {
        await api.createDefinition({
          definitionKind: kind,
          key,
          label,
          description,
          aliases: splitList(aliases),
          body,
          status,
        })
        toast.success('Definition created')
      }
      setOpen(false)
      onSaved?.()
    } catch (mutationError) {
      setError(mutationError instanceof Error ? mutationError.message : String(mutationError))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent
        title={initial ? `Revise ${initial.label}` : 'Create a definition'}
        description="Definitions are runtime data with stable keys and immutable revisions. Semantic changes are explicit and audited."
        className="max-w-3xl"
      >
        <form className="space-y-4" onSubmit={submit}>
          <div className="grid gap-3 sm:grid-cols-2">
            {!initial ? (
              <div>
                <Label>Kind</Label>
                <Select value={kind} onValueChange={(value) => setKind(value as Kind)}>
                  <SelectTrigger ariaLabel="Definition kind">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="entity_type">Entity type</SelectItem>
                    <SelectItem value="relation_type">Relation type</SelectItem>
                    <SelectItem value="property">Property</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            {!initial ? (
              <div>
                <Label htmlFor="definition-key">Stable key</Label>
                <Input
                  id="definition-key"
                  value={key}
                  onChange={(event) => setKey(event.target.value)}
                  placeholder="personal.hardware_project"
                />
                <FieldHint>
                  Namespaced lower-case key. It never changes when the label changes.
                </FieldHint>
              </div>
            ) : (
              <div>
                <Label htmlFor="definition-key">Stable key</Label>
                <Input id="definition-key" value={key} readOnly className="font-mono" />
              </div>
            )}
            <div>
              <Label htmlFor="definition-label">Label</Label>
              <Input
                id="definition-label"
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
            </div>
            <div>
              <Label>Status</Label>
              <Select value={status} onValueChange={(value) => setStatus(value as Status)}>
                <SelectTrigger ariaLabel="Definition status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {['provisional', 'active', 'deprecated', 'retired'].map((value) => (
                    <SelectItem key={value} value={value}>
                      {value}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div>
            <Label htmlFor="definition-description">Description</Label>
            <Textarea
              id="definition-description"
              rows={3}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="definition-aliases">Aliases</Label>
            <Input
              id="definition-aliases"
              value={aliases}
              onChange={(event) => setAliases(event.target.value)}
              placeholder="company, firm"
            />
          </div>

          <div className="flex items-center justify-between border-t border-line pt-3">
            <div className="eyebrow">Semantics</div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                if (!advanced) setBodyText(JSON.stringify(buildBody(), null, 2))
                setAdvanced(!advanced)
              }}
            >
              {advanced ? 'Use guided fields' : 'Edit JSON body'}
            </Button>
          </div>

          {advanced ? (
            <div>
              <Textarea
                rows={14}
                className="font-mono text-[11.5px]"
                value={bodyText}
                onChange={(event) => setBodyText(event.target.value)}
                spellCheck={false}
              />
              <FieldHint>
                The body is validated against the definition kind. Switching back to guided fields
                preserves the known fields; JSON-only extensions remain in the stored body when
                untouched.
              </FieldHint>
            </div>
          ) : kind === 'entity_type' ? (
            <div className="space-y-3">
              <div>
                <Label>Parents</Label>
                <div className="grid max-h-36 gap-1 overflow-y-auto rounded-md border border-line p-2 sm:grid-cols-2">
                  {entityParents.map((parent) => (
                    <Checkbox
                      key={parent.key}
                      checked={parents.includes(parent.key)}
                      onCheckedChange={(checked) =>
                        setParents((current) =>
                          checked
                            ? [...new Set([...current, parent.key])]
                            : current.filter((item) => item !== parent.key),
                        )
                      }
                      label={parent.label}
                    />
                  ))}
                </div>
              </div>
              <Checkbox
                checked={abstract}
                onCheckedChange={setAbstract}
                label="Abstract type (not directly instantiated)"
              />
            </div>
          ) : kind === 'relation_type' ? (
            <div className="space-y-3">
              <div>
                <Label>Parents</Label>
                <div className="grid max-h-32 gap-1 overflow-y-auto rounded-md border border-line p-2 sm:grid-cols-2">
                  {entityParents.map((parent) => (
                    <Checkbox
                      key={parent.key}
                      checked={parents.includes(parent.key)}
                      onCheckedChange={(checked) =>
                        setParents((current) =>
                          checked
                            ? [...new Set([...current, parent.key])]
                            : current.filter((item) => item !== parent.key),
                        )
                      }
                      label={parent.label}
                    />
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <Label>Roles</Label>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      setRoles((current) => [
                        ...current,
                        {
                          id: crypto.randomUUID(),
                          key: '',
                          label: '',
                          description: '',
                          cardinality: 'one',
                          accepts: '',
                          acceptsValueKinds: '',
                          raw: {},
                        },
                      ])
                    }
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Role
                  </Button>
                </div>
                <div className="space-y-2">
                  {roles.map((role, index) => (
                    <div key={role.id} className="rounded-md border border-line p-2.5">
                      <div className="grid gap-2 sm:grid-cols-[130px_1fr_110px]">
                        <Input
                          value={role.key}
                          onChange={(event) =>
                            setRoles((current) =>
                              current.map((item, i) =>
                                i === index ? { ...item, key: event.target.value } : item,
                              ),
                            )
                          }
                          placeholder="roleKey"
                          className="font-mono text-[12px]"
                        />
                        <Input
                          value={role.label}
                          onChange={(event) =>
                            setRoles((current) =>
                              current.map((item, i) =>
                                i === index ? { ...item, label: event.target.value } : item,
                              ),
                            )
                          }
                          placeholder="Role label"
                        />
                        <Select
                          value={role.cardinality}
                          onValueChange={(value) =>
                            setRoles((current) =>
                              current.map((item, i) =>
                                i === index
                                  ? { ...item, cardinality: value as RoleDraft['cardinality'] }
                                  : item,
                              ),
                            )
                          }
                        >
                          <SelectTrigger ariaLabel="Cardinality">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="one">one</SelectItem>
                            <SelectItem value="many">many</SelectItem>
                            <SelectItem value="optional">optional</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="mt-2 grid gap-2 sm:grid-cols-2">
                        <Input
                          value={role.accepts}
                          onChange={(event) =>
                            setRoles((current) =>
                              current.map((item, i) =>
                                i === index ? { ...item, accepts: event.target.value } : item,
                              ),
                            )
                          }
                          placeholder="Accepts type keys, e.g. core.person"
                          className="font-mono text-[11.5px]"
                        />
                        <Input
                          value={role.acceptsValueKinds}
                          onChange={(event) =>
                            setRoles((current) =>
                              current.map((item, i) =>
                                i === index
                                  ? { ...item, acceptsValueKinds: event.target.value }
                                  : item,
                              ),
                            )
                          }
                          placeholder="Or value kinds, e.g. text"
                          className="font-mono text-[11.5px]"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <div className="flex flex-wrap gap-4">
                <Checkbox checked={symmetric} onCheckedChange={setSymmetric} label="Symmetric" />
                <Checkbox
                  checked={temporal}
                  onCheckedChange={setTemporal}
                  label="Carries validity"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <Label>Accepted value kinds</Label>
                <div className="grid gap-1 rounded-md border border-line p-2 sm:grid-cols-3">
                  {VALUE_KINDS.map((valueKind) => (
                    <Checkbox
                      key={valueKind}
                      checked={valueKinds.includes(valueKind)}
                      onCheckedChange={(checked) =>
                        setValueKinds((current) =>
                          checked
                            ? [...new Set([...current, valueKind])]
                            : current.filter((item) => item !== valueKind),
                        )
                      }
                      label={valueKind}
                    />
                  ))}
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label>Cardinality</Label>
                  <Select
                    value={cardinality}
                    onValueChange={(value) => setCardinality(value as 'one' | 'many')}
                  >
                    <SelectTrigger ariaLabel="Cardinality">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="one">one (conflicts visible)</SelectItem>
                      <SelectItem value="many">many</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Unit</Label>
                  <Input
                    value={unit}
                    onChange={(event) => setUnit(event.target.value)}
                    placeholder="optional, e.g. kg"
                  />
                </div>
              </div>
              <div>
                <Label>Applies to type keys</Label>
                <Input
                  value={appliesTo}
                  onChange={(event) => setAppliesTo(event.target.value)}
                  placeholder="core.project, core.idea"
                  className="font-mono text-[12px]"
                />
              </div>
              <div>
                <Label>Allowed values</Label>
                <Input
                  value={allowedValues}
                  onChange={(event) => setAllowedValues(event.target.value)}
                  placeholder="active, paused, completed"
                />
                <FieldHint>Only for text and integer properties.</FieldHint>
              </div>
            </div>
          )}

          {initial ? (
            <div>
              <Label>Revision note</Label>
              <Input
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Why this meaning changed"
              />
            </div>
          ) : null}
          {error ? <p className="text-[12px] text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2 border-t border-line pt-3">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              type="submit"
              variant="primary"
              disabled={busy || !label.trim() || (!initial && !key.trim())}
            >
              {busy ? <Spinner /> : null}
              {initial ? 'Save revision' : 'Create definition'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function OntologyPage(): React.ReactElement {
  const definitions = useDefinitions()
  const [query, setQuery] = React.useState('')
  const filtered = (definitions.data ?? []).filter(
    (definition) =>
      !query ||
      definition.label.toLowerCase().includes(query.toLowerCase()) ||
      definition.key.includes(query.toLowerCase()) ||
      definition.description.toLowerCase().includes(query.toLowerCase()),
  )
  const groups: Array<{ kind: Kind; title: string; subtitle: string }> = [
    { kind: 'entity_type', title: 'Entity types', subtitle: 'What things are' },
    { kind: 'relation_type', title: 'Relation types', subtitle: 'How things connect' },
    { kind: 'property', title: 'Properties', subtitle: 'What can be claimed' },
  ]
  return (
    <div>
      <PageHeader
        eyebrow="Ontology"
        title="A controlled, evolving vocabulary"
        description="Definitions are referable objects with stable keys and immutable semantic revisions. AI can propose, but only you approve meaning."
        actions={
          <DefinitionEditor
            trigger={
              <Button variant="primary" size="sm">
                <Plus className="h-3.5 w-3.5" />
                New definition
              </Button>
            }
            onSaved={() => void definitions.refetch()}
          />
        }
      />
      <div className="relative mb-5 max-w-sm">
        <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-faint" />
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search labels, keys, descriptions"
          className="pl-8"
        />
      </div>
      {definitions.isLoading ? (
        <div className="space-y-2">
          {[0, 1, 2, 3].map((index) => (
            <Skeleton key={index} className="h-14" />
          ))}
        </div>
      ) : (
        <div className="space-y-8">
          {groups.map((group) => {
            const items = filtered.filter((definition) => definition.kind === group.kind)
            if (!items.length) return null
            return (
              <section key={group.kind}>
                <div className="mb-2 flex items-end justify-between">
                  <div>
                    <div className="eyebrow">{group.title}</div>
                    <h2 className="display mt-0.5 text-[20px] text-ink">{group.subtitle}</h2>
                  </div>
                  <span className="text-[11px] text-faint">{items.length}</span>
                </div>
                <div className="surface divide-y divide-line overflow-hidden">
                  {items.map((definition) => (
                    <Link
                      key={definition.id}
                      to="/ontology/$id"
                      params={{ id: definition.id }}
                      className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-panel-sunken/50"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line bg-panel-sunken text-muted">
                        {group.kind === 'relation_type' ? (
                          <GitBranch className="h-4 w-4" />
                        ) : group.kind === 'property' ? (
                          <Wrench className="h-4 w-4" />
                        ) : (
                          <Layers className="h-4 w-4" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="text-[13px] font-medium text-ink group-hover:text-brass">
                            {definition.label}
                          </span>
                          <span className="font-mono text-[10px] text-faint">{definition.key}</span>
                          <StatusBadge status={definition.status} />
                        </span>
                        <span className="mt-0.5 block line-clamp-1 text-[11.5px] text-muted">
                          {definition.description}
                        </span>
                      </span>
                      <span className="shrink-0 text-right text-[10.5px] text-faint">
                        r{definition.revision} · {definition.usedBy} uses
                      </span>
                      <ArrowRight className="h-3.5 w-3.5 text-faint" />
                    </Link>
                  ))}
                </div>
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function OntologyDetailPage(): React.ReactElement {
  const { id } = useParams({ from: '/ontology/$id' })
  const detail = useObject(id)
  const definitions = useDefinitions()
  const usage = useQuery({
    queryKey: ['definition-usage', id],
    queryFn: () => api.definitionUsage(id),
  })
  const navigate = useNavigate()
  const definition = detail.data?.definition
  if (detail.isLoading) return <Skeleton className="h-64" />
  if (!definition) {
    return (
      <div className="surface">
        <EmptyState icon={<BookOpen className="h-6 w-6" />} title="Definition not found" />
      </div>
    )
  }
  const setStatus = async (status: Status) => {
    try {
      await api.setDefinitionStatus(definition.id, status, `Status changed to ${status}`)
      toast.success(`Status changed to ${status}`)
      void detail.refetch()
      void definitions.refetch()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }
  return (
    <div>
      <PageHeader
        eyebrow="Ontology"
        title={definition.label}
        description={definition.description}
        back={
          <Link to="/ontology" className="text-[11.5px] text-muted hover:text-ink">
            ← All definitions
          </Link>
        }
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void navigate({ to: '/objects/$id', params: { id: definition.id } })}
            >
              Object view
            </Button>
            <DefinitionEditor
              initial={definition}
              trigger={
                <Button variant="primary" size="sm">
                  Revise
                </Button>
              }
              onSaved={() => {
                void detail.refetch()
                void definitions.refetch()
              }}
            />
          </div>
        }
      />
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <Badge tone="outline" className="font-mono">
          {definition.key}
        </Badge>
        <StatusBadge status={definition.status} />
        <Badge tone="outline">revision {definition.revision}</Badge>
        {definition.parents.map((parent) => (
          <Badge key={parent} tone="neutral">
            {parent}
          </Badge>
        ))}
        <div className="ml-auto flex items-center gap-1.5">
          <span className="text-[10.5px] text-faint">Set status</span>
          <Select
            value={definition.status}
            onValueChange={(value) => void setStatus(value as Status)}
          >
            <SelectTrigger ariaLabel="Set status" className="h-8 w-36 text-[12px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {['provisional', 'active', 'deprecated', 'retired'].map((statusValue) => (
                <SelectItem key={statusValue} value={statusValue}>
                  {statusValue}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
        <DefinitionBody definition={definition} />
        <aside className="space-y-3">
          <div className="surface p-4">
            <div className="eyebrow">Usage</div>
            {usage.isLoading ? (
              <Spinner />
            ) : usage.data?.length ? (
              <div className="mt-2 space-y-1 text-[12px]">
                {usage.data.map((item) => (
                  <div key={item.kind} className="flex justify-between">
                    <span className="text-muted">{item.kind}</span>
                    <span className="font-mono text-ink-soft">{item.count}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-[11.5px] text-muted">
                No propositions use this definition yet.
              </p>
            )}
          </div>
          <div className="surface p-4">
            <div className="eyebrow">Compatibility</div>
            <p className="mt-2 text-[11.5px] leading-relaxed text-muted">
              Propositions pin the definition revision that interpreted them. Current queries match
              the stable definition identity; an incompatible meaning should be a new definition,
              not a silent revision.
            </p>
          </div>
        </aside>
      </div>
    </div>
  )
}
