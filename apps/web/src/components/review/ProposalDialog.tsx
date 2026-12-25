import type { ExtractionResult, ProposalDetail } from '@datum/contracts'
import { canCreateSuggestion, isAdvisoryDiagnostic, isBlockingDiagnostic } from '@datum/contracts'
import { AlertTriangle, Check, Link2, PencilLine } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import {
  useApproveProposal,
  useDefinitions,
  useProposal,
  useRejectProposal,
  useUpdateProposal,
} from '../../lib/hooks'
import { plural } from '../../lib/utils'
import { StatusBadge } from '../knowledge'
import { AddTypeButton } from '../ontology/AddTypeButton'
import { Badge, Button, Dialog, DialogContent, Spinner } from '../ui'
import { FixByText, startEditing, valueLabel } from './extraction-edit'
import { SuggestionSection, UnresolvedSection } from './Leftovers'
import { ProposalEditor } from './ProposalEditor'

/** A change to something already known, the way it would be said. */
function changeWords(item: ProposalDetail['preview']['updates'][number]): string {
  const on = item.toLabel ? ` ${item.toLabel}` : ''
  switch (item.change) {
    case 'ended':
      return on ? `ended${on}` : 'has ended'
    case 'corrected':
      return `corrected to ${[
        item.fromLabel ? `from ${item.fromLabel}` : null,
        item.toLabel ? `until ${item.toLabel}` : null,
      ]
        .filter(Boolean)
        .join(' ')}`
    case 'started':
      return item.fromLabel ? `came true from ${item.fromLabel}` : 'has come true'
    case 'moved':
      return `now due${on}`
    case 'paid':
      return `paid${item.amountLabel ? ` ${item.amountLabel}` : ''}${on}`
    case 'done':
      return `done${on}`
    case 'dropped':
      return `no longer to be done`
  }
}

