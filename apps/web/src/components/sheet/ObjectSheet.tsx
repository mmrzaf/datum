import type {
  ObjectDetail,
  ObjectRef,
  PropertyClaimView,
  RelationAppearanceView,
} from '@datum/contracts'
import { formatMoneyExact } from '@datum/kernel'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import {
  ArrowUpRight,
  Banknote,
  CalendarClock,
  FileText,
  ListTodo,
  MessageCircle,
  MessageSquarePlus,
  Network,
  X,
} from 'lucide-react'
import * as React from 'react'
import { connectionWords } from '../../lib/connection-words'
import { useDossier, useObject, useOwnerLabel, usePossibleConnections } from '../../lib/hooks'
import { ObjectLink, useShell } from '../../lib/shell'
import { cn, formatBytes, formatDate, relativeTime } from '../../lib/utils'
import { ObjectChip, ObjectIcon, ValueView } from '../knowledge'
import { Badge, Button, Spinner } from '../ui'
import { PossibleConnectionCard } from '../understanding/PossibleConnectionCard'

function SheetSection({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}): React.ReactElement {
  return (
    <section className="py-4">
      <h3 className="section-title mb-2.5">{title}</h3>
      {children}
    </section>
  )
}

function dueLabel(date: string | null, overdue: boolean): React.ReactElement | null {
  if (!date) return null
  return (
    <span className={cn('shrink-0 text-xs', overdue ? 'font-medium text-danger' : 'text-muted')}>
      {overdue ? 'Overdue · ' : ''}
      {formatDate(date)}
    </span>
  )
}

/** What is still to be done or paid between someone and others, and the ids of all of it. */
function useOpenItems(id: string) {
  const { data } = useDossier(id)
  const commitments = (data?.commitments ?? []).filter((row) => row.status === 'open')
  const tasks = (data?.tasks ?? []).filter((row) => row.status === 'open')
  const money = (data?.obligations ?? []).filter((row) => row.status === 'open')
  return {
    commitments,
    tasks,
    money,
    open: new Set([
      ...commitments.map((row) => row.commitmentId),
      ...money.map((row) => row.obligationId),
    ]),
  }
}

/** Who does it, unless this is their page: "You promised", "Lena owes you". */
function who(name: string, own: boolean, you: string, they: string): string {
  if (name === 'You') return `You ${you}`
  return own ? they.charAt(0).toUpperCase() + they.slice(1) : `${name} ${they}`
}

function OpenItems({ id }: { id: string }): React.ReactElement | null {
  const { commitments, tasks, money } = useOpenItems(id)
  const nameOf = useOwnerLabel()
  const named = (side: { id?: string; label: string }) =>
    nameOf({ id: side.id ?? '', label: side.label })
  if (!commitments.length && !tasks.length && !money.length) return null
  return (
    <SheetSection title="Open">
      <ul className="space-y-1.5">
        {commitments.map((row) => (
          <li key={row.commitmentId} className="flex items-baseline gap-2.5 text-sm">
            <CalendarClock className="h-3.5 w-3.5 shrink-0 translate-y-0.5 text-faint" />
            <span className="min-w-0 flex-1 text-ink-soft">
              <span className="text-muted">
                {who(named(row.committer), row.committer.id === id, 'promised', 'promised')}:
              </span>{' '}
              {row.action ?? row.label}
            </span>
            {dueLabel(row.dueDate, row.overdue)}
          </li>
        ))}
        {tasks.map((row) => (
          <li key={row.taskId} className="flex items-baseline gap-2.5 text-sm">
            <ListTodo className="h-3.5 w-3.5 shrink-0 translate-y-0.5 text-faint" />
            <span className="min-w-0 flex-1 text-ink-soft">{row.label}</span>
            {dueLabel(row.dueDate, row.overdue)}
          </li>
        ))}
        {money.map((row) => (
          <li key={row.obligationId} className="flex items-baseline gap-2.5 text-sm">
            <Banknote className="h-3.5 w-3.5 shrink-0 translate-y-0.5 text-faint" />
            <span className="min-w-0 flex-1 text-ink-soft">
              <span className="text-muted">
                {who(named(row.debtor), row.debtor.id === id, 'owe', 'owes')}
              </span>{' '}
              {row.balance ? formatMoneyExact(row.balance, row.currency) : 'an unknown amount'}
            </span>
            {dueLabel(row.dueDate, false)}
          </li>
        ))}
      </ul>
    </SheetSection>
  )
}

