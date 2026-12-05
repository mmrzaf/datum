import type {
  ConflictGroup,
  ExtractedClaim,
  ExtractedEntity,
  ExtractedRelation,
  ExtractionRef,
  ExtractionResult,
  ExtractionValue,
  ProposalDetail as ProposalDetailView,
  ProposalSummary,
} from '@datum/contracts'
import { isBlockingDiagnostic } from '@datum/contracts'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Check,
  Inbox,
  Link2,
  PencilLine,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { ObjectChip, StatusBadge } from '../components/knowledge'
import { ClarificationPrompt } from '../components/trail/Trail'
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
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
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from '../components/ui'
import { api, invalidateKnowledge } from '../lib/api'
import {
  useApproveProposal,
  useClarifications,
  useCommand,
  useDefinitions,
  useMerges,
  useProposal,
  useProposals,
  useRejectProposal,
  useReview,
  useUpdateProposal,
} from '../lib/hooks'
import { cn, relativeTime } from '../lib/utils'

function isTempRef(ref: ExtractionRef | undefined, tempId: string): boolean {
  return ref?.kind === 'temp' && ref.id === tempId
}

function isTempValue(value: ExtractionValue, tempId: string): boolean {
  return value.kind === 'tempReference' && value.id === tempId
}

function withoutTempRefs<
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

function refKey(ref: ExtractionRef): string {
  if (ref.kind === 'me') return 'me'
  return `${ref.kind}:${ref.id}`
}

function refFromKey(key: string): ExtractionRef {
  if (key === 'me') return { kind: 'me' }
  const [kind, ...rest] = key.split(':')
  const id = rest.join(':')
  return kind === 'existing' ? { kind: 'existing', id } : { kind: 'temp', id }
}

function refLabel(ref: ExtractionRef, labels: Map<string, string>): string {
  if (ref.kind === 'me') return 'you'
  if (ref.kind === 'existing') return `existing ${ref.id.slice(0, 8)}`
  return labels.get(ref.id) ?? `unknown entity ${ref.id}`
}

