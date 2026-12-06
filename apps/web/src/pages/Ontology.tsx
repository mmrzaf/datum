import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { ArrowRight, BookOpen, GitBranch, Layers, Plus, Search, Wrench } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { StatusBadge } from '../components/knowledge'
import { DefinitionBody } from '../components/object/Bodies'
import { DefinitionEditor, type Kind, type Status } from '../components/ontology/DefinitionEditor'
import {
  Badge,
  Button,
  EmptyState,
  Input,
  PageHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Spinner,
} from '../components/ui'
import { api } from '../lib/api'
import { useDefinitions, useObject } from '../lib/hooks'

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
    {
      kind: 'entity_type',
      title: 'Kinds of things',
      subtitle: 'People, projects, places and so on',
    },
    { kind: 'relation_type', title: 'Kinds of connections', subtitle: 'How things relate' },
    { kind: 'property', title: 'Details', subtitle: 'What you can record about a thing' },
  ]
  return (
    <div>
      <PageHeader
        title="Types"
        description="The kinds of things, connections and details Datum knows about. The model can suggest new ones; only you approve them."
        actions={
          <DefinitionEditor
            trigger={
              <Button variant="primary" size="sm">
                <Plus className="h-3.5 w-3.5" />
                New type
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
          placeholder="Search types"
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
                    <h2 className="text-lg font-semibold text-ink">{group.title}</h2>
                    <p className="text-sm text-muted">{group.subtitle}</p>
                  </div>
                  <span className="text-xs text-faint">{items.length}</span>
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
                          <span className="text-sm font-medium text-ink group-hover:text-accent">
                            {definition.label}
                          </span>
                          {definition.status !== 'active' ? (
                            <StatusBadge status={definition.status} />
                          ) : null}
                        </span>
                        <span className="mt-0.5 line-clamp-1 text-xs text-muted">
                          {definition.description}
                        </span>
                      </span>
                      <span className="shrink-0 text-right text-xs text-faint">
                        {definition.usedBy > 0
                          ? `Used ${definition.usedBy} ${definition.usedBy === 1 ? 'time' : 'times'}`
                          : 'Not used yet'}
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
        <EmptyState icon={<BookOpen className="h-6 w-6" />} title="Type not found" />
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
        title={definition.label}
        description={definition.description}
        back={
          <Link to="/ontology" className="text-xs text-muted hover:text-ink">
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
        <StatusBadge status={definition.status} />
        {definition.parents.map((parent) => (
          <Badge key={parent} tone="neutral">
            {parent.split('.').pop()?.replace(/_/g, ' ')}
          </Badge>
        ))}
        <span className="font-mono text-xs text-faint">
          {definition.key} · revision {definition.revision}
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          <span className="text-xs text-faint">Set status</span>
          <Select
            value={definition.status}
            onValueChange={(value) => void setStatus(value as Status)}
          >
            <SelectTrigger ariaLabel="Set status" className="h-8 w-36 text-sm">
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
            <div className="section-title">Usage</div>
            {usage.isLoading ? (
              <Spinner />
            ) : usage.data?.length ? (
              <div className="mt-2 space-y-1 text-sm">
                {usage.data.map((item) => (
                  <div key={item.kind} className="flex justify-between">
                    <span className="text-muted">{item.kind}</span>
                    <span className="font-mono text-ink-soft">{item.count}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-xs text-muted">Nothing uses this type yet.</p>
            )}
          </div>
          <div className="surface p-4">
            <div className="section-title">Compatibility</div>
            <p className="mt-2 text-xs leading-relaxed text-muted">
              Each saved fact remembers which version of this type read it. Editing the type changes
              how new facts are read. If the meaning changes completely, make a new type instead.
            </p>
          </div>
        </aside>
      </div>
    </div>
  )
}