function Facts({ properties }: { properties: PropertyClaimView[] }): React.ReactElement | null {
  const [all, setAll] = React.useState(false)
  const rows = properties.filter(
    (property) => property.status === 'accepted' && property.propertyKey !== 'core.description',
  )
  if (!rows.length) return null
  const shown = all ? rows : rows.slice(0, 6)
  return (
    <SheetSection title="Details">
      <dl className="space-y-1.5">
        {shown.map((property) => (
          <div key={property.assertionId} className="grid grid-cols-[9rem_1fr] gap-3 text-sm">
            {/* Each fact opens its own page: where it came from, its history, and Revise. A
                reference value is already a link to what it names, so its label opens the fact. */}
            <dt className="text-muted">
              {property.value.kind === 'reference' ? (
                <FactLink id={property.assertionId}>{property.propertyLabel}</FactLink>
              ) : (
                property.propertyLabel
              )}
            </dt>
            <dd className="min-w-0 text-ink">
              {property.assertedBy ? (
                <span className="text-muted">{property.assertedBy.label} says </span>
              ) : null}
              {property.value.kind === 'reference' ? (
                <ValueView value={property.value} />
              ) : (
                <FactLink id={property.assertionId}>
                  <ValueView value={property.value} />
                </FactLink>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {rows.length > 6 ? (
        <button
          type="button"
          onClick={() => setAll((value) => !value)}
          className="mt-2 text-xs text-accent hover:underline"
        >
          {all ? 'Show fewer' : `Show all ${rows.length}`}
        </button>
      ) : null}
    </SheetSection>
  )
}

function FactLink({ id, children }: { id: string; children: React.ReactNode }): React.ReactElement {
  return (
    <Link to="/objects/$id" params={{ id }} className="hover:text-accent hover:underline">
      {children}
    </Link>
  )
}

function Connections({
  selfId,
  relations,
}: {
  selfId: string
  relations: RelationAppearanceView[]
}): React.ReactElement | null {
  const nameOf = useOwnerLabel()
  const { open } = useOpenItems(selfId)
  // What is still open has its place above, with the day it is due.
  const rows = relations.filter(
    (relation) => relation.status === 'accepted' && !open.has(relation.relationId),
  )
  const groups = new Map<string, Map<string, ObjectRef>>()
  // What was promised or owed says more than who takes part in it.
  const told = new Map<string, RelationAppearanceView[]>()
  for (const relation of rows) {
    // Someone else's say-so is grouped apart and named, so it never reads as the owner's.
    const { title, others } = connectionWords(relation, selfId, nameOf)
    const label = relation.assertedBy ? `${title} · ${relation.assertedBy} says` : title
    const members = groups.get(label) ?? new Map<string, ObjectRef>()
    if (relation.about) told.set(label, [...(told.get(label) ?? []), relation])
    for (const role of others) {
      if (role.object && role.object.id !== selfId) members.set(role.object.id, role.object)
    }
    groups.set(label, members)
  }
  if (!groups.size) return null
  return (
    <SheetSection title="Connections">
      <ul className="space-y-3">
        {[...groups.entries()].map(([label, members]) => (
          <li key={label}>
            <div className="text-xs text-muted">{label}</div>
            <div className={cn('flex flex-wrap gap-1.5', members.size > 0 && 'mt-1.5')}>
              {[...members.values()].slice(0, 12).map((object) => (
                <ObjectChip key={object.id} object={object} />
              ))}
              {members.size > 12 ? (
                <span className="self-center text-xs text-muted">+{members.size - 12} more</span>
              ) : null}
            </div>
            {told.get(label)?.map((relation) => (
              <ObjectLink
                key={relation.relationId}
                id={relation.relationId}
                className="mt-1.5 block text-sm text-ink-soft hover:text-accent"
              >
                {relation.about}
              </ObjectLink>
            ))}
          </li>
        ))}
      </ul>
    </SheetSection>
  )
}

/** What Datum worked out about this, kept apart from the connections the owner holds. */
function PossibleConnections({ id }: { id: string }): React.ReactElement | null {
  const possible = usePossibleConnections(id)
  const items = possible.data?.items ?? []
  if (!items.length) return null
  return (
    <SheetSection title="Possible connections">
      <div className="space-y-2">
        {items.map((connection) => (
          <PossibleConnectionCard key={connection.id} connection={connection} compact />
        ))}
      </div>
    </SheetSection>
  )
}

function Mentions({ id }: { id: string }): React.ReactElement | null {
  const dossier = useDossier(id)
  const sources = dossier.data?.recentSources ?? []
  if (!sources.length) return null
  return (
    <SheetSection title="Mentioned in">
      <ul className="space-y-2.5">
        {sources.slice(0, 5).map((source) => (
          <li key={source.id}>
            <ObjectLink id={source.id} className="block rounded-md hover:bg-panel-sunken">
              <span className="text-xs text-muted">{relativeTime(source.createdAt)}</span>
              <span className="line-clamp-2 text-sm text-ink-soft">{source.excerpt}</span>
            </ObjectLink>
          </li>
        ))}
      </ul>
    </SheetSection>
  )
}

function Body({ detail }: { detail: ObjectDetail }): React.ReactElement {
  const { object } = detail
  if (object.kind === 'source' && detail.source) {
    const attempt = detail.source.attempts[0]
    return (
      <>
        <section className="py-4">
          <p className="whitespace-pre-wrap text-base leading-relaxed text-ink">
            {detail.source.content.length > 4000
              ? `${detail.source.content.slice(0, 4000)}…`
              : detail.source.content}
          </p>
          <p className="mt-3 text-xs text-muted">
            Saved {relativeTime(detail.source.recordedAt)}
            {attempt?.status === 'failed' ? ' · could not be read' : ''}
          </p>
        </section>
        {detail.source.attachments.length ? (
          <SheetSection title="Attachments">
            <ul className="space-y-1">
              {detail.source.attachments.map((attachment) => (
                <li key={attachment.id}>
                  <a
                    href={`/api/artifacts/${attachment.id}`}
                    className="flex items-center gap-2 rounded-md px-1 py-1 text-sm text-ink-soft hover:bg-panel-sunken hover:text-ink"
                  >
                    <FileText className="h-4 w-4 shrink-0 text-faint" />
                    <span className="min-w-0 flex-1 truncate">{attachment.filename}</span>
                    <span className="text-xs text-muted">{formatBytes(attachment.size)}</span>
                  </a>
                </li>
              ))}
            </ul>
          </SheetSection>
        ) : null}
        {detail.source.proposal?.status === 'pending' ? (
          <section className="py-4">
            <Link
              to="/inbox"
              search={{ proposal: detail.source.proposal.id }}
              className="inline-flex items-center gap-1.5 text-sm text-accent hover:underline"
            >
              Review what was found
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </section>
        ) : null}
        <Connections selfId={object.id} relations={detail.relations} />
      </>
    )
  }
  if (object.kind === 'definition' && detail.definition) {
    return (
      <section className="py-4">
        <p className="text-base leading-relaxed text-ink-soft">{detail.definition.description}</p>
        <p className="mt-3 font-mono text-xs text-muted">{detail.definition.key}</p>
      </section>
    )
  }
  if (object.kind === 'entity') {
    return (
      <>
        {detail.entity?.description ? (
          <section className="py-4">
            <p className="text-base leading-relaxed text-ink-soft">{detail.entity.description}</p>
          </section>
        ) : null}
        <OpenItems id={object.id} />
        <Facts properties={detail.properties} />
        <Connections selfId={object.id} relations={detail.relations} />
        <PossibleConnections id={object.id} />
        <Mentions id={object.id} />
      </>
    )
  }
  return (
    <>
      <Facts properties={detail.properties} />
      <Connections selfId={object.id} relations={detail.relations} />
    </>
  )
}

function SheetContent({ id, onClose }: { id: string; onClose: () => void }): React.ReactElement {
  const detail = useObject(id)
  const shell = useShell()
  const data = detail.data
  const fullPage =
    data?.object.kind === 'definition'
      ? { to: '/ontology/$id' as const, params: { id } }
      : { to: '/objects/$id' as const, params: { id } }

  return (
    <>
      <header className="flex items-start gap-3 border-b border-line px-5 py-4">
        <span className="mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
          <ObjectIcon typeKeys={data?.object.typeKeys ?? []} kind={data?.object.kind ?? ''} />
        </span>
        <div className="min-w-0 flex-1">
          <DialogPrimitive.Title className="text-xl font-semibold leading-tight text-ink">
            {data ? data.object.label : 'Loading'}
          </DialogPrimitive.Title>
          <DialogPrimitive.Description className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-muted">
            {data?.object.typeLabels.length ? (
              data.object.typeLabels.slice(0, 3).map((label) => (
                <Badge key={label} tone="neutral">
                  {label}
                </Badge>
              ))
            ) : data ? (
              <span>{data.object.subtitle}</span>
            ) : null}
          </DialogPrimitive.Description>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Link
            {...fullPage}
            className="rounded-md p-2 text-muted transition-colors hover:bg-panel-sunken hover:text-ink"
            aria-label="Open full page"
            title="Open full page"
          >
            <ArrowUpRight className="h-4 w-4" />
          </Link>
          <DialogPrimitive.Close
            onClick={onClose}
            className="rounded-md p-2 text-muted transition-colors hover:bg-panel-sunken hover:text-ink"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </DialogPrimitive.Close>
        </div>
      </header>
      <div className="flex-1 divide-y divide-line overflow-y-auto px-5">
        {detail.isLoading ? (
          <div className="flex justify-center py-16">
            <Spinner className="h-5 w-5" />
          </div>
        ) : detail.isError || !data ? (
          <p className="py-10 text-center text-sm text-muted">
            This could not be opened: {detail.error?.message ?? 'not found'}
          </p>
        ) : (
          <Body detail={data} />
        )}
      </div>
      {data && data.object.kind === 'entity' ? (
        <footer className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              shell.openCapture({ context: { id: data.object.id, label: data.object.label } })
            }
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
            Add a note
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              onClose()
              shell.talk({ about: { id: data.object.id, label: data.object.label } })
            }}
          >
            <MessageCircle className="h-3.5 w-3.5" />
            Talk about it
          </Button>
          <Link
            to="/explore"
            search={{ view: 'graph', focus: data.object.id }}
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-sm text-ink-soft transition-colors hover:bg-panel-sunken hover:text-ink"
          >
            <Network className="h-3.5 w-3.5" />
            Graph
          </Link>
        </footer>
      ) : data?.object.kind === 'source' ? (
        <footer className="flex items-center gap-2 border-t border-line px-5 py-3">
          <Link
            {...fullPage}
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-sm text-ink-soft hover:bg-panel-sunken"
          >
            <FileText className="h-3.5 w-3.5" />
            Full text and history
          </Link>
        </footer>
      ) : null}
    </>
  )
}

export function ObjectSheet(): React.ReactElement {
  const { o } = useSearch({ strict: false }) as { o?: string }
  const navigate = useNavigate()
  const contentRef = React.useRef<HTMLDivElement>(null)
  const close = React.useCallback(() => {
    void navigate({
      to: '.',
      resetScroll: false,
      search: (previous: Record<string, unknown>) => ({ ...previous, o: undefined }),
    })
  }, [navigate])
  return (
    <DialogPrimitive.Root open={!!o} onOpenChange={(open) => !open && close()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/20 data-[state=open]:animate-[fade-in_140ms_ease-out]" />
        <DialogPrimitive.Content
          ref={contentRef}
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            contentRef.current?.focus()
          }}
          tabIndex={-1}
          className="fixed inset-y-0 right-0 z-50 flex w-full flex-col focus:outline-none border-l border-line bg-panel shadow-lg outline-none data-[state=open]:animate-[sheet-in_180ms_cubic-bezier(0.2,0.7,0.2,1)] sm:w-[30rem]"
        >
          {o ? <SheetContent id={o} onClose={close} /> : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