function valueLabel(value: ExtractionValue, labels: Map<string, string>): string {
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

function RefSelect({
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

function TypePicker({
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
              'rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors',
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
            className="rounded-full border border-danger/30 bg-danger-soft px-2 py-0.5 text-[10.5px] font-medium text-danger"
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
function useRowIds(count: number): readonly string[] {
  const ids = React.useRef<string[]>([])
  while (ids.current.length < count) {
    rowIdCounter.value += 1
    ids.current.push(`row-${rowIdCounter.value}`)
  }
  if (ids.current.length > count) ids.current = ids.current.slice(0, count)
  return ids.current
}

function EvidenceEditor({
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
          <blockquote className="flex-1 border-l-2 border-brass/40 pl-2 text-[11px] italic text-muted">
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

function startEditing(
  data: ProposalDetailView,
  setDraft: (draft: ExtractionResult) => void,
  setEditing: (editing: boolean) => void,
): void {
  setDraft(structuredClone(data.extraction))
  setEditing(true)
}

function ProposalDetail({
  proposalId,
  onClose,
}: {
  proposalId: string
  onClose: () => void
}): React.ReactElement {
  const proposal = useProposal(proposalId)
  const definitions = useDefinitions()
  const approve = useApproveProposal()
  const reject = useRejectProposal()
  const update = useUpdateProposal()
  const [editing, setEditing] = React.useState(false)
  const [draft, setDraft] = React.useState<ExtractionResult | null>(null)
  const entityKeys = useRowIds(draft?.entities.length ?? 0)
  const relationKeys = useRowIds(draft?.relations.length ?? 0)
  const claimKeys = useRowIds(draft?.claims.length ?? 0)
  const unresolvedKeys = useRowIds(draft?.unresolved.length ?? 0)
  const suggestionKeys = useRowIds(draft?.suggestedDefinitions.length ?? 0)
  const data = proposal.data

  React.useEffect(() => {
    if (!data?.id) return
    setEditing(false)
    setDraft(null)
  }, [data?.id])

  if (proposal.isLoading) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent title="Proposal">
          <div className="flex items-center gap-2 py-8 text-[12.5px] text-muted">
            <Spinner /> Loading proposal…
          </div>
        </DialogContent>
      </Dialog>
    )
  }
  if (!data) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent title="Proposal">
          <p className="text-[12.5px] text-danger">
            {proposal.error?.message ?? 'Proposal not found'}
          </p>
        </DialogContent>
      </Dialog>
    )
  }

  const extraction = data.extraction
  const labels = new Map(extraction.entities.map((entity) => [entity.tempId, entity.label]))
  const entityTypes = (definitions.data ?? [])
    .filter((definition) => definition.kind === 'entity_type' && definition.status !== 'retired')
    .map((definition) => ({ key: definition.key, label: definition.label }))
  const relationTypes = (definitions.data ?? []).filter(
    (definition) => definition.kind === 'relation_type' && definition.status !== 'retired',
  )
  const propertyTypes = (definitions.data ?? []).filter(
    (definition) => definition.kind === 'property' && definition.status !== 'retired',
  )
  const diagnosable = data.diagnostics.filter((diagnostic) => isBlockingDiagnostic(diagnostic.code))
  const blockers =
    extraction.unresolved.length + extraction.suggestedDefinitions.length + diagnosable.length
  const hasSubstance =
    extraction.entities.length + extraction.relations.length + extraction.claims.length > 0
  const canApprove =
    data.status === 'pending' && blockers === 0 && hasSubstance && !editing && !update.isPending
  const tempIds = extraction.entities.map((entity) => entity.tempId)
  const propertyLabel = (key: string) =>
    propertyTypes.find((definition) => definition.key === key)?.label ?? key.split('.').pop() ?? key
  const reasonText = (reason: string) => {
    if (/is reported, inferred, non-actual or negative/i.test(reason)) {
      return 'Part of this was reported, inferred or non-actual. It can be kept as unverified, never as a fact you observed.'
    }
    if (/is inferred rather than stated/i.test(reason)) {
      return 'This was inferred from the capture rather than stated directly. Accepting it records it as unverified.'
    }
    if (/is assumed rather than stated/i.test(reason)) {
      return 'This was assumed rather than stated. Accepting it records a guess, not a fact.'
    }
    if (/^The ([\w.]+) claim is reported/i.test(reason)) {
      return `${propertyLabel(reason.match(/^The ([\w.]+) claim/)?.[1] ?? 'The claim')} is reported or non-actual; accepting it will record it as unverified.`
    }
    if (/^Low confidence for ([\w.]+)/i.test(reason)) {
      return `The interpretation is not confident about ${propertyLabel(reason.match(/^Low confidence for ([\w.]+)/)?.[1] ?? 'this claim')}.`
    }
    if (/validation diagnostics/i.test(reason)) {
      return 'One detail needs a second look before this is accepted.'
    }
    return reason
  }
  const needsUnverified = data.reviewReasons.some((reason) =>
    /reported|inferred|assumed|non-actual|negative/i.test(reason),
  )

  const applyUpdate = (next: ExtractionResult, message: string) => {
    update.mutate(
      {
        id: data.id,
        body: { extraction: next, note: 'Corrected by the owner before approval' },
      },
      {
        onSuccess: () => toast.success(message),
        onError: (error) => toast.error(error.message),
      },
    )
  }

  const dismissUnresolved = (index: number) =>
    applyUpdate(
      { ...extraction, unresolved: extraction.unresolved.filter((_, item) => item !== index) },
      'Mention dismissed',
    )

  const dismissSuggestion = (index: number) =>
    applyUpdate(
      {
        ...extraction,
        suggestedDefinitions: extraction.suggestedDefinitions.filter((_, item) => item !== index),
      },
      'Suggested definition dismissed',
    )

  const edit = () => startEditing(data, setDraft, setEditing)

  const cancelEdit = () => {
    setEditing(false)
    setDraft(null)
  }

  const saveEdit = () => {
    if (!draft) return
    update.mutate(
      {
        id: data.id,
        body: { extraction: draft, note: 'Corrected by the owner before approval' },
      },
      {
        onSuccess: () => {
          toast.success('Corrections saved')
          setEditing(false)
          setDraft(null)
        },
        onError: (error) => toast.error(error.message),
      },
    )
  }

  const removeEntity = (index: number) => {
    if (!draft) return
    const entity = draft.entities[index]
    if (!entity) return
    const tempId = entity.tempId
    const entities = draft.entities.filter((_, item) => item !== index)
    const relations = draft.relations
      .filter(
        (relation) =>
          !Object.values(relation.roles).some((target) =>
            'value' in target ? isTempValue(target.value, tempId) : isTempRef(target, tempId),
          ),
      )
      .map((relation) => ({
        ...withoutTempRefs(relation, tempId),
        properties: relation.properties.filter((property) => !isTempValue(property.value, tempId)),
      }))
    const claims = draft.claims
      .filter((claim) => !isTempRef(claim.subject, tempId) && !isTempValue(claim.value, tempId))
      .map((claim) => withoutTempRefs(claim, tempId))
    setDraft({ ...draft, entities, relations, claims })
  }

  const makeEntityNew = (index: number) => {
    if (!draft) return
    setDraft({
      ...draft,
      entities: draft.entities.map((entity, item) => {
        if (item !== index) return entity
        const next = { ...entity }
        delete next.existingId
        return next
      }),
    })
  }

  const updateEntity = (index: number, patch: Partial<ExtractedEntity>) => {
    if (!draft) return
    setDraft({
      ...draft,
      entities: draft.entities.map((entity, item) =>
        item === index ? { ...entity, ...patch } : entity,
      ),
    })
  }

  const updateRelation = (index: number, patch: Partial<ExtractedRelation>) => {
    if (!draft) return
    setDraft({
      ...draft,
      relations: draft.relations.map((relation, item) =>
        item === index ? { ...relation, ...patch } : relation,
      ),
    })
  }

  const updateRelationRole = (index: number, role: string, ref: ExtractionRef) => {
    if (!draft) return
    setDraft({
      ...draft,
      relations: draft.relations.map((relation, item) =>
        item === index ? { ...relation, roles: { ...relation.roles, [role]: ref } } : relation,
      ),
    })
  }

  const updateClaim = (index: number, patch: Partial<ExtractedClaim>) => {
    if (!draft) return
    setDraft({
      ...draft,
      claims: draft.claims.map((claim, item) => (item === index ? { ...claim, ...patch } : claim)),
    })
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={data.sourceTitle}
        description={
          data.summary || 'The model’s candidate interpretation. Correct it before integrating.'
        }
        className="max-w-3xl"
      >
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={data.status} />
            <Badge tone="outline">{data.entityCount} entities</Badge>
            <Badge tone="outline">{data.relationCount} relations</Badge>
            <Badge tone="outline">{data.claimCount} claims</Badge>
            {data.edited ? <Badge tone="info">corrected</Badge> : null}
            {data.unresolvedCount ? (
              <Badge tone="danger">{data.unresolvedCount} unresolved</Badge>
            ) : null}
          </div>

          {data.status === 'pending' && blockers > 0 ? (
            <div className="rounded-lg border border-warning/25 bg-warning-soft px-3.5 py-3">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-warning">
                <AlertTriangle className="h-3.5 w-3.5" />
                Approval is blocked by {blockers} item{blockers === 1 ? '' : 's'}
              </div>
              <p className="mt-1 text-[12px] leading-relaxed text-warning">
                These are decisions the model left open, not data to accept silently. Correct or
                dismiss them, or reject the proposal. The source text is kept either way.
              </p>
              <div className="mt-2.5 space-y-1.5">
                {extraction.unresolved.map((item, index) => (
                  <div
                    key={`${item.mention}:${item.reason}`}
                    className="flex flex-wrap items-start justify-between gap-2 rounded border border-warning/20 bg-panel-raised/70 px-2.5 py-1.5"
                  >
                    <div className="min-w-0">
                      <div className="text-[12px] font-medium text-ink">{item.mention}</div>
                      <div className="text-[10.5px] text-muted">
                        {item.reason || 'Unresolved mention'}
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={update.isPending || editing}
                      onClick={() => dismissUnresolved(index)}
                    >
                      Dismiss mention
                    </Button>
                  </div>
                ))}
                {extraction.suggestedDefinitions.map((item, index) => (
                  <div
                    key={item.key}
                    className="flex flex-wrap items-start justify-between gap-2 rounded border border-warning/20 bg-panel-raised/70 px-2.5 py-1.5"
                  >
                    <div className="min-w-0">
                      <div className="text-[12px] font-medium text-ink">
                        {item.label}{' '}
                        <span className="font-mono text-[10px] text-faint">{item.key}</span>
                      </div>
                      <div className="text-[10.5px] text-muted">
                        Suggested {item.kind.replace('_', ' ')} · {item.description}
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      {!editing ? (
                        <Link to="/ontology" className="text-[11px] text-brass hover:underline">
                          Create in ontology
                        </Link>
                      ) : null}
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={update.isPending || editing}
                        onClick={() => dismissSuggestion(index)}
                      >
                        Dismiss
                      </Button>
                    </div>
                  </div>
                ))}
                {diagnosable.map((diagnostic) => (
                  <div
                    key={`${diagnostic.code}:${diagnostic.item ?? diagnostic.message}`}
                    className="flex flex-wrap items-start justify-between gap-2 rounded border border-danger/20 bg-panel-raised/70 px-2.5 py-1.5"
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-[10px] text-danger">{diagnostic.code}</div>
                      <div className="text-[11.5px] text-ink-soft">{diagnostic.message}</div>
                    </div>
                    {!editing ? (
                      <Button variant="ghost" size="sm" disabled={update.isPending} onClick={edit}>
                        Fix in editor
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {data.reviewReasons.length ? (
            <div className="rounded-lg border border-warning/25 bg-warning-soft px-3.5 py-3">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-warning">
                Why this needs you
              </div>
              <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[12px] text-warning">
                {data.reviewReasons.map((reason) => (
                  <li key={reason}>{reasonText(reason)}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {editing && draft ? (
            <div className="space-y-5">
              <section>
                <div className="eyebrow mb-2">Summary</div>
                <Textarea
                  rows={2}
                  value={draft.summary}
                  onChange={(event) => setDraft({ ...draft, summary: event.target.value })}
                />
              </section>

              <section>
                <div className="eyebrow mb-2">Entities</div>
                <div className="space-y-2">
                  {draft.entities.map((entity, index) => (
                    <div
                      key={entityKeys[index]}
                      className="space-y-2 rounded border border-line p-2.5"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          className="min-w-40 flex-1"
                          value={entity.label}
                          aria-label={`Entity ${index + 1} label`}
                          onChange={(event) => updateEntity(index, { label: event.target.value })}
                        />
                        {entity.existingId ? (
                          <Badge tone="outline">existing</Badge>
                        ) : (
                          <Badge tone="success">new</Badge>
                        )}
                        {entity.existingId ? (
                          <Button variant="ghost" size="sm" onClick={() => makeEntityNew(index)}>
                            Create as new
                          </Button>
                        ) : null}
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-danger"
                          aria-label={`Remove entity ${entity.label}`}
                          onClick={() => removeEntity(index)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                      <div>
                        <div className="mb-1 text-[10.5px] text-faint">Types</div>
                        <TypePicker
                          options={entityTypes}
                          value={entity.types}
                          onChange={(types) => updateEntity(index, { types })}
                        />
                      </div>
                      {entity.existingId ? (
                        <div className="font-mono text-[10px] text-faint">{entity.existingId}</div>
                      ) : null}
                    </div>
                  ))}
                </div>
              </section>

              {draft.relations.length ? (
                <section>
                  <div className="eyebrow mb-2">Relations</div>
                  <div className="space-y-2">
                    {draft.relations.map((relation, index) => (
                      <div
                        key={relationKeys[index]}
                        className="space-y-2 rounded border border-line p-2.5"
                      >
                        <div className="flex items-center gap-2">
                          <div className="min-w-0 flex-1">
                            <Select
                              value={relation.type}
                              onValueChange={(type) => updateRelation(index, { type })}
                            >
                              <SelectTrigger ariaLabel={`Relation ${index + 1} type`}>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {!relationTypes.some(
                                  (definition) => definition.key === relation.type,
                                ) ? (
                                  <SelectItem value={relation.type}>
                                    {relation.type} (unknown)
                                  </SelectItem>
                                ) : null}
                                {relationTypes.map((definition) => (
                                  <SelectItem key={definition.key} value={definition.key}>
                                    {definition.label}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-danger"
                            aria-label={`Remove relation ${relation.type}`}
                            onClick={() =>
                              setDraft({
                                ...draft,
                                relations: draft.relations.filter((_, item) => item !== index),
                              })
                            }
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                        <div className="space-y-1.5">
                          {Object.entries(relation.roles).map(([role, target]) => (
                            <div key={role} className="flex items-center gap-2">
                              <span className="w-24 shrink-0 font-mono text-[10.5px] text-faint">
                                {role}
                              </span>
                              {'value' in target ? (
                                <span className="text-[12px] text-ink-soft">
                                  {valueLabel(target.value, labels)}
                                </span>
                              ) : (
                                <RefSelect
                                  value={target}
                                  labels={labels}
                                  entityIds={tempIds}
                                  ariaLabel={`${relation.type} ${role}`}
                                  onChange={(ref) => updateRelationRole(index, role, ref)}
                                />
                              )}
                            </div>
                          ))}
                        </div>
                        {relation.evidence.length ? (
                          <EvidenceEditor
                            evidence={relation.evidence}
                            onRemove={(evidenceIndex) =>
                              updateRelation(index, {
                                evidence: relation.evidence.filter(
                                  (_, item) => item !== evidenceIndex,
                                ),
                              })
                            }
                          />
                        ) : (
                          <FieldHint>
                            No evidence quote. The relation can still be approved, but it will be
                            marked as unsupported.
                          </FieldHint>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}

              {draft.claims.length ? (
                <section>
                  <div className="eyebrow mb-2">Claims</div>
                  <div className="space-y-2">
                    {draft.claims.map((claim, index) => (
                      <div
                        key={claimKeys[index]}
                        className="space-y-2 rounded border border-line p-2.5"
                      >
                        <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
                          <RefSelect
                            value={claim.subject}
                            labels={labels}
                            entityIds={tempIds}
                            ariaLabel={`Claim ${index + 1} subject`}
                            onChange={(subject) => updateClaim(index, { subject })}
                          />
                          <Select
                            value={claim.property}
                            onValueChange={(property) => updateClaim(index, { property })}
                          >
                            <SelectTrigger ariaLabel={`Claim ${index + 1} property`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {!propertyTypes.some(
                                (definition) => definition.key === claim.property,
                              ) ? (
                                <SelectItem value={claim.property}>
                                  {claim.property} (unknown)
                                </SelectItem>
                              ) : null}
                              {propertyTypes.map((definition) => (
                                <SelectItem key={definition.key} value={definition.key}>
                                  {definition.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-danger"
                            aria-label="Remove claim"
                            onClick={() =>
                              setDraft({
                                ...draft,
                                claims: draft.claims.filter((_, item) => item !== index),
                              })
                            }
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                        <div className="font-mono text-[11px] text-muted">
                          {valueLabel(claim.value, labels)}
                        </div>
                        {claim.evidence.length ? (
                          <EvidenceEditor
                            evidence={claim.evidence}
                            onRemove={(evidenceIndex) =>
                              updateClaim(index, {
                                evidence: claim.evidence.filter(
                                  (_, item) => item !== evidenceIndex,
                                ),
                              })
                            }
                          />
                        ) : null}
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}

              {draft.unresolved.length ? (
                <section>
                  <div className="eyebrow mb-2">Unresolved mentions</div>
                  <div className="space-y-1.5">
                    {draft.unresolved.map((item, index) => (
                      <div
                        key={unresolvedKeys[index]}
                        className="flex items-start justify-between gap-2 rounded border border-line px-2.5 py-1.5"
                      >
                        <div>
                          <div className="text-[12px] font-medium text-ink">{item.mention}</div>
                          <div className="text-[10.5px] text-muted">
                            {item.reason || 'Unresolved mention'}
                          </div>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Dismiss ${item.mention}`}
                          onClick={() =>
                            setDraft({
                              ...draft,
                              unresolved: draft.unresolved.filter((_, entry) => entry !== index),
                            })
                          }
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}

              {draft.suggestedDefinitions.length ? (
                <section>
                  <div className="eyebrow mb-2">Suggested definitions</div>
                  <div className="space-y-1.5">
                    {draft.suggestedDefinitions.map((item, index) => (
                      <div
                        key={suggestionKeys[index]}
                        className="flex items-start justify-between gap-2 rounded border border-line px-2.5 py-1.5"
                      >
                        <div>
                          <div className="text-[12px] font-medium text-ink">
                            {item.label}{' '}
                            <span className="font-mono text-[10px] text-faint">{item.key}</span>
                          </div>
                          <div className="text-[10.5px] text-muted">
                            Suggested {item.kind.replace('_', ' ')} · {item.description}
                          </div>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Dismiss ${item.label}`}
                          onClick={() =>
                            setDraft({
                              ...draft,
                              suggestedDefinitions: draft.suggestedDefinitions.filter(
                                (_, entry) => entry !== index,
                              ),
                            })
                          }
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}
            </div>
          ) : (
            <>
              <section>
                <div className="eyebrow mb-2">Entities</div>
                <div className="space-y-1">
                  {data.preview.entities.map((entity) => (
                    <div
                      key={entity.tempId}
                      className="flex flex-wrap items-center gap-2 rounded border border-line px-2.5 py-1.5 text-[12px]"
                    >
                      <span className="font-medium text-ink">{entity.label}</span>
                      {entity.isNew ? (
                        <Badge tone="success">new</Badge>
                      ) : (
                        <Badge tone="outline">existing</Badge>
                      )}
                      {entity.typeLabels.map((label) => (
                        <Badge key={label} tone="neutral">
                          {label}
                        </Badge>
                      ))}
                    </div>
                  ))}
                </div>
              </section>
              {data.preview.relations.length ? (
                <section>
                  <div className="eyebrow mb-2">Relations</div>
                  <div className="space-y-1">
                    {data.preview.relations.map((relation) => (
                      <div
                        key={`${relation.typeLabel}:${JSON.stringify(relation.roles)}`}
                        className="rounded border border-line px-2.5 py-1.5 text-[12px]"
                      >
                        <span className="font-medium text-ink">{relation.typeLabel}</span>
                        <span className="ml-2 text-muted">
                          {relation.roles.map((role) => `${role.role}: ${role.label}`).join(' · ')}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}
              {data.preview.claims.length ? (
                <section>
                  <div className="eyebrow mb-2">Claims</div>
                  <div className="max-h-48 space-y-1 overflow-y-auto">
                    {data.preview.claims.map((claim, index) => {
                      const sourceClaim = extraction.claims[index]
                      return (
                        <div
                          key={`${claim.subjectLabel}:${claim.propertyLabel}:${claim.valueLabel}`}
                          className="rounded border border-line px-2.5 py-1.5 text-[12px]"
                        >
                          <div>
                            <span className="font-medium text-ink">{claim.subjectLabel}</span>
                            <span className="text-muted"> · {claim.propertyLabel}: </span>
                            <span className="text-[12px] text-ink-soft">
                              {sourceClaim
                                ? valueLabel(sourceClaim.value, labels)
                                : claim.valueLabel}
                            </span>
                          </div>
                          {sourceClaim?.evidence.length ? (
                            <blockquote className="mt-1 border-l border-brass/40 pl-2 text-[11px] italic text-muted">
                              “{sourceClaim.evidence[0]?.quote}”
                            </blockquote>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                </section>
              ) : null}
              {extraction.unresolved.length ? (
                <section>
                  <div className="eyebrow mb-2">Unresolved</div>
                  <div className="space-y-1">
                    {extraction.unresolved.map((item, index) => (
                      <div
                        key={`${item.mention}:${item.reason}`}
                        className="flex flex-wrap items-start justify-between gap-2 rounded border border-line px-2.5 py-1.5"
                      >
                        <div>
                          <div className="text-[12px] text-ink">{item.mention}</div>
                          <div className="text-[10.5px] text-muted">{item.reason}</div>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={update.isPending}
                          onClick={() => dismissUnresolved(index)}
                        >
                          Dismiss mention
                        </Button>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}
              {extraction.suggestedDefinitions.length ? (
                <section>
                  <div className="eyebrow mb-2">Suggested definitions</div>
                  <div className="space-y-1">
                    {extraction.suggestedDefinitions.map((item, index) => (
                      <div
                        key={item.key}
                        className="flex flex-wrap items-start justify-between gap-2 rounded border border-line px-2.5 py-1.5"
                      >
                        <div>
                          <div className="text-[12px] text-ink">
                            {item.label}{' '}
                            <span className="font-mono text-[10px] text-faint">{item.key}</span>
                          </div>
                          <div className="text-[10.5px] text-muted">
                            {item.kind.replace('_', ' ')} · {item.description}
                          </div>
                        </div>
                        <div className="flex items-center gap-1">
                          <Link to="/ontology" className="text-[11px] text-brass hover:underline">
                            Create in ontology
                          </Link>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={update.isPending}
                            onClick={() => dismissSuggestion(index)}
                          >
                            Dismiss
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}
              {data.diagnostics.length ? (
                <section>
                  <div className="eyebrow mb-2">Diagnostics</div>
                  <div className="space-y-1">
                    {data.diagnostics.map((diagnostic) => (
                      <p
                        key={`${diagnostic.code}:${diagnostic.item ?? diagnostic.message}`}
                        className="rounded border border-danger/20 bg-danger-soft px-2.5 py-1.5 text-[11.5px] text-danger"
                      >
                        {diagnostic.code}: {diagnostic.message}
                      </p>
                    ))}
                  </div>
                </section>
              ) : null}
              {extraction.warnings.length ? (
                <section>
                  <div className="eyebrow mb-2">Warnings</div>
                  <div className="space-y-1">
                    {extraction.warnings.map((warning) => (
                      <p
                        key={warning}
                        className="rounded border border-warning/20 bg-warning-soft px-2.5 py-1.5 text-[11.5px] text-warning"
                      >
                        {warning}
                      </p>
                    ))}
                  </div>
                </section>
              ) : null}
            </>
          )}

          {data.status === 'pending' ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
              <div className="flex flex-wrap gap-2">
                {editing ? (
                  <>
                    <Button variant="secondary" onClick={cancelEdit} disabled={update.isPending}>
                      Cancel
                    </Button>
                    <Button
                      variant="primary"
                      disabled={update.isPending || !draft}
                      onClick={saveEdit}
                    >
                      {update.isPending ? <Spinner /> : <Check className="h-3.5 w-3.5" />}
                      Save corrections
                    </Button>
                  </>
                ) : (
                  <>
                    <Button variant="secondary" onClick={edit} disabled={update.isPending}>
                      <PencilLine className="h-3.5 w-3.5" />
                      Adjust details
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={reject.isPending || update.isPending}
                      onClick={() =>
                        reject.mutate(
                          { id: data.id },
                          {
                            onSuccess: () => {
                              toast.success('Proposal rejected')
                              onClose()
                            },
                            onError: (error) => toast.error(error.message),
                          },
                        )
                      }
                    >
                      Discard interpretation
                    </Button>
                  </>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {blockers > 0 ? (
                  <span className="text-[11px] text-warning">
                    {blockers} blocking item{blockers === 1 ? '' : 's'}
                  </span>
                ) : !hasSubstance ? (
                  <span className="text-[11px] text-muted">
                    Nothing left to integrate — reject this proposal.
                  </span>
                ) : null}
                <Button
                  variant="primary"
                  disabled={approve.isPending || !canApprove}
                  onClick={() =>
                    approve.mutate(data.id, {
                      onSuccess: () => {
                        toast.success('Proposal integrated')
                        onClose()
                      },
                      onError: (error) => toast.error(error.message),
                    })
                  }
                >
                  {approve.isPending ? <Spinner /> : <Check className="h-3.5 w-3.5" />}
                  {needsUnverified ? 'Accept as unverified' : 'Accept into record'}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function ClassifyDialog({ entity }: { entity: { id: string; label: string } }): React.ReactElement {
  const definitions = useDefinitions()
  const command = useCommand()
  const [open, setOpen] = React.useState(false)
  const [typeKey, setTypeKey] = React.useState('')
  const [error, setError] = React.useState<string | null>(null)
  const options = (definitions.data ?? []).filter(
    (definition) => definition.kind === 'entity_type' && definition.status !== 'retired',
  )

  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    if (!typeKey) {
      setError('Choose a type first.')
      return
    }
    command.mutate(
      {
        kind: 'classifyEntity',
        subjectId: entity.id,
        typeKey,
        basis: 'stated',
        status: 'accepted',
        modality: 'actual',
        polarity: 'positive',
      },
      {
        onSuccess: () => {
          toast.success('Identity classified')
          setOpen(false)
          setTypeKey('')
        },
        onError: (mutationError) => setError(mutationError.message),
      },
    )
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setError(null)
      }}
    >
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        Classify
      </Button>
      <DialogContent
        title={`Classify ${entity.label}`}
        description="A classification is a normal, attributed claim. It becomes the accepted type and can be retracted later."
      >
        <form className="space-y-4" onSubmit={submit}>
          <div>
            <Label>Entity type</Label>
            <Select value={typeKey} onValueChange={setTypeKey}>
              <SelectTrigger ariaLabel="Entity type">
                <SelectValue placeholder="Choose an entity type" />
              </SelectTrigger>
              <SelectContent>
                {options.map((definition) => (
                  <SelectItem key={definition.key} value={definition.key}>
                    {definition.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldHint>
              Only entity types are listed. If nothing fits, create a definition in the ontology
              first.
            </FieldHint>
          </div>
          {error ? <p className="text-[12px] text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={command.isPending || !typeKey}>
              {command.isPending ? <Spinner /> : null}
              Classify
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ProposalCard({
  proposal,
  onOpen,
}: {
  proposal: ProposalSummary
  onOpen: () => void
}): React.ReactElement {
  return (
    <div className="surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={proposal.status} />
            <span className="text-[10.5px] text-faint">{relativeTime(proposal.createdAt)}</span>
          </div>
          <h3 className="mt-1.5 text-[13.5px] font-medium text-ink">{proposal.sourceTitle}</h3>
          <p className="mt-1 line-clamp-2 text-[12px] text-muted">
            {proposal.summary || 'No summary'}
          </p>
          {proposal.ingestionRunId ? (
            <Link
              to="/foundation/$id"
              params={{ id: proposal.ingestionRunId }}
              className="mt-1 inline-flex items-center gap-1 text-[10.5px] text-brass hover:underline"
            >
              <BookOpen className="h-3 w-3" />
              From a long narrative
            </Link>
          ) : null}
          <div className="mt-2 flex flex-wrap gap-1.5 text-[10.5px] text-faint">
            <span>{proposal.entityCount} entities</span>
            <span>·</span>
            <span>{proposal.relationCount} relations</span>
            <span>·</span>
            <span>{proposal.claimCount} claims</span>
            {proposal.unresolvedCount ? (
              <span className="text-danger">· {proposal.unresolvedCount} unresolved</span>
            ) : null}
            {proposal.autoApplied ? (
              <span className="text-success">
                ·{' '}
                {proposal.autoApplied.claims +
                  proposal.autoApplied.relations +
                  proposal.autoApplied.entities}{' '}
                already recorded
              </span>
            ) : null}
          </div>
        </div>
        <Button variant="secondary" size="sm" onClick={onOpen}>
          Inspect
          <ArrowRight className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  )
}

function ConflictCard({ conflict }: { conflict: ConflictGroup }): React.ReactElement {
  const command = useCommand()
  return (
    <div className="surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <ObjectChip object={conflict.subject} />
          <Badge tone="danger">
            <AlertTriangle className="h-3 w-3" />
            {conflict.propertyLabel}
          </Badge>
        </div>
        <span className="text-[10.5px] text-faint">{conflict.reason}</span>
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {conflict.claims.map((claim) => (
          <div
            key={claim.assertionId}
            className="rounded-md border border-line bg-panel-sunken/50 p-3"
          >
            <div className="text-[13px] font-medium text-ink">{claim.display}</div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <StatusBadge status={claim.status} />
              <Badge tone="outline">{claim.basis}</Badge>
              <span className="text-[10.5px] text-faint">
                {claim.validity.kind === 'unknown' ? 'time unknown' : claim.validity.kind}
              </span>
            </div>
            {claim.evidence[0] ? (
              <blockquote className="mt-2 border-l-2 border-brass/40 pl-2 text-[11px] italic text-muted">
                “{claim.evidence[0].excerpt}”
              </blockquote>
            ) : null}
            <div className="mt-2 flex gap-2">
              <Link
                to="/objects/$id"
                params={{ id: claim.assertionId }}
                className="text-[11px] text-brass hover:underline"
              >
                Inspect claim
              </Link>
              <button
                type="button"
                className="text-[11px] text-danger hover:underline"
                onClick={() => {
                  command.mutate(
                    {
                      kind: 'retractAssertion',
                      assertionId: claim.assertionId,
                      expectedRevision: claim.revision,
                      reason: 'Resolved a conflict in the review centre',
                    },
                    {
                      onSuccess: () => toast.success('Claim retracted'),
                      onError: (error) => toast.error(error.message),
                    },
                  )
                }}
              >
                Retract this claim
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

export function ReviewPage(): React.ReactElement {
  const review = useReview()
  const proposals = useProposals()
  const clarifications = useClarifications()
  const merges = useMerges()
  const search = useSearch({ from: '/review' })
  const navigate = useNavigate({ from: '/review' })
  const [openProposal, setOpenProposal] = React.useState<string | null>(search.proposal ?? null)
  const tab = search.tab ?? 'proposals'

  React.useEffect(() => {
    setOpenProposal(search.proposal ?? null)
  }, [search.proposal])

  const openProposalById = (id: string) => {
    setOpenProposal(id)
    void navigate({ search: { proposal: id, tab }, replace: true })
  }

  const close = () => {
    setOpenProposal(null)
    void navigate({ search: { tab }, replace: true })
  }
  const changeTab = (next: string) => {
    void navigate({
      search: {
        tab: next as 'proposals' | 'conflicts' | 'unresolved' | 'suggestions' | 'questions',
        ...(openProposal ? { proposal: openProposal } : {}),
      },
      replace: true,
    })
  }

  const counts = review.data?.counts
  const questionCount = clarifications.data?.length ?? 0
  const total = counts
    ? counts.proposals + counts.conflicts + counts.unresolved + counts.suggestions + questionCount
    : questionCount
  const pendingProposals = (proposals.data ?? []).filter(
    (proposal) => proposal.status === 'pending',
  )

  return (
    <div>
      <PageHeader
        eyebrow="Decisions"
        title="Only what needs you"
        description="Ordinary captures are accepted without a queue. Consequential ambiguity, disagreement and new vocabulary wait here for judgment. Nothing is silently merged or formalized."
        actions={
          total > 0 ? <Badge tone="brass">{total} open</Badge> : <Badge tone="success">clear</Badge>
        }
      />
      <Tabs value={tab} onValueChange={changeTab}>
        <TabsList>
          <TabsTrigger value="proposals">
            Interpretations{' '}
            {counts?.proposals ? <span className="ml-1 text-faint">{counts.proposals}</span> : null}
          </TabsTrigger>
          <TabsTrigger value="conflicts">
            Conflicts{' '}
            {counts?.conflicts ? <span className="ml-1 text-faint">{counts.conflicts}</span> : null}
          </TabsTrigger>
          <TabsTrigger value="unresolved">
            Identities{' '}
            {counts?.unresolved ? (
              <span className="ml-1 text-faint">{counts.unresolved}</span>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="suggestions">
            New concepts{' '}
            {counts?.suggestions ? (
              <span className="ml-1 text-faint">{counts.suggestions}</span>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="questions">
            Questions{' '}
            {questionCount ? <span className="ml-1 text-faint">{questionCount}</span> : null}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="proposals">
          {proposals.isLoading ? (
            <div className="space-y-2">
              {[0, 1].map((index) => (
                <Skeleton key={index} className="h-28" />
              ))}
            </div>
          ) : proposals.isError ? (
            <div className="rounded-lg border border-danger/25 bg-danger-soft px-4 py-3 text-[13px] text-danger">
              Proposals could not be loaded: {proposals.error.message}
            </div>
          ) : pendingProposals.length ? (
            <div className="space-y-2">
              {pendingProposals.map((proposal) => (
                <ProposalCard
                  key={proposal.id}
                  proposal={proposal}
                  onOpen={() => openProposalById(proposal.id)}
                />
              ))}
            </div>
          ) : (
            <div className="surface">
              <EmptyState
                icon={<Inbox className="h-6 w-6" />}
                title="No pending proposals"
                description="Captures that need interpretation appear here. A source can remain unclassified forever."
              />
            </div>
          )}
        </TabsContent>

        <TabsContent value="conflicts">
          {review.isLoading ? (
            <Skeleton className="h-40" />
          ) : review.isError ? (
            <div className="rounded-lg border border-danger/25 bg-danger-soft px-4 py-3 text-[13px] text-danger">
              Conflicts and review counts could not be loaded: {review.error.message}
            </div>
          ) : review.data?.conflicts.length ? (
            <div className="space-y-2">
              {review.data.conflicts.map((conflict) => (
                <ConflictCard key={conflict.id} conflict={conflict} />
              ))}
            </div>
          ) : (
            <div className="surface">
              <EmptyState
                icon={<Check className="h-6 w-6" />}
                title="No accepted conflicts"
                description="Contradictory claims are kept and shown when they overlap. No newest-wins policy is applied."
              />
            </div>
          )}
        </TabsContent>

        <TabsContent value="unresolved">
          {merges.data?.length ? (
            <div className="mb-5">
              <div className="eyebrow mb-2">Merged identities</div>
              <div className="space-y-2">
                {merges.data.map((mapping) => (
                  <div
                    key={mapping.id}
                    className="surface flex flex-wrap items-center justify-between gap-3 p-3"
                  >
                    <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                      <span className="text-muted">{mapping.from.label}</span>
                      <ArrowRight className="h-3.5 w-3.5 text-faint" />
                      <span className="font-medium text-ink">{mapping.to.label}</span>
                      {mapping.reason ? (
                        <span className="text-[10.5px] text-faint">{mapping.reason}</span>
                      ) : null}
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={async () => {
                        try {
                          await api.unmerge(mapping.id)
                          toast.success('Identity restored')
                          invalidateKnowledge()
                        } catch (error) {
                          toast.error(error instanceof Error ? error.message : String(error))
                        }
                      }}
                    >
                      Unmerge
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          {review.data?.unresolvedEntities.length ? (
            <div className="grid gap-2 sm:grid-cols-2">
              {review.data.unresolvedEntities.map((entity) => (
                <div
                  key={entity.id}
                  className="surface flex flex-wrap items-center justify-between gap-3 p-3"
                >
                  <div>
                    <div className="text-[13px] font-medium text-ink">{entity.label}</div>
                    <div className="text-[10.5px] text-faint">No accepted classification</div>
                  </div>
                  <div className="flex items-center gap-1">
                    <ClassifyDialog entity={{ id: entity.id, label: entity.label }} />
                    <Link
                      to="/objects/$id"
                      params={{ id: entity.id }}
                      className="rounded-md px-2 py-1 text-[12px] text-muted hover:bg-panel-sunken hover:text-ink"
                    >
                      Inspect
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="surface">
              <EmptyState
                icon={<Link2 className="h-6 w-6" />}
                title="No unresolved identities"
                description="Entities without an accepted classification appear here."
              />
            </div>
          )}
        </TabsContent>

        <TabsContent value="suggestions">
          {review.data?.suggestedDefinitions.length ? (
            <div className="space-y-2">
              {review.data.suggestedDefinitions.map((suggestion) => (
                <div key={`${suggestion.proposalId}-${suggestion.key}`} className="surface p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11px] text-brass">{suggestion.key}</span>
                    <Badge tone="outline">{suggestion.kind.replace('_', ' ')}</Badge>
                    <Link
                      to="/review"
                      search={{ proposal: suggestion.proposalId }}
                      className="text-[10.5px] text-muted hover:text-ink"
                    >
                      from proposal
                    </Link>
                  </div>
                  <h3 className="mt-1.5 text-[13.5px] font-medium text-ink">{suggestion.label}</h3>
                  <p className="mt-1 text-[12px] text-muted">{suggestion.description}</p>
                  {suggestion.rationale ? (
                    <p className="mt-1 text-[11px] text-faint">Why: {suggestion.rationale}</p>
                  ) : null}
                  <Link
                    to="/ontology"
                    className="mt-2 inline-flex items-center gap-1 text-[11.5px] text-brass hover:underline"
                  >
                    <BookOpen className="h-3 w-3" />
                    Create in ontology
                  </Link>
                </div>
              ))}
            </div>
          ) : (
            <div className="surface">
              <EmptyState
                icon={<Sparkles className="h-6 w-6" />}
                title="No suggested definitions"
                description="The model can propose concepts, but only you can approve them."
              />
            </div>
          )}
        </TabsContent>

        <TabsContent value="questions">
          {clarifications.isLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-24" />
            </div>
          ) : clarifications.data?.length ? (
            <div className="divide-y divide-line border-t border-line">
              {clarifications.data.map((clarification) => (
                <div key={clarification.id} className="py-4">
                  <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-faint">
                    <span>{relativeTime(clarification.createdAt)}</span>
                    <Link
                      to="/objects/$id"
                      params={{ id: clarification.sourceId }}
                      className="text-brass hover:underline"
                    >
                      {clarification.sourceTitle}
                    </Link>
                  </div>
                  <ClarificationPrompt clarification={clarification} />
                </div>
              ))}
            </div>
          ) : (
            <div className="surface">
              <EmptyState
                icon={<Inbox className="h-6 w-6" />}
                title="No open questions"
                description="Clarifications appear here only when an ambiguity would materially change the record. They never block capture."
              />
            </div>
          )}
        </TabsContent>
      </Tabs>
      {openProposal ? <ProposalDetail proposalId={openProposal} onClose={close} /> : null}
    </div>
  )
}
