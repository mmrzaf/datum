import type { ObjectRef } from '@datum/contracts'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { ArrowRight, BookOpen, GitBranch, Library, Plus, Search } from 'lucide-react'
import * as React from 'react'
import { ObjectChip, ObjectIcon, TypeBadge } from '../components/knowledge'
import {
  Button,
  Dialog,
  DialogContent,
  DialogTrigger,
  EmptyState,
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
} from '../components/ui'
import { api, invalidateKnowledge } from '../lib/api'
import { useBrowse, useDefinitions } from '../lib/hooks'
import { newIdempotencyKey } from '../lib/utils'

function CreateEntityDialog({
  types,
}: {
  types: Array<{ key: string; label: string }>
}): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const [label, setLabel] = React.useState('')
  const [typeKey, setTypeKey] = React.useState('')
  const [aliases, setAliases] = React.useState('')
  const [description, setDescription] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const navigate = useNavigate()
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    setBusy(true)
    try {
      const outcome = await api.commands({
        idempotencyKey: newIdempotencyKey(),
        commands: [
          {
            kind: 'createEntity',
            label: label.trim(),
            typeKeys: typeKey ? [typeKey] : [],
            aliases: aliases
              .split(',')
              .map((alias) => alias.trim())
              .filter(Boolean),
            ...(description.trim() ? { description: description.trim() } : {}),
          },
        ],
      })
      const entity = outcome.affectedObjects.find((object) => object.kind === 'entity')
      invalidateKnowledge()
      setOpen(false)
      setLabel('')
      setAliases('')
      setDescription('')
      if (entity) void navigate({ to: '/objects/$id', params: { id: entity.id } })
    } catch (mutationError) {
      setError(mutationError instanceof Error ? mutationError.message : String(mutationError))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="primary" size="sm">
          <Plus className="h-3.5 w-3.5" />
          New entity
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Create an entity"
        description="A stable identity with an optional type. You can add claims and relations afterwards."
      >
        <form className="space-y-4" onSubmit={submit}>
          <div>
            <Label htmlFor="new-entity-label">Label</Label>
            <Input
              id="new-entity-label"
              autoFocus
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder="Daniel Fischer"
              required
            />
          </div>
          <div>
            <Label htmlFor="new-entity-type">Type</Label>
            <Select value={typeKey} onValueChange={setTypeKey}>
              <SelectTrigger ariaLabel="Entity type">
                <SelectValue placeholder="Unclassified" />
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
          <div>
            <Label htmlFor="new-entity-aliases">Aliases (comma separated)</Label>
            <Input
              id="new-entity-aliases"
              value={aliases}
              onChange={(event) => setAliases(event.target.value)}
              placeholder="Dan, Danny"
            />
          </div>
          <div>
            <Label htmlFor="new-entity-description">Description (optional)</Label>
            <Input
              id="new-entity-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>
          {error ? <p className="text-[12px] text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={busy || !label.trim()}>
              {busy ? <Spinner /> : null}
              Create entity
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function BrowsePage(): React.ReactElement {
  const browse = useBrowse()
  const [filter, setFilter] = React.useState('')
  const entityTypes = (browse.data?.types ?? [])
    .filter((type) => type.kind === 'entity_type')
    .filter(
      (type) =>
        !filter ||
        type.label.toLowerCase().includes(filter.toLowerCase()) ||
        type.key.includes(filter.toLowerCase()),
    )
  const relationTypes = (browse.data?.types ?? [])
    .filter((type) => type.kind === 'relation_type')
    .filter(
      (type) =>
        !filter ||
        type.label.toLowerCase().includes(filter.toLowerCase()) ||
        type.key.includes(filter.toLowerCase()),
    )

  return (
    <div>
      <PageHeader
        eyebrow="Types"
        title="The shape of your world"
        back={
          <Link to="/explore" className="text-[11.5px] text-muted hover:text-ink">
            ← Explore
          </Link>
        }
        description="Types are runtime definitions, not hard-coded modules. Counts reflect accepted classifications and existing relations."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-faint" />
              <Input
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder="Filter types"
                aria-label="Filter ontology types"
                className="w-48 pl-8"
              />
            </div>
            <CreateEntityDialog
              types={entityTypes.map((type) => ({ key: type.key, label: type.label }))}
            />
          </div>
        }
      />

      <dl className="mb-8 flex flex-wrap gap-x-10 gap-y-3 border-y border-line py-3">
        {[
          { label: 'Entities', value: browse.data?.totals.entities },
          { label: 'Relations', value: browse.data?.totals.relations },
          { label: 'Claims', value: browse.data?.totals.assertions },
          { label: 'Captures', value: browse.data?.totals.sources },
          { label: 'Definitions', value: browse.data?.totals.definitions },
        ].map((item) => (
          <div key={item.label} className="flex items-baseline gap-2">
            <dt className="text-[10.5px] uppercase tracking-[0.12em] text-faint">{item.label}</dt>
            <dd className="font-mono text-[12px] text-ink-soft">{item.value ?? '—'}</dd>
          </div>
        ))}
      </dl>

      {browse.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((index) => (
            <Skeleton key={index} className="h-28" />
          ))}
        </div>
      ) : browse.isError ? (
        <div className="surface p-5">
          <div className="eyebrow">Browse</div>
          <h2 className="display mt-1 text-[19px] text-ink">The ontology could not be loaded</h2>
          <p className="mt-2 text-[12.5px] text-muted">{browse.error.message}</p>
          <Button className="mt-4" onClick={() => void browse.refetch()}>
            Retry
          </Button>
        </div>
      ) : (
        <>
          <section className="mb-9">
            <div className="mb-3 flex items-end justify-between">
              <div>
                <div className="eyebrow">Entity types</div>
                <h2 className="display mt-1 text-[21px] text-ink">What things are</h2>
              </div>
              <span className="text-[11px] text-faint">{entityTypes.length} types</span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {entityTypes.map((type) => (
                <Link
                  key={type.id}
                  to="/browse/$type"
                  params={{ type: type.key }}
                  className="surface group flex flex-col justify-between p-4 transition-colors hover:border-line-strong"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <span className="flex h-8 w-8 items-center justify-center rounded-md border border-line bg-panel-sunken text-muted">
                        <ObjectIcon typeKeys={[type.key]} className="h-4 w-4" />
                      </span>
                      <span className="font-mono text-[12px] text-faint">{type.count}</span>
                    </div>
                    <h3 className="mt-3 text-[13.5px] font-medium text-ink group-hover:text-brass">
                      {type.label}
                    </h3>
                    <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-muted">
                      {type.description}
                    </p>
                  </div>
                </Link>
              ))}
            </div>
          </section>

          <section className="mb-9">
            <div className="mb-3 flex items-end justify-between">
              <div>
                <div className="eyebrow">Relation types</div>
                <h2 className="display mt-1 text-[21px] text-ink">How things connect</h2>
              </div>
              <span className="text-[11px] text-faint">{relationTypes.length} types</span>
            </div>
            <div className="surface divide-y divide-line overflow-hidden">
              {relationTypes.map((type) => (
                <Link
                  key={type.id}
                  to="/browse/$type"
                  params={{ type: type.key }}
                  className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-panel-sunken/50"
                >
                  <GitBranch className="h-4 w-4 text-faint" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-ink group-hover:text-brass">
                      {type.label}
                    </div>
                    <div className="truncate text-[11.5px] text-muted">{type.description}</div>
                  </div>
                  <span className="font-mono text-[12px] text-faint">{type.count}</span>
                  <ArrowRight className="h-3.5 w-3.5 text-faint" />
                </Link>
              ))}
            </div>
          </section>

          <div className="grid gap-3 sm:grid-cols-2">
            <Link
              to="/review"
              search={{ tab: 'unresolved' }}
              className="surface flex items-center gap-3 p-4 transition-colors hover:border-line-strong"
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-md bg-warning-soft text-warning">
                <Library className="h-4 w-4" />
              </span>
              <div>
                <div className="text-[13px] font-medium text-ink">
                  {browse.data?.uncategorizedEntities ?? 0} unclassified entities
                </div>
                <div className="text-[11.5px] text-muted">
                  Resolve or classify them in the review centre.
                </div>
              </div>
            </Link>
            <Link
              to="/ontology"
              className="surface flex items-center gap-3 p-4 transition-colors hover:border-line-strong"
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-md bg-accent-soft text-accent">
                <BookOpen className="h-4 w-4" />
              </span>
              <div>
                <div className="text-[13px] font-medium text-ink">Ontology</div>
                <div className="text-[11.5px] text-muted">
                  Inspect roles, properties and revisions.
                </div>
              </div>
            </Link>
          </div>
        </>
      )}
    </div>
  )
}