export function ProposalDialog({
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
  const [showAllBlockers, setShowAllBlockers] = React.useState(false)
  const data = proposal.data

  React.useEffect(() => {
    if (!data?.id) return
    setEditing(false)
    setDraft(null)
    setShowAllBlockers(false)
  }, [data?.id])

  if (proposal.isLoading) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent title="Proposal">
          <div className="flex items-center gap-2 py-8 text-sm text-muted">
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
          <p className="text-sm text-danger">{proposal.error?.message ?? 'Proposal not found'}</p>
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
  const connectionNotes = data.diagnostics.filter((diagnostic) =>
    isAdvisoryDiagnostic(diagnostic.code),
  )
  const diagnosticGroups = new Map<string, typeof data.diagnostics>()
  for (const diagnostic of data.diagnostics) {
    const group = diagnosticGroups.get(diagnostic.code)
    if (group) group.push(diagnostic)
    else diagnosticGroups.set(diagnostic.code, [diagnostic])
  }
  // Only what is actually broken blocks. Leftover mentions and suggested types are optional.
  const blockers = diagnosable.length
  const hasSubstance =
    extraction.entities.length +
      extraction.relations.length +
      extraction.claims.length +
      extraction.updates.length >
    0
  const canApprove =
    data.status === 'pending' && blockers === 0 && hasSubstance && !editing && !update.isPending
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
      return `${propertyLabel(reason.match(/^The ([\w.]+) claim/)?.[1] ?? 'This fact')} is reported or not yet real; accepting it records it as unverified.`
    }
    const entity = reason.match(/^Low confidence for entity (.+)$/i)?.[1]
    if (entity) return `The interpretation is not sure about “${entity}”.`
    const relation = reason.match(/^Low confidence for ([\w.]+) relation$/i)?.[1]
    if (relation)
      return `The interpretation is not sure about the ${propertyLabel(relation)} connection.`
    if (/^Low confidence for ([\w.]+)/i.test(reason)) {
      return `The interpretation is not confident about ${propertyLabel(reason.match(/^Low confidence for ([\w.]+)/)?.[1] ?? 'this fact')}.`
    }
    if (/validation diagnostics/i.test(reason)) {
      return 'One detail needs a second look before this is accepted.'
    }
    return reason
  }
  // The lists below already show leftover mentions and suggested types, so saying so again adds nothing.
  const reasons = data.reviewReasons.filter(
    (reason) => !/unresolved mention|new ontology definitions/i.test(reason),
  )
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
          toast.success('Saved')
          setEditing(false)
          setDraft(null)
        },
        onError: (error) => toast.error(error.message),
      },
    )
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={data.sourceTitle}
        description={
          data.summary || 'The model’s candidate interpretation. Correct it before integrating.'
        }
        className="max-w-3xl max-sm:inset-0 max-sm:left-0 max-sm:top-0 max-sm:h-[100dvh] max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0 max-sm:p-4"
      >
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            {data.status !== 'pending' ? <StatusBadge status={data.status} /> : null}
            {data.entityCount ? (
              <Badge tone="outline">{plural(data.entityCount, 'thing', 'things')}</Badge>
            ) : null}
            {data.relationCount ? (
              <Badge tone="outline">
                {plural(data.relationCount, 'connection', 'connections')}
              </Badge>
            ) : null}
            {data.claimCount ? (
              <Badge tone="outline">{plural(data.claimCount, 'fact', 'facts')}</Badge>
            ) : null}
            {data.updateCount ? (
              <Badge tone="outline">{plural(data.updateCount, 'change', 'changes')}</Badge>
            ) : null}
            {data.edited ? <Badge tone="info">edited</Badge> : null}
          </div>

          {data.status === 'pending' && blockers > 0 ? (
            <div className="rounded-lg border border-warning/25 bg-warning-soft px-3.5 py-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-warning">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {`Approval is blocked by ${blockers} item${blockers === 1 ? '' : 's'}`}
                </div>
                {!editing ? (
                  <Button variant="ghost" size="sm" disabled={update.isPending} onClick={edit}>
                    Fix in editor
                  </Button>
                ) : null}
              </div>
              <p className="mt-1 text-sm leading-relaxed text-warning">
                Fix them with a sentence below, or discard the findings. Your original text is kept
                either way.
              </p>
              <div className="mt-2.5 space-y-1.5">
                {(showAllBlockers ? diagnosable : diagnosable.slice(0, 3)).map((diagnostic) => (
                  <div
                    key={`${diagnostic.code}:${diagnostic.item ?? diagnostic.message}`}
                    className="rounded border border-danger/20 bg-panel-raised/70 px-2.5 py-1.5"
                  >
                    <div className="font-mono text-xs text-danger">{diagnostic.code}</div>
                    <div className="text-xs text-ink-soft">{diagnostic.message}</div>
                  </div>
                ))}
              </div>
              {diagnosable.length > 3 ? (
                <button
                  type="button"
                  onClick={() => setShowAllBlockers((value) => !value)}
                  className="mt-2 text-xs font-medium text-warning hover:underline"
                >
                  {showAllBlockers ? 'Show fewer' : `Show all ${diagnosable.length}`}
                </button>
              ) : null}
            </div>
          ) : null}

          {data.status === 'pending' && connectionNotes.length ? (
            <div className="rounded-lg border border-warning/25 bg-warning-soft px-3.5 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-warning">
                  <Link2 className="h-3.5 w-3.5" />
                  {`${connectionNotes.length} connection${connectionNotes.length === 1 ? '' : 's'} to check`}
                </div>
                {!editing ? (
                  <Button variant="ghost" size="sm" disabled={update.isPending} onClick={edit}>
                    Adjust connections
                  </Button>
                ) : null}
              </div>
              <p className="mt-1 text-sm leading-relaxed text-warning">
                These links are vague, duplicated or missing. They do not block approval, but the
                graph will be weaker if they are left as they are.
              </p>
              <div className="mt-2 space-y-1">
                {connectionNotes.slice(0, 5).map((diagnostic) => (
                  <p
                    key={`${diagnostic.code}:${diagnostic.item ?? diagnostic.message}`}
                    className="rounded border border-warning/20 bg-panel-raised/70 px-2.5 py-1.5 text-xs text-ink-soft"
                  >
                    {diagnostic.message}
                  </p>
                ))}
                {connectionNotes.length > 5 ? (
                  <p className="text-xs text-warning">
                    {connectionNotes.length - 5} more in Diagnostics below.
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}

          {reasons.length && !(data.status === 'pending' && blockers > 0) ? (
            <div className="rounded-lg border border-warning/25 bg-warning-soft px-3.5 py-3">
              <div className="text-xs font-semibold text-warning">Why this needs a look</div>
              <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-sm text-warning">
                {reasons.map((reason) => (
                  <li key={reason}>{reasonText(reason)}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {editing && draft ? (
            <ProposalEditor
              draft={draft}
              onChange={setDraft}
              entityTypes={entityTypes}
              relationTypes={relationTypes}
              propertyTypes={propertyTypes}
            />
          ) : (
            <>
              {data.preview.entities.length ? (
                <section>
                  <div className="section-title mb-2">Things</div>
                  <div className="space-y-1">
                    {data.preview.entities.map((entity) => (
                      <div
                        key={entity.tempId}
                        className="flex flex-wrap items-center gap-2 rounded border border-line px-2.5 py-1.5 text-sm"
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
              ) : null}
              {data.preview.relations.length ? (
                <section>
                  <div className="section-title mb-2">Connections</div>
                  <div className="space-y-1">
                    {data.preview.relations.map((relation) => (
                      <div
                        key={`${relation.typeLabel}:${JSON.stringify(relation.roles)}`}
                        className="rounded border border-line px-2.5 py-1.5 text-sm"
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
                  <div className="section-title mb-2">Facts</div>
                  <div className="max-h-48 space-y-1 overflow-y-auto">
                    {data.preview.claims.map((claim, index) => {
                      const sourceClaim = extraction.claims[index]
                      return (
                        <div
                          key={`${claim.subjectLabel}:${claim.propertyLabel}:${claim.valueLabel}`}
                          className="rounded border border-line px-2.5 py-1.5 text-sm"
                        >
                          <div>
                            <span className="font-medium text-ink">{claim.subjectLabel}</span>
                            <span className="text-muted"> · {claim.propertyLabel}: </span>
                            <span className="text-sm text-ink-soft">
                              {sourceClaim
                                ? valueLabel(sourceClaim.value, labels)
                                : claim.valueLabel}
                            </span>
                          </div>
                          {sourceClaim?.evidence.length ? (
                            <blockquote className="mt-1 border-l border-accent/40 pl-2 text-xs italic text-muted">
                              “{sourceClaim.evidence[0]?.quote}”
                            </blockquote>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                </section>
              ) : null}
              {data.preview.updates.length ? (
                <section>
                  <div className="section-title mb-2">Changes to what you know</div>
                  <div className="space-y-1">
                    {data.preview.updates.map((item) => (
                      <div
                        key={`${item.change}:${item.connectionLabel}:${item.toLabel ?? ''}`}
                        className="rounded border border-line px-2.5 py-1.5 text-sm"
                      >
                        <div>
                          <span className="font-medium text-ink">{item.connectionLabel}</span>
                          <span className="text-muted">{` · ${changeWords(item)}`}</span>
                        </div>
                        {item.quote ? (
                          <blockquote className="mt-1 border-l border-accent/40 pl-2 text-xs italic text-muted">
                            “{item.quote}”
                          </blockquote>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}
              <UnresolvedSection
                items={extraction.unresolved}
                disabled={update.isPending}
                onDismiss={dismissUnresolved}
              />
              <SuggestionSection
                items={extraction.suggestedDefinitions}
                disabled={update.isPending}
                onDismiss={dismissSuggestion}
                addButton={(item) =>
                  canCreateSuggestion(item, extraction) ? (
                    <AddTypeButton suggestion={item} extraction={extraction} />
                  ) : null
                }
              />
              {data.diagnostics.length ? (
                <section>
                  <div className="mb-2 flex items-baseline justify-between gap-2">
                    <div className="section-title">Diagnostics</div>
                    <span className="text-xs text-muted">
                      {blockers} blocking · {data.diagnostics.length - blockers} notes
                    </span>
                  </div>
                  <div className="space-y-1">
                    {[...diagnosticGroups.entries()].map(([code, items]) => (
                      <details
                        key={code}
                        className="rounded border border-line bg-panel-sunken/40 px-2.5 py-1.5"
                      >
                        <summary className="flex cursor-pointer items-center justify-between gap-2 text-xs">
                          <span className="font-mono text-ink-soft">{code}</span>
                          <span className="text-faint">{items.length}</span>
                        </summary>
                        <div className="mt-1.5 max-h-48 space-y-1 overflow-y-auto">
                          {items.map((diagnostic) => (
                            <p
                              key={`${diagnostic.item ?? diagnostic.message}`}
                              className="text-xs leading-relaxed text-muted"
                            >
                              {diagnostic.message}
                            </p>
                          ))}
                        </div>
                      </details>
                    ))}
                  </div>
                </section>
              ) : null}
              {extraction.warnings.length ? (
                <section>
                  <div className="section-title mb-2">Warnings</div>
                  <div className="space-y-1">
                    {extraction.warnings.map((warning) => (
                      <p
                        key={warning}
                        className="rounded border border-warning/20 bg-warning-soft px-2.5 py-1.5 text-xs text-warning"
                      >
                        {warning}
                      </p>
                    ))}
                  </div>
                </section>
              ) : null}
            </>
          )}

          {data.status === 'pending' && !editing ? (
            <FixByText proposalId={data.id} broken={blockers > 0} />
          ) : null}

          {data.status === 'pending' ? (
            <div className="sticky bottom-0 z-10 -mx-6 -mb-6 flex flex-wrap items-center justify-between gap-2 border-t border-line bg-panel-raised px-6 py-4 max-sm:-mx-4 max-sm:-mb-4 max-sm:pb-[calc(1rem+env(safe-area-inset-bottom))] max-sm:pt-3">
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
                              toast.success('Findings discarded')
                              onClose()
                            },
                            onError: (error) => toast.error(error.message),
                          },
                        )
                      }
                    >
                      Discard findings
                    </Button>
                  </>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted">
                  {extraction.entities.length} things · {extraction.relations.length} connections ·{' '}
                  {extraction.claims.length} facts
                </span>
                {blockers > 0 ? (
                  <span className="text-xs text-warning">
                    {blockers} blocking item{blockers === 1 ? '' : 's'}
                  </span>
                ) : !hasSubstance ? (
                  <span className="text-xs text-muted">
                    Nothing left to add. Discard these findings.
                  </span>
                ) : null}
                <Button
                  variant="primary"
                  disabled={approve.isPending || !canApprove}
                  onClick={() =>
                    approve.mutate(data.id, {
                      onSuccess: () => {
                        toast.success('Findings added')
                        onClose()
                      },
                      onError: (error) => toast.error(error.message),
                    })
                  }
                >
                  {approve.isPending ? <Spinner /> : <Check className="h-3.5 w-3.5" />}
                  {needsUnverified ? 'Add as unverified' : 'Add findings'}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
