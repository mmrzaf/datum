import type { DefinitionDetailView, KnowledgeCommand, ObjectDetail, Value } from '@datum/contracts'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import {
  ArrowLeft,
  BookOpen,
  Download,
  FileText,
  GitBranch,
  Landmark,
  Merge,
  MoreHorizontal,
  PencilLine,
  PenLine,
  Plus,
  Search,
  Sparkles,
  Trash2,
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
  StatusBadge,
  TypeBadge,
  ValueView,
} from '../components/knowledge'
import { ProvenanceDialog } from '../components/ProvenanceDialog'
import { ClarificationPrompt } from '../components/trail/Trail'
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogTrigger,
  DropdownItem,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  EmptyState,
  FieldHint,
  Input,
  Label,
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
import { api, invalidateObject } from '../lib/api'
import {
  useClarifications,
  useCompleteCommitment,
  useDefinitions,
  useFinance,
  useInterpretSource,
  useObject,
  useRecordPayment,
  useSettings,
  useStatus,
} from '../lib/hooks'
import {
  cn,
  formatBytes,
  formatDate,
  formatDateTime,
  kindLabel,
  newIdempotencyKey,
  today,
} from '../lib/utils'

function AddClaimDialog({
  objectId,
  onDone,
}: {
  objectId: string
  onDone: () => void
}): React.ReactElement {
  const definitions = useDefinitions()
  const settings = useSettings()
  const [open, setOpen] = React.useState(false)
  const [propertyKey, setPropertyKey] = React.useState('')
  const [kind, setKind] = React.useState('text')
  const [textValue, setTextValue] = React.useState('')
  const [moneyAmount, setMoneyAmount] = React.useState('')
  const [currency, setCurrency] = React.useState('EUR')
  const [unit, setUnit] = React.useState('')
  const [booleanValue, setBooleanValue] = React.useState('true')
  const [basis, setBasis] = React.useState('stated')
  const [modality, setModality] = React.useState('actual')
  const [validFrom, setValidFrom] = React.useState('')
  const [validTo, setValidTo] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const supportedKinds = new Set([
    'text',
    'boolean',
    'integer',
    'decimal',
    'money',
    'rate',
    'quantity',
    'date',
    'instant',
    'reference',
  ])
  const propertyDefinitions = (definitions.data ?? []).filter(
    (definition) => definition.kind === 'property' && definition.status !== 'retired',
  )
  const selected = propertyDefinitions.find((definition) => definition.key === propertyKey)
  const propertyDetail = useQuery({
    queryKey: ['ontology-property', selected?.id],
    queryFn: () => api.definition(selected?.id ?? ''),
    enabled: !!selected,
  })
  const body = propertyDetail.data?.definition?.body as
    | { valueKinds?: string[]; allowedValues?: string[]; cardinality?: string }
    | undefined
  const declaredKinds = body?.valueKinds ?? ['text']
  const valueKinds = declaredKinds.filter((valueKind) => supportedKinds.has(valueKind))
  const unsupportedKinds = declaredKinds.filter((valueKind) => !supportedKinds.has(valueKind))

  React.useEffect(() => {
    if (valueKinds.length && !valueKinds.includes(kind)) setKind(valueKinds[0] ?? 'text')
  }, [kind, valueKinds])

  React.useEffect(() => {
    if (open && !moneyAmount && settings.data?.baseCurrency) {
      setCurrency(settings.data.baseCurrency)
    }
  }, [open, moneyAmount, settings.data?.baseCurrency])

  const buildValue = (): unknown => {
    switch (kind) {
      case 'text':
        return { kind: 'text', value: textValue }
      case 'boolean':
        return { kind: 'boolean', value: booleanValue === 'true' }
      case 'integer':
        return { kind: 'integer', value: textValue }
      case 'decimal':
        return { kind: 'decimal', value: textValue }
      case 'money':
        return { kind: 'money', amount: moneyAmount, currency }
      case 'rate':
        return { kind: 'rate', amount: moneyAmount, currency, per: unit || 'year' }
      case 'quantity':
        return { kind: 'quantity', amount: moneyAmount, unit: unit || 'unit' }
      case 'date':
        return {
          kind: 'date',
          value: textValue,
          precision: textValue.length === 4 ? 'year' : textValue.length === 7 ? 'month' : 'day',
        }
      case 'instant':
        return { kind: 'instant', value: new Date(textValue).toISOString() }
      case 'reference':
        return { kind: 'reference', id: textValue }
      default:
        return { kind: 'text', value: textValue }
    }
  }

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    if (!propertyKey) {
      setError('Choose a property.')
      return
    }
    if (!valueKinds.length) {
      setError(
        `This property only accepts ${declaredKinds.join(', ')}, which the direct editor does not support yet. Use the API or revise the property.`,
      )
      return
    }
    setBusy(true)
    try {
      const command: KnowledgeCommand = {
        kind: 'recordProperty',
        subjectId: objectId,
        propertyKey,
        value: buildValue() as never,
        basis: basis as never,
        status: 'accepted',
        modality: modality as never,
        polarity: 'positive',
        ...(validFrom || validTo
          ? {
              validity: {
                kind: 'interval' as const,
                ...(validFrom
                  ? { from: { kind: 'date' as const, value: validFrom, precision: 'day' as const } }
                  : {}),
                ...(validTo
                  ? { to: { kind: 'date' as const, value: validTo, precision: 'day' as const } }
                  : {}),
              },
            }
          : {}),
        evidence: [],
      }
      await api.command(command)
      toast.success('Claim recorded')
      setOpen(false)
      setTextValue('')
      setMoneyAmount('')
      onDone()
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
          Add claim
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Add a structured claim"
        description="A direct claim is attributed to you, with its own basis and validity. It does not overwrite earlier claims."
        className="max-w-xl"
      >
        <form className="space-y-4" onSubmit={submit}>
          <div>
            <Label>Property</Label>
            <Select value={propertyKey} onValueChange={setPropertyKey}>
              <SelectTrigger ariaLabel="Property">
                <SelectValue placeholder="Choose a property" />
              </SelectTrigger>
              <SelectContent>
                {propertyDefinitions.map((definition) => (
                  <SelectItem key={definition.key} value={definition.key}>
                    {definition.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selected ? <FieldHint>{selected.description}</FieldHint> : null}
            {unsupportedKinds.length ? (
              <p className="mt-1 text-[11px] text-warning">
                This property also accepts {unsupportedKinds.join(', ')}, which the direct editor
                cannot represent yet.
              </p>
            ) : null}
          </div>
          {propertyKey ? (
            <>
              {valueKinds.length > 1 ? (
                <div>
                  <Label>Value kind</Label>
                  <Select value={kind} onValueChange={setKind}>
                    <SelectTrigger ariaLabel="Value kind">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {valueKinds.map((valueKind) => (
                        <SelectItem key={valueKind} value={valueKind}>
                          {valueKind}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              {body?.allowedValues?.length ? (
                <div>
                  <Label>Value</Label>
                  <Select value={textValue} onValueChange={setTextValue}>
                    <SelectTrigger ariaLabel="Value">
                      <SelectValue placeholder="Choose a value" />
                    </SelectTrigger>
                    <SelectContent>
                      {body.allowedValues.map((value) => (
                        <SelectItem key={value} value={value}>
                          {value}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : kind === 'money' || kind === 'rate' || kind === 'quantity' ? (
                <div className="grid grid-cols-[1fr_110px] gap-3">
                  <div>
                    <Label>Amount</Label>
                    <Input
                      value={moneyAmount}
                      onChange={(event) => setMoneyAmount(event.target.value)}
                      inputMode="decimal"
                      placeholder="240.00"
                    />
                  </div>
                  <div>
                    <Label>{kind === 'quantity' ? 'Unit' : 'Currency'}</Label>
                    {kind === 'quantity' ? (
                      <Input
                        value={unit}
                        onChange={(event) => setUnit(event.target.value)}
                        placeholder="kg"
                      />
                    ) : kind === 'rate' ? (
                      <Select value={unit || 'year'} onValueChange={setUnit}>
                        <SelectTrigger ariaLabel="Rate period">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {['hour', 'day', 'week', 'month', 'year'].map((period) => (
                            <SelectItem key={period} value={period}>
                              / {period}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Input
                        value={currency}
                        onChange={(event) => setCurrency(event.target.value.toUpperCase())}
                        placeholder="EUR"
                      />
                    )}
                  </div>
                </div>
              ) : kind === 'boolean' ? (
                <div>
                  <Label>Value</Label>
                  <Select value={booleanValue} onValueChange={setBooleanValue}>
                    <SelectTrigger ariaLabel="Boolean value">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="true">true</SelectItem>
                      <SelectItem value="false">false</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              ) : kind === 'date' ? (
                <div>
                  <Label>Date</Label>
                  <Input
                    value={textValue}
                    onChange={(event) => setTextValue(event.target.value)}
                    placeholder="2026-12-15, 2026-12, or 2026"
                  />
                  <FieldHint>
                    Partial dates are real: a year stays a year and a month stays a month.
                  </FieldHint>
                </div>
              ) : kind === 'instant' ? (
                <div>
                  <Label>Instant</Label>
                  <Input
                    type="datetime-local"
                    value={textValue}
                    onChange={(event) => setTextValue(event.target.value)}
                  />
                  <FieldHint>The value is stored with an explicit UTC offset.</FieldHint>
                </div>
              ) : (
                <div>
                  <Label>{kind === 'reference' ? 'Object ID' : 'Value'}</Label>
                  {kind === 'text' ? (
                    <Textarea
                      rows={3}
                      value={textValue}
                      onChange={(event) => setTextValue(event.target.value)}
                    />
                  ) : (
                    <Input
                      value={textValue}
                      onChange={(event) => setTextValue(event.target.value)}
                      placeholder={kind === 'reference' ? 'UUID of an existing object' : ''}
                    />
                  )}
                </div>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label>Basis</Label>
                  <Select value={basis} onValueChange={setBasis}>
                    <SelectTrigger ariaLabel="Basis">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {['stated', 'observed', 'reported', 'assumed', 'inferred'].map((option) => (
                        <SelectItem key={option} value={option}>
                          {option}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Modality</Label>
                  <Select value={modality} onValueChange={setModality}>
                    <SelectTrigger ariaLabel="Modality">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {['actual', 'possible', 'intended', 'desired', 'hypothetical'].map(
                        (option) => (
                          <SelectItem key={option} value={option}>
                            {option}
                          </SelectItem>
                        ),
                      )}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Valid from (optional)</Label>
                  <Input
                    type="date"
                    value={validFrom}
                    onChange={(event) => setValidFrom(event.target.value)}
                  />
                </div>
                <div>
                  <Label>Valid to (optional)</Label>
                  <Input
                    type="date"
                    value={validTo}
                    onChange={(event) => setValidTo(event.target.value)}
                  />
                </div>
              </div>
            </>
          ) : null}
          {error ? <p className="text-[12px] text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              type="submit"
              variant="primary"
              disabled={busy || !propertyKey || !valueKinds.length}
            >
              {busy ? <Spinner /> : null}
              Record claim
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function MergeDialog({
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
      toast.success('Identities merged')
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
          Merge identity
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Merge this identity"
        description="Merge only when two records clearly describe the same entity. The operation is recorded and can be reversed."
        className="max-w-xl"
      >
        <div className="space-y-4">
          <div>
            <Label>Find the surviving identity</Label>
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-faint" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search another entity"
                aria-label="Search another entity to merge into"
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
                      'flex w-full items-center justify-between rounded px-2 py-2 text-left text-[12.5px]',
                      targetId === hit.id
                        ? 'bg-accent-soft text-accent'
                        : 'text-ink-soft hover:bg-panel-sunken',
                    )}
                  >
                    <span>{hit.label}</span>
                    <span className="text-[10px] text-faint">{hit.typeKeys.join(', ')}</span>
                  </button>
                ))}
            </div>
          ) : query.length > 1 ? (
            <p className="text-[12px] text-muted">
              No candidate found. Try another name or leave unresolved.
            </p>
          ) : null}
          {preview.data ? (
            <div className="rounded-lg border border-line bg-panel-sunken/50 p-3.5">
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="text-ink">{preview.data.from.label}</span>
                <span className="text-faint">→</span>
                <span className="text-ink">{preview.data.into.label}</span>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-1 text-[11px] text-muted sm:grid-cols-4">
                <span>{preview.data.counts.assertions} claims</span>
                <span>{preview.data.counts.aliases} aliases</span>
                <span>{preview.data.counts.relationParticipants} roles</span>
                <span>{preview.data.counts.perspectives} perspectives</span>
              </div>
              {preview.data.warnings.map((warning) => (
                <p key={warning} className="mt-2 text-[11px] text-warning">
                  {warning}
                </p>
              ))}
            </div>
          ) : null}
          {error ? <p className="text-[12px] text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="danger" disabled={!targetId || busy} onClick={() => void submit()}>
              {busy ? <Spinner /> : null}
              Merge into surviving identity
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function AssertionActions({
  assertion,
  onDone,
}: {
  assertion: {
    id: string
    revision: number
    status: string
    modality: string
    validity: import('@datum/contracts').Validity
  }
  onDone: () => void
}): React.ReactElement {
  const [reviseOpen, setReviseOpen] = React.useState(false)
  const [status, setStatus] = React.useState(assertion.status)
  const [modality, setModality] = React.useState(assertion.modality)
  const [note, setNote] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const revise = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api.command({
        kind: 'reviseAssertion',
        assertionId: assertion.id,
        expectedRevision: assertion.revision,
        status: status as never,
        modality: modality as never,
        ...(note ? { note } : {}),
        evidence: [],
      } as KnowledgeCommand)
      toast.success('Claim revised')
      setReviseOpen(false)
      onDone()
    } catch (mutationError) {
      setError(mutationError instanceof Error ? mutationError.message : String(mutationError))
    } finally {
      setBusy(false)
    }
  }
  const retract = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.command({
        kind: 'retractAssertion',
        assertionId: assertion.id,
        expectedRevision: assertion.revision,
        reason: 'Retracted by the owner from the claim page',
      })
      toast.success('Claim retracted')
      onDone()
    } catch (mutationError) {
      setError(mutationError instanceof Error ? mutationError.message : String(mutationError))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Dialog open={reviseOpen} onOpenChange={setReviseOpen}>
        <DialogTrigger asChild>
          <Button variant="secondary" size="sm">
            Revise claim
          </Button>
        </DialogTrigger>
        <DialogContent
          title="Revise this claim"
          description="A revision preserves the prior record. Changing status or modality does not erase history."
        >
          <form className="space-y-4" onSubmit={revise}>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label>Status</Label>
                <Select value={status} onValueChange={setStatus}>
                  <SelectTrigger ariaLabel="Status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {['accepted', 'unverified', 'disputed', 'retracted'].map((value) => (
                      <SelectItem key={value} value={value}>
                        {value}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Modality</Label>
                <Select value={modality} onValueChange={setModality}>
                  <SelectTrigger ariaLabel="Modality">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {[
                      'actual',
                      'possible',
                      'intended',
                      'desired',
                      'hypothetical',
                      'normative',
                      'counterfactual',
                    ].map((value) => (
                      <SelectItem key={value} value={value}>
                        {value}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label>Reason / note</Label>
              <Input
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Why the owner is revising it"
              />
            </div>
            <FieldHint>
              Value substitution and correction are also available through the command API; this
              form covers epistemic status and modality.
            </FieldHint>
            {error ? <p className="text-[12px] text-danger">{error}</p> : null}
            <div className="flex justify-end gap-2">
              <Button onClick={() => setReviseOpen(false)}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={busy}>
                {busy ? <Spinner /> : null}
                Save revision
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      <Button
        variant="ghost"
        size="sm"
        className="text-danger"
        disabled={busy}
        onClick={() => void retract()}
      >
        {busy ? <Spinner /> : null}
        Retract
      </Button>
    </div>
  )
}

function SplitDialog({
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
      toast.success('Identity split')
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
          Split identity
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Split ${object.label}`}
        description="Create a new identity and move selected claims to it. Earlier revisions remain in history; post-split identity choices are explicit."
        className="max-w-xl"
      >
        <div className="space-y-4">
          <div>
            <Label>New identity label</Label>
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
            <Label>Claims to move</Label>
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
                <p className="text-[12px] text-muted">No current claims to move.</p>
              )}
            </div>
          </div>
          {error ? <p className="text-[12px] text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!label.trim() || busy}
              onClick={() => void submit()}
            >
              {busy ? <Spinner /> : null}
              Split identity
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function DeleteDialog({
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
        description="Deletion removes canonical dependents, evidence, derived indexes and audit payloads under Datum’s control. Offline backups remain governed by their retention policy."
      >
        {preview.isLoading ? (
          <Spinner />
        ) : preview.data ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-4">
              {Object.entries(preview.data.counts).map(([key, value]) => (
                <div key={key} className="rounded border border-line bg-panel-sunken px-2.5 py-2">
                  <div className="font-mono text-[15px] text-ink">{value}</div>
                  <div className="text-[10px] uppercase tracking-wide text-faint">{key}</div>
                </div>
              ))}
            </div>
            {preview.data.warnings.map((warning) => (
              <p
                key={warning}
                className="rounded border border-warning/25 bg-warning-soft px-3 py-2 text-[11.5px] text-warning"
              >
                {warning}
              </p>
            ))}
            <Checkbox
              checked={confirm}
              onCheckedChange={setConfirm}
              label="I understand this is permanent and includes dependent claims and evidence."
            />
            {error ? <p className="text-[12px] text-danger">{error}</p> : null}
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
          <p className="text-[12px] text-danger">{preview.error?.message}</p>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function DefinitionBody({
  definition,
}: {
  definition: DefinitionDetailView
}): React.ReactElement {
  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-md border border-line bg-panel-sunken px-3 py-2">
          <div className="text-[10px] uppercase tracking-wide text-faint">Stable key</div>
          <div className="mt-1 font-mono text-[12px] text-ink">{definition.key}</div>
        </div>
        <div className="rounded-md border border-line bg-panel-sunken px-3 py-2">
          <div className="text-[10px] uppercase tracking-wide text-faint">Kind</div>
          <div className="mt-1 text-[12px] text-ink">{definition.kind.replace('_', ' ')}</div>
        </div>
        <div className="rounded-md border border-line bg-panel-sunken px-3 py-2">
          <div className="text-[10px] uppercase tracking-wide text-faint">Current revision</div>
          <div className="mt-1 font-mono text-[12px] text-ink">r{definition.revision}</div>
        </div>
      </div>
      {definition.parents.length ? (
        <div>
          <SectionHeading title="Inherits from" />
          <div className="flex flex-wrap gap-1.5">
            {definition.parents.map((parent) => (
              <Badge key={parent} tone="outline">
                {parent}
              </Badge>
            ))}
          </div>
        </div>
      ) : null}
      {definition.roleDescriptions.length ? (
        <div>
          <SectionHeading title="Roles" />
          <div className="divide-y divide-line rounded-md border border-line">
            {definition.roleDescriptions.map((role) => (
              <div key={role.key} className="px-3 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-medium text-ink">{role.label}</span>
                  <Badge tone="outline">{role.cardinality}</Badge>
                </div>
                {role.description ? (
                  <p className="mt-1 text-[11.5px] text-muted">{role.description}</p>
                ) : null}
                {role.accepts.length ? (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {role.accepts.map((accept) => (
                      <span key={accept} className="font-mono text-[10px] text-faint">
                        {accept}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {definition.propertySuggestions.length ? (
        <div>
          <SectionHeading title="Expected properties" />
          <div className="flex flex-wrap gap-1.5">
            {definition.propertySuggestions.map((property) => (
              <Badge key={property.key} tone="neutral">
                {property.label} · {property.valueKinds.join('/')}
              </Badge>
            ))}
          </div>
        </div>
      ) : null}
      <div>
        <SectionHeading title="Revisions" />
        <div className="divide-y divide-line rounded-md border border-line">
          {definition.revisions.map((revision) => (
            <div key={revision.id} className="flex items-start justify-between gap-3 px-3 py-2.5">
              <div>
                <div className="text-[12.5px] text-ink">
                  r{revision.revision} · {revision.label}
                </div>
                <div className="text-[11px] text-muted">{revision.note ?? 'No note'}</div>
              </div>
              <div className="shrink-0 text-right">
                <StatusBadge status={revision.status} />
                <div className="mt-1 text-[10px] text-faint">{formatDate(revision.changedAt)}</div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function SourceBody({ detail }: { detail: ObjectDetail }): React.ReactElement | null {
  const [expanded, setExpanded] = React.useState(false)
  const clarifications = useClarifications()
  if (!detail.source) return null
  const openQuestions = (clarifications.data ?? []).filter(
    (clarification) => clarification.sourceId === detail.object.id,
  )
  const content = detail.source.content
  const previewLimit = 4_000
  const shown =
    expanded || content.length <= previewLimit ? content : content.slice(0, previewLimit)
  return (
    <div className="space-y-5">
      <div className="rounded-lg border border-line bg-panel-sunken/60 p-4">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <Badge tone="outline">{detail.source.kind}</Badge>
          <span className="text-[10.5px] text-faint">
            {formatDateTime(detail.source.recordedAt)}
          </span>
          <span className="font-mono text-[10px] text-faint">
            {detail.source.contentHash.slice(0, 12)}
          </span>
        </div>
        <p className="whitespace-pre-wrap break-words text-[14px] leading-[1.72] text-ink-soft">
          {shown}
          {!expanded && content.length > previewLimit ? '…' : ''}
        </p>
        {content.length > previewLimit ? (
          <Button
            variant="ghost"
            size="sm"
            className="mt-2 px-0"
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? 'Show less' : `Show all ${content.length.toLocaleString()} characters`}
          </Button>
        ) : null}
      </div>
      {detail.source.attachments.length ? (
        <div>
          <SectionHeading title="Attachments" />
          <div className="divide-y divide-line rounded-lg border border-line">
            {detail.source.attachments.map((attachment) => (
              <a
                key={attachment.id}
                href={`/api/artifacts/${attachment.id}`}
                className="flex items-center gap-2.5 px-3 py-2.5 text-[12.5px] text-ink-soft hover:bg-panel-sunken/50 hover:text-ink"
              >
                <FileText className="h-3.5 w-3.5 text-faint" />
                <span className="min-w-0 flex-1 truncate">{attachment.filename}</span>
                <span className="text-[10.5px] text-faint">{formatBytes(attachment.size)}</span>
                <Download className="h-3.5 w-3.5 text-faint" />
              </a>
            ))}
          </div>
        </div>
      ) : null}
      {openQuestions.length ? (
        <div>
          <SectionHeading title="Questions" />
          <div className="border-l border-brass/50 pl-3.5">
            {openQuestions.map((question) => (
              <ClarificationPrompt key={question.id} clarification={question} />
            ))}
          </div>
        </div>
      ) : null}
      <div>
        <SectionHeading title="Interpretation" />
        {detail.source.attempts.length ? (
          <div className="space-y-2">
            {detail.source.attempts.map((attempt) => (
              <div
                key={attempt.id}
                className="flex items-center justify-between rounded-md border border-line px-3 py-2 text-[12px]"
              >
                <span className="text-ink-soft">
                  {attempt.provider ?? 'no model'} · {attempt.status}
                </span>
                <span className="text-[10.5px] text-faint">
                  {formatDateTime(attempt.startedAt)}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[12.5px] text-muted">This capture has no interpretation attempt.</p>
        )}
        {detail.source.proposal ? (
          <Link
            to="/review"
            search={{ proposal: detail.source.proposal.id }}
            className="mt-2 inline-block text-[12px] text-brass hover:underline"
          >
            Open proposal · {detail.source.proposal.status}
          </Link>
        ) : null}
      </div>
    </div>
  )
}

function PaymentDialog({
  obligationId,
  suggestedAmount,
  currency,
  onDone,
}: {
  obligationId: string
  suggestedAmount: string
  currency: string
  onDone: () => void
}): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const [amount, setAmount] = React.useState(suggestedAmount)
  const [paidAt, setPaidAt] = React.useState(today())
  const [note, setNote] = React.useState('')
  const [error, setError] = React.useState<string | null>(null)
  const payment = useRecordPayment()
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) {
      setError('Enter a positive amount.')
      return
    }
    payment.mutate(
      {
        obligationId,
        amount: { kind: 'money', amount, currency },
        paidAt,
        ...(note.trim() ? { note: note.trim() } : {}),
      },
      {
        onSuccess: () => {
          toast.success('Payment recorded')
          setOpen(false)
          setNote('')
          onDone()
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
        if (next) {
          setAmount(suggestedAmount)
          setPaidAt(today())
          setError(null)
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm">
          Record payment
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Record a payment"
        description="The payment is allocated against this obligation. The currency must match."
      >
        <form className="space-y-4" onSubmit={submit}>
          <div className="grid gap-3 sm:grid-cols-[1fr_100px]">
            <div>
              <Label htmlFor="payment-amount">Amount</Label>
              <Input
                id="payment-amount"
                inputMode="decimal"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                placeholder="100.00"
              />
            </div>
            <div>
              <Label htmlFor="payment-currency">Currency</Label>
              <Input id="payment-currency" value={currency} readOnly className="font-mono" />
            </div>
          </div>
          <div>
            <Label htmlFor="payment-date">Paid on</Label>
            <Input
              id="payment-date"
              type="date"
              value={paidAt}
              onChange={(event) => setPaidAt(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="payment-note">Note (optional)</Label>
            <Input
              id="payment-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Bank transfer"
            />
          </div>
          {error ? <p className="text-[12px] text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={payment.isPending}>
              Record payment
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function CompleteDialog({
  objectId,
  label,
  onDone,
}: {
  objectId: string
  label: string
  onDone: () => void
}): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const [completedAt, setCompletedAt] = React.useState(today())
  const [note, setNote] = React.useState('')
  const complete = useCompleteCommitment()
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    complete.mutate(
      { id: objectId, completedAt, ...(note.trim() ? { note: note.trim() } : {}) },
      {
        onSuccess: () => {
          toast.success(`${label} completed`)
          setOpen(false)
          setNote('')
          onDone()
        },
        onError: (error) => toast.error(error.message),
      },
    )
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm">
          Mark complete
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Complete ${label}`}
        description="Completion is recorded as a claim with time and history."
      >
        <form className="space-y-4" onSubmit={submit}>
          <div>
            <Label htmlFor="completed-at">Completed on</Label>
            <Input
              id="completed-at"
              type="date"
              value={completedAt}
              onChange={(event) => setCompletedAt(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="completed-note">Note (optional)</Label>
            <Input
              id="completed-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={complete.isPending}>
              Mark complete
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export type RoleTarget = { id: string; label: string }

function RolePicker({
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
          {role.label} <span className="font-mono text-[10px] text-faint">{role.key}</span>
        </Label>
        {selected ? (
          <button
            type="button"
            className="text-[10.5px] text-brass hover:underline"
            onClick={() => onSelect(null)}
          >
            Change
          </button>
        ) : null}
      </div>
      {selected ? (
        <div className="mt-2 flex items-center gap-2 text-[12.5px] text-ink">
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
        <p className="mt-1 text-[10.5px] text-faint">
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
              className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[12px] text-ink-soft hover:bg-panel-sunken"
            >
              <span>{hit.label}</span>
              <span className="text-[10px] text-faint">{hit.typeKeys.join(', ')}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function ReviseRelationDialog({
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
      toast.success('Relation participants revised')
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
          Revise participants
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Revise ${relation.typeLabel}`}
        description="A new relation revision is recorded; earlier revisions and their historical participants remain intact."
        className="max-w-xl"
      >
        <form className="space-y-4" onSubmit={submit}>
          {duplicateRoles.size ? (
            <p className="text-[12px] text-warning">
              This relation uses multi-valued roles. The direct editor preserves one participant per
              role; use the SDK reviseRelation command to change all participants explicitly.
            </p>
          ) : null}
          {roles.map((role) => (
            <div key={role.key}>
              {literals.has(role.key) ? (
                <div className="rounded-md border border-line p-3">
                  <Label className="mb-0">{role.label}</Label>
                  <p className="mt-2 text-[12.5px] text-ink-soft">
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
          {error ? <p className="text-[12px] text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              type="submit"
              variant="primary"
              disabled={busy || !roles.length || duplicateRoles.size > 0}
            >
              {busy ? <Spinner /> : null}
              Record revision
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function AddRelationDialog({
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
      setError('Choose a relation type.')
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
      toast.success('Relation recorded')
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
          Add relation
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Connect ${object.label}`}
        description="Choose a relation type, then a target for each named role. The relation is a first-class record, not a pair of duplicate edges."
        className="max-w-xl"
      >
        <form className="space-y-4" onSubmit={submit}>
          <div>
            <Label htmlFor="relation-type">Relation type</Label>
            <Select
              value={typeId}
              onValueChange={(value) => {
                const definition = relationTypes.find((item) => item.id === value)
                setTypeId(value)
                setTypeKey(definition?.key ?? '')
                setTargets({})
              }}
            >
              <SelectTrigger ariaLabel="Relation type">
                <SelectValue placeholder="Choose a relation type" />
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
          {error ? <p className="text-[12px] text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={busy || !typeKey || !roles.length}>
              {busy ? <Spinner /> : null}
              Record relation
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function ObjectPage(): React.ReactElement {
  const { id } = useParams({ from: '/objects/$id' })
  const detail = useObject(id)
  const status = useStatus()
  const interpret = useInterpretSource()
  const finance = useFinance()
  const navigate = useNavigate()
  const [adding, setAdding] = React.useState(false)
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
          title="Object not found"
          description={detail.error?.message ?? 'It may have been deleted.'}
          action={
            <Link to="/browse" className="text-[12.5px] text-brass hover:underline">
              Browse objects →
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
          className="inline-flex items-center gap-1 text-[11.5px] text-muted hover:text-ink"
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
              <h1 className="display mt-2 break-words text-[32px] leading-tight text-ink">
                {object.label}
              </h1>
              <p className="mt-1 text-[11.5px] text-faint">
                {kindLabel(object.kind)}
                {object.subtitle ? ` · ${object.subtitle}` : ''} · created{' '}
                {formatDate(object.createdAt)}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => setAdding((value) => !value)}>
              <PenLine className="h-3.5 w-3.5" />
              Add to this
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
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void navigate({ to: '/foundation', search: { context: object.id } })}
            >
              <Landmark className="h-3.5 w-3.5" />
              Long history
            </Button>
            {isEntity || object.kind === 'relation' ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void navigate({ to: '/graph', search: { focus: object.id } })}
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
                    onSuccess: () => toast.success('Interpretation queued'),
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
                Edit definition
              </Button>
            ) : isAssertion && data.assertion ? (
              <AssertionActions
                assertion={{
                  id: object.id,
                  revision: data.assertion.revision,
                  status: data.assertion.revisions[0]?.status ?? 'accepted',
                  modality: data.assertion.revisions[0]?.modality ?? 'actual',
                  validity: data.assertion.revisions[0]?.validity ?? { kind: 'unknown' },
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
                  Copy identifier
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
            submitLabel="Save to this object"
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
        <div className="mb-5 rounded-md border border-warning/25 bg-warning-soft px-3 py-2.5 text-[12px] text-warning">
          This identity was merged into{' '}
          <Link to="/objects/$id" params={{ id: data.entity.mergedInto.id }} className="underline">
            {data.entity.mergedInto.label}
          </Link>
          . Claims and relations resolve to the surviving identity. Unmerge from the surviving
          object if this was a mistake.
        </div>
      ) : null}

      <Tabs defaultValue="overview">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          {isEntity ? <TabsTrigger value="dossier">Dossier</TabsTrigger> : null}
          <TabsTrigger value="connections">
            Connections{' '}
            {data.relations.length ? (
              <span className="ml-1 text-faint">{data.relations.length}</span>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="evidence">
            Evidence{' '}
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
                      <div className="text-[13px] font-medium text-ink">
                        {data.assertion.summary}
                      </div>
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
                    <SectionHeading title="Revisions" />
                    <AssertionList assertions={data.assertion.revisions} />
                  </div>
                </div>
              ) : null}
              {isEntity ? (
                <>
                  {data.entity?.description ? (
                    <section>
                      <SectionHeading title="Description" />
                      <p className="whitespace-pre-wrap text-[14px] leading-[1.7] text-ink-soft">
                        {data.entity.description}
                      </p>
                    </section>
                  ) : null}
                  <section>
                    <SectionHeading title="Claims" />
                    <PropertyList claims={visibleProperties} onWhy={setWhyId} />
                  </section>
                </>
              ) : null}
              {object.kind === 'relation' && data.relation ? (
                <section className="space-y-4">
                  <div className="rounded-lg border border-line bg-panel">
                    <div className="border-b border-line px-4 py-3">
                      <div className="text-[13px] font-medium text-ink">
                        {data.relation.typeLabel}
                      </div>
                      <div className="mt-1 text-[11px] text-faint">
                        definition revision {data.relation.definitionRevision}
                      </div>
                    </div>
                    <div className="divide-y divide-line">
                      {data.relation.roles.map((role) => (
                        <div
                          key={`${role.roleKey}-${role.display}`}
                          className="flex items-center justify-between gap-3 px-4 py-2.5"
                        >
                          <span className="text-[11.5px] uppercase tracking-wide text-faint">
                            {role.roleLabel}
                          </span>
                          <span className="text-[12.5px] text-ink-soft">
                            {role.object ? (
                              <Link
                                to="/objects/$id"
                                params={{ id: role.object.id }}
                                className="hover:text-brass"
                              >
                                {role.object.label}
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
                    <SectionHeading title="Existence claim" />
                    {data.relation.existence ? (
                      <AssertionList assertions={[data.relation.existence]} />
                    ) : (
                      <p className="text-[12px] text-muted">
                        No accepted relation-existence claim is visible; the relation structure is
                        recorded but its existence is not asserted in this view.
                      </p>
                    )}
                  </div>
                </section>
              ) : null}
              {isSource ? (
                <section>
                  <SectionHeading title="Claims supported by this capture" />
                  <PropertyList
                    claims={data.properties}
                    empty="No property claims are directly attached to the source object. Extracted claims link through evidence."
                    onWhy={setWhyId}
                  />
                </section>
              ) : null}
            </div>
            <aside className="space-y-4">
              <div className="surface p-4">
                <div className="eyebrow">Identity</div>
                <div className="mt-2 space-y-1.5 text-[11.5px]">
                  <div className="flex justify-between gap-2">
                    <span className="text-muted">ID</span>
                    <button
                      type="button"
                      onClick={() => void navigator.clipboard.writeText(object.id)}
                      className="truncate font-mono text-[10px] text-ink-soft hover:text-brass"
                    >
                      {object.id.slice(0, 18)}…
                    </button>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted">Claims</span>
                    <span className="font-mono text-ink-soft">{data.assertions.length}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted">Relations</span>
                    <span className="font-mono text-ink-soft">{data.relations.length}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted">Evidence</span>
                    <span className="font-mono text-ink-soft">{data.evidence.length}</span>
                  </div>
                </div>
              </div>
              {isEntity ? (
                <div className="surface p-4">
                  <div className="eyebrow">Actions</div>
                  <div className="mt-3 flex flex-col items-start gap-2">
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
                      onDeleted={() => void navigate({ to: '/browse' })}
                    />
                  </div>
                  <p className="mt-3 text-[10.5px] leading-relaxed text-faint">
                    Merge is reversible. Deletion is not.
                  </p>
                </div>
              ) : (
                <div className="surface p-4">
                  <div className="eyebrow">Delete</div>
                  <div className="mt-3">
                    <DeleteDialog
                      objectId={object.id}
                      label={object.label}
                      onDeleted={() => void navigate({ to: '/browse' })}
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
                title="No connections recorded"
                description="Relations are explicit and role-based. Co-mention does not create a connection."
                action={
                  <Link to="/graph" className="text-[12.5px] text-brass hover:underline">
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
                  <span className="absolute -left-[25px] top-1.5 h-2 w-2 rounded-full border border-canvas bg-brass" />
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12.5px] text-ink">{entry.summary}</span>
                    <Badge tone="outline">{entry.kind}</Badge>
                    <span className="text-[10.5px] text-faint">{formatDateTime(entry.at)}</span>
                    <span className="font-mono text-[10px] text-faint">#{entry.seq}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[12.5px] text-muted">No recorded changes for this object.</p>
          )}
        </TabsContent>
      </Tabs>

      {isAssertion && data.assertion ? null : (
        <div className="mt-10 border-t border-line pt-5">
          <div className="eyebrow mb-2">All claims about this object</div>
          <AssertionList assertions={data.assertions} />
        </div>
      )}
      <ProvenanceDialog assertionId={whyId} onClose={() => setWhyId(null)} />
    </div>
  )
}
