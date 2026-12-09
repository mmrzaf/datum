import { Link, useNavigate, useParams } from '@tanstack/react-router'
import {
  ArrowLeft,
  BookOpen,
  GitBranch,
  MoreHorizontal,
  PencilLine,
  PenLine,
  Sparkles,
} from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { Composer } from '../components/capture/Composer'
import { DossierPanel } from '../components/DossierPanel'
import {
  AssertionList,
  EvidenceList,
  ObjectIcon,
  PropertyList,
  RelationCard,
  SectionHeading,
  TypeBadge,
  ValueView,
} from '../components/knowledge'
import { AddClaimDialog } from '../components/object/AddClaimDialog'
import { AssertionActions } from '../components/object/AssertionActions'
import { DefinitionBody, SourceBody } from '../components/object/Bodies'
import { CompleteDialog, PaymentDialog } from '../components/object/CommitmentDialogs'
import { DeleteDialog, MergeDialog, SplitDialog } from '../components/object/ManageDialogs'
import { AddRelationDialog, ReviseRelationDialog } from '../components/object/RelationDialogs'
import { ProvenanceDialog } from '../components/ProvenanceDialog'
import {
  Badge,
  Button,
  DropdownItem,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  EmptyState,
  Skeleton,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../components/ui'
import { api, invalidateObject } from '../lib/api'
import { useFinance, useInterpretSource, useObject, useOwnerLabel, useStatus } from '../lib/hooks'
import { formatDate, formatDateTime, kindLabel } from '../lib/utils'

export function ObjectPage(): React.ReactElement {
  const nameOf = useOwnerLabel()
  const { id } = useParams({ from: '/objects/$id' })
  const detail = useObject(id)
  const status = useStatus()
  const interpret = useInterpretSource()
  const finance = useFinance()
  const navigate = useNavigate()
  const [adding, setAdding] = React.useState(false)
  const [tab, setTab] = React.useState('overview')
  const [contextThread, setContextThread] = React.useState<string | null>(null)
  const [whyId, setWhyId] = React.useState<string | null>(null)
  const markedOpen = React.useRef<string | null>(null)

  React.useEffect(() => {
    const source = detail.data?.object
    if (source?.kind !== 'source' || markedOpen.current === source.id) return
    markedOpen.current = source.id
    void api.markSourceOpened(source.id).catch(() => {
      // Reading state is optional; a failure must never interrupt the source.
    })
  }, [detail.data])

  if (detail.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-1/3" />
        <Skeleton className="h-36" />
        <Skeleton className="h-56" />
      </div>
    )
  }
  if (detail.isError || !detail.data) {
    return (
      <div className="surface">
        <EmptyState
          icon={<BookOpen className="h-6 w-6" />}
          title="Not found"
          description={detail.error?.message ?? 'It may have been deleted.'}
          action={
            <Link to="/explore" className="text-sm text-accent hover:underline">
              Explore →
            </Link>
          }
        />
      </div>
    )
  }
  const data = detail.data
  const object = data.object
  const isEntity = object.kind === 'entity'
  const isDefinition = object.kind === 'definition'
  const isSource = object.kind === 'source'
  const isAssertion = object.kind === 'assertion'
  const relationTypeKey = data.relation?.typeKey
  const isObligation =
    object.typeKeys.includes('core.obligation') || relationTypeKey === 'core.obligation'
  const isCompletable =
    object.typeKeys.includes('core.task') ||
    object.typeKeys.includes('core.commitment') ||
    relationTypeKey === 'core.commitment'
  const obligation = finance.data?.rows.find((row) => row.obligationId === object.id)
  const visibleProperties = data.properties.filter(
    (claim) =>
      !(
        data.entity?.description &&
        claim.propertyKey === 'core.description' &&
        claim.value.kind === 'text' &&
        claim.value.value.trim() === data.entity.description.trim()
      ),
  )
  const relationGroups = new Map<string, typeof data.relations>()
  for (const relation of data.relations) {
    const list = relationGroups.get(relation.typeLabel) ?? []
    list.push(relation)
    relationGroups.set(relation.typeLabel, list)
  }
  const canInterpret = isSource && status.data?.ai.extractionAvailable

  return (
    <div>
      <div className="mb-3">
        <button
          type="button"
          onClick={() => window.history.back()}
          className="inline-flex items-center gap-1 text-xs text-muted hover:text-ink"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back
        </button>
      </div>
      <header className="mb-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-line bg-panel-sunken text-accent">
              <ObjectIcon typeKeys={object.typeKeys} kind={object.kind} className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                {object.typeKeys.map((key, index) => (
                  <TypeBadge
                    key={key}
                    typeKey={key}
                    {...(object.typeLabels[index] ? { label: object.typeLabels[index] } : {})}
                  />
                ))}
                {!object.typeKeys.length ? (
                  <Badge tone="outline">{kindLabel(object.kind)}</Badge>
                ) : null}
                {data.entity?.aliases.slice(1).map((alias) => (
                  <Badge key={alias.label} tone="outline">
                    {alias.label}
                  </Badge>
                ))}
              </div>
              <h1 className="mt-2 break-words text-3xl leading-tight text-ink">{object.label}</h1>
              <p className="mt-1 text-xs text-faint">
                {object.kind === 'entity' ? '' : `${kindLabel(object.kind)} · `}
                {data.entity?.noted
                  ? notedLine(data.entity.noted)
                  : `Added ${formatDate(object.createdAt)}`}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => setAdding((value) => !value)}>
              <PenLine className="h-3.5 w-3.5" />
              Add a note
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                void navigate({
                  to: '/',
                  search: { ask: `What do I know about ${object.label}?` },
                })
              }
            >
              <Sparkles className="h-3.5 w-3.5" />
              Ask
            </Button>
            {isEntity || object.kind === 'relation' ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  void navigate({ to: '/explore', search: { view: 'graph', focus: object.id } })
                }
              >
                <GitBranch className="h-3.5 w-3.5" />
                Graph
              </Button>
            ) : null}
            {isSource && canInterpret ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={interpret.isPending}
                onClick={() =>
                  interpret.mutate(object.id, {
                    onSuccess: () => toast.success('Reading started'),
                    onError: (error) => toast.error(error.message),
                  })
                }
              >
                {interpret.isPending ? <Spinner /> : <Sparkles className="h-3.5 w-3.5" />}
                Interpret
              </Button>
            ) : null}
            {isDefinition ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void navigate({ to: '/ontology/$id', params: { id: object.id } })}
              >
                <PencilLine className="h-3.5 w-3.5" />
                Edit type
              </Button>
            ) : isAssertion && data.assertion ? (
              <AssertionActions
                assertion={{
                  id: object.id,
                  revision: data.assertion.revision,
                  status: data.assertion.revisions[0]?.status ?? 'accepted',
                  modality: data.assertion.revisions[0]?.modality ?? 'actual',
                  validity: data.assertion.revisions[0]?.validity ?? { kind: 'unknown' },
                  ...(data.assertion.assertedBy ? { assertedBy: data.assertion.assertedBy } : {}),
                  ...(data.assertion.agreedAs ? { agreedAs: data.assertion.agreedAs } : {}),
                  ...(data.assertion.value ? { value: data.assertion.value } : {}),
                }}
                onDone={() => void detail.refetch()}
              />
            ) : object.kind === 'entity' ? (
              <>
                <AddClaimDialog objectId={object.id} onDone={() => invalidateObject(object.id)} />
                <AddRelationDialog
                  object={object}
                  onDone={() => {
                    void detail.refetch()
                    invalidateObject(object.id)
                  }}
                />
              </>
            ) : object.kind === 'relation' ? (
              <>
                <AddClaimDialog objectId={object.id} onDone={() => invalidateObject(object.id)} />
                {data.relation ? (
                  <ReviseRelationDialog
                    object={object}
                    relation={data.relation}
                    onDone={() => {
                      void detail.refetch()
                      invalidateObject(object.id)
                    }}
                  />
                ) : null}
              </>
            ) : null}
            {isObligation ? (
              <PaymentDialog
                obligationId={object.id}
                suggestedAmount={obligation?.balance ?? ''}
                currency={obligation?.currency ?? 'EUR'}
                onDone={() => {
                  void detail.refetch()
                  void finance.refetch()
                  invalidateObject(object.id)
                }}
              />
            ) : null}
            {isCompletable ? (
              <CompleteDialog
                objectId={object.id}
                label={object.label}
                onDone={() => {
                  void detail.refetch()
                  invalidateObject(object.id)
                }}
              />
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="More actions">
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                {isEntity ? (
                  <DropdownItem
                    onSelect={() =>
                      void navigate({
                        to: '/',
                        search: { ask: `What do I know about ${object.label}?` },
                      })
                    }
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Ask about this
                  </DropdownItem>
                ) : null}
                <DropdownItem onSelect={() => void navigator.clipboard.writeText(object.id)}>
                  Copy ID
                </DropdownItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>
      {adding ? (
        <div className="mb-7">
          <Composer
            contextObject={{ id: object.id, label: object.label }}
            threadId={contextThread}
            autoFocus
            compact
            onCancel={() => setAdding(false)}
            onSaved={(response) => {
              setContextThread(response.threadId)
              setAdding(false)
              void detail.refetch()
              invalidateObject(object.id)
              toast.success(`Saved to ${object.label}`, {
                description: 'The original is safe and linked as context.',
              })
            }}
          />
        </div>
      ) : null}
      {data.entity?.mergedInto ? (
        <div className="mb-5 rounded-md border border-warning/25 bg-warning-soft px-3 py-2.5 text-sm text-warning">
          This was merged into{' '}
          <Link to="/objects/$id" params={{ id: data.entity.mergedInto.id }} className="underline">
            {data.entity.mergedInto.label}
          </Link>
          . Its facts and connections now live there. Undo the merge from that page if this was a
          mistake.
        </div>
      ) : null}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          {isEntity ? <TabsTrigger value="dossier">Summary</TabsTrigger> : null}
          <TabsTrigger value="connections">
            Connections{' '}
            {data.relations.length ? (
              <span className="ml-1 text-faint">{data.relations.length}</span>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="evidence">
            Sources{' '}
            {data.evidence.length ? (
              <span className="ml-1 text-faint">{data.evidence.length}</span>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
            <div className="space-y-7">
              {isSource ? <SourceBody detail={data} /> : null}
              {isDefinition && data.definition ? (
                <DefinitionBody definition={data.definition} />
              ) : null}
              {isAssertion && data.assertion ? (
                <div className="space-y-4">
                  <div className="rounded-lg border border-line bg-panel">
                    <div className="border-b border-line px-4 py-3">
                      <div className="text-sm font-medium text-ink">{data.assertion.summary}</div>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        <Badge tone="outline">{data.assertion.propositionKind}</Badge>
                        <Badge tone="outline">revision {data.assertion.revision}</Badge>
                      </div>
                    </div>
                    <div className="p-4">
                      <EvidenceList evidence={data.assertion.evidence} />
                    </div>
                  </div>
                  <div>
                    <SectionHeading title="Versions" />
                    <AssertionList assertions={data.assertion.revisions} />
                  </div>
                </div>
              ) : null}
              {isEntity ? (
                <>
                  {data.entity?.description ? (
                    <section>
                      <SectionHeading title="Description" />
                      <p className="whitespace-pre-wrap text-base leading-[1.7] text-ink-soft">
                        {data.entity.description}
                      </p>
                    </section>
                  ) : null}
                  {visibleProperties.length || !data.relations.length ? (
                    <section>
                      <SectionHeading title="Facts" />
                      <PropertyList claims={visibleProperties} onWhy={setWhyId} />
                    </section>
                  ) : null}
                  {data.relations.length ? (
                    <section>
                      <SectionHeading title="Connections" />
                      <div className="grid gap-2 sm:grid-cols-2">
                        {data.relations.slice(0, 4).map((relation) => (
                          <RelationCard
                            key={`${relation.relationId}-${relation.typeKey}`}
                            relation={relation}
                            hideSubject
                            selfId={object.id}
                          />
                        ))}
                      </div>
                      {data.relations.length > 4 ? (
                        <button
                          type="button"
                          onClick={() => setTab('connections')}
                          className="mt-2 text-sm text-accent hover:underline"
                        >
                          See all {data.relations.length} connections
                        </button>
                      ) : null}
                    </section>
                  ) : null}
                </>
              ) : null}
              {object.kind === 'relation' && data.relation ? (
                <section className="space-y-4">
                  <div className="rounded-lg border border-line bg-panel">
                    <div className="border-b border-line px-4 py-3">
                      <div className="text-sm font-medium text-ink">{data.relation.typeLabel}</div>
                      <div className="mt-1 text-xs text-faint">
                        definition revision {data.relation.definitionRevision}
                      </div>
                    </div>
                    <div className="divide-y divide-line">
                      {data.relation.roles.map((role) => (
                        <div
                          key={`${role.roleKey}-${role.display}`}
                          className="flex items-center justify-between gap-3 px-4 py-2.5"
                        >
                          <span className="text-xs text-faint">{role.roleLabel}</span>
                          <span className="text-sm text-ink-soft">
                            {role.object ? (
                              <Link
                                to="/objects/$id"
                                params={{ id: role.object.id }}
                                className="hover:text-accent"
                              >
                                {nameOf(role.object)}
                              </Link>
                            ) : role.value ? (
                              <ValueView value={role.value} />
                            ) : (
                              role.display
                            )}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div>
                    <SectionHeading title="Properties" />
                    <PropertyList claims={data.properties} onWhy={setWhyId} />
                  </div>
                  <div>
                    <SectionHeading title="Exists" />
                    {data.relation.existence ? (
                      <AssertionList assertions={[data.relation.existence]} />
                    ) : (
                      <p className="text-sm text-muted">
                        Nothing in this view says this connection exists; its parts are recorded,
                        but no accepted fact asserts it.
                      </p>
                    )}
                  </div>
                </section>
              ) : null}
              {isSource ? (
                <section>
                  <SectionHeading title="Facts from this note" />
                  <PropertyList
                    claims={data.properties}
                    empty="No facts are about this note itself. Facts read from it link back to it as their evidence."
                    onWhy={setWhyId}
                  />
                </section>
              ) : null}
            </div>
            <aside className="space-y-4">
              <div className="surface p-4">
                <div className="section-title">At a glance</div>
                <div className="mt-2 space-y-1.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-muted">Facts</span>
                    <span className="font-mono text-ink-soft">{data.assertions.length}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted">Connections</span>
                    <span className="font-mono text-ink-soft">{data.relations.length}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted">Sources</span>
                    <span className="font-mono text-ink-soft">{data.evidence.length}</span>
                  </div>
                </div>
              </div>
              {isEntity ? (
                <div className="px-1">
                  <div className="section-title">Manage</div>
                  <div className="mt-2 flex flex-col items-start gap-1">
                    <MergeDialog objectId={object.id} onDone={() => invalidateObject(object.id)} />
                    <SplitDialog
                      object={{ id: object.id, label: object.label }}
                      assertions={data.assertions}
                      onDone={(newId) =>
                        void navigate({ to: '/objects/$id', params: { id: newId } })
                      }
                    />
                    <DeleteDialog
                      objectId={object.id}
                      label={object.label}
                      onDeleted={() => void navigate({ to: '/explore' })}
                    />
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-faint">
                    Merging can be undone. Deleting can’t.
                  </p>
                </div>
              ) : (
                <div className="px-1">
                  <div className="section-title">Manage</div>
                  <div className="mt-3">
                    <DeleteDialog
                      objectId={object.id}
                      label={object.label}
                      onDeleted={() => void navigate({ to: '/explore' })}
                    />
                  </div>
                </div>
              )}
            </aside>
          </div>
        </TabsContent>

        {isEntity ? (
          <TabsContent value="dossier">
            <DossierPanel objectId={object.id} relations={data.relations} history={data.history} />
          </TabsContent>
        ) : null}

        <TabsContent value="connections">
          {data.relations.length ? (
            <div className="space-y-7">
              {[...relationGroups.entries()].map(([type, relations]) => (
                <section key={type}>
                  <SectionHeading title={type} />
                  <div className="grid gap-2 sm:grid-cols-2">
                    {relations.map((relation) => (
                      <RelationCard
                        key={`${relation.relationId}-${relation.typeKey}`}
                        relation={relation}
                        hideSubject
                        selfId={object.id}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <div className="surface">
              <EmptyState
                icon={<GitBranch className="h-6 w-6" />}
                title="No connections yet"
                description="Connections you or the model add show up here. Being mentioned together doesn’t create one."
                action={
                  <Link
                    to="/explore"
                    search={{ view: 'graph', focus: object.id }}
                    className="text-sm text-accent hover:underline"
                  >
                    Open graph →
                  </Link>
                }
              />
            </div>
          )}
        </TabsContent>

        <TabsContent value="evidence">
          <EvidenceList evidence={data.evidence} />
        </TabsContent>

        <TabsContent value="history">
          {data.history.length ? (
            <div className="relative ml-2 border-l border-line pl-5">
              {data.history.map((entry) => (
                <div
                  key={`${entry.changesetId}-${entry.kind}-${entry.seq}`}
                  className="relative pb-5 last:pb-0"
                >
                  <span className="absolute -left-[25px] top-1.5 h-2 w-2 rounded-full border border-canvas bg-accent" />
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm text-ink">{entry.summary}</span>
                    <Badge tone="outline">{entry.kind}</Badge>
                    <span className="text-xs text-faint">{formatDateTime(entry.at)}</span>
                    <span className="font-mono text-xs text-faint">#{entry.seq}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted">No changes yet.</p>
          )}
          {isAssertion && data.assertion ? null : (
            <div className="mt-10 border-t border-line pt-5">
              <div className="section-title mb-2">Every fact, including replaced ones</div>
              <AssertionList assertions={data.assertions} />
            </div>
          )}
        </TabsContent>
      </Tabs>

      <ProvenanceDialog assertionId={whyId} onClose={() => setWhyId(null)} />
    </div>
  )
}

/** When the notes about something were written: "In 3 notes, from March 2025 to June 2026". */
function notedLine(noted: { notes: number; first: string; last: string }): string {
  const month = (iso: string) =>
    new Date(iso).toLocaleDateString('en', { month: 'long', year: 'numeric' })
  const first = month(noted.first)
  const last = month(noted.last)
  if (noted.notes === 1) return `In one note, from ${formatDate(noted.first)}`
  return first === last
    ? `In ${noted.notes} notes, from ${first}`
    : `In ${noted.notes} notes, from ${first} to ${last}`
}