export function BrowseTypePage(): React.ReactElement {
  const params = useParams({ from: '/browse/$type' })
  const navigate = useNavigate()
  const definitions = useDefinitions()
  const definition = definitions.data?.find((item) => item.key === params.type)
  const isRelation = definition?.kind === 'relation_type'
  const query = useQuery({
    queryKey: ['browse-type', params.type],
    queryFn: () =>
      api.query({
        version: 1,
        patterns: isRelation
          ? [
              {
                kind: 'relation',
                bind: 'item',
                type: params.type,
                includeSubtypes: true,
                roles: {},
              },
            ]
          : [{ kind: 'entity', bind: 'item', types: [params.type], includeSubtypes: true }],
        select: [
          { kind: 'object', term: { kind: 'var', name: 'item' }, as: 'item' },
          { kind: 'label', term: { kind: 'var', name: 'item' }, as: 'name' },
          { kind: 'types', term: { kind: 'var', name: 'item' }, as: 'types' },
        ],
        orderBy: [{ by: 'name', direction: 'asc' }],
        limit: 200,
      }),
    enabled: !!definition,
  })

  return (
    <div>
      <PageHeader
        eyebrow="Browse"
        title={definition?.label ?? params.type}
        description={definition?.description}
        back={
          <Link to="/browse" className="text-[11.5px] text-muted hover:text-ink">
            ← All types
          </Link>
        }
        actions={
          definition ? (
            <Button
              variant="secondary"
              onClick={() => void navigate({ to: '/ontology/$id', params: { id: definition.id } })}
            >
              Inspect definition
            </Button>
          ) : null
        }
      />
      {query.isLoading || definitions.isLoading ? (
        <div className="space-y-2">
          {[0, 1, 2, 3].map((index) => (
            <Skeleton key={index} className="h-12" />
          ))}
        </div>
      ) : query.data?.data.length ? (
        <div className="surface divide-y divide-line overflow-hidden">
          {query.data.data.map((row) => {
            const object = row.item as ObjectRef
            return (
              <div
                key={object.id}
                className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-panel-sunken/50"
              >
                <ObjectChip object={object} />
                <span className="ml-auto flex items-center gap-2">
                  {object.typeKeys?.slice(0, 2).map((key) => (
                    <TypeBadge key={key} typeKey={key} />
                  ))}
                  <Link
                    to="/objects/$id"
                    params={{ id: object.id }}
                    aria-label={`Open ${object.label}`}
                  >
                    <ArrowRight className="h-3.5 w-3.5 text-faint" />
                  </Link>
                </span>
              </div>
            )
          })}
        </div>
      ) : (
        <div className="surface">
          <EmptyState
            icon={<Library className="h-6 w-6" />}
            title="Nothing here yet"
            description="Accepted records of this type will appear here. Capture something, or inspect the definition to see what it expects."
          />
        </div>
      )}
    </div>
  )
}
