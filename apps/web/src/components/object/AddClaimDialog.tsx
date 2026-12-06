import type { KnowledgeCommand } from '@datum/contracts'
import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { api } from '../../lib/api'
import { useDefinitions, useSettings } from '../../lib/hooks'
import {
  Button,
  Dialog,
  DialogContent,
  DialogTrigger,
  FieldHint,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Textarea,
} from '../ui'

export function AddClaimDialog({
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
  const [basis, setSource] = React.useState('stated')
  const [modality, setCertainty] = React.useState('actual')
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
      toast.success('Fact added')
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
          Add fact
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Add a fact"
        description="Saved as stated by you. Earlier facts are kept."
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
              <p className="mt-1 text-xs text-warning">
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
                  <FieldHint>A year or a month is fine.</FieldHint>
                </div>
              ) : kind === 'instant' ? (
                <div>
                  <Label>Instant</Label>
                  <Input
                    type="datetime-local"
                    value={textValue}
                    onChange={(event) => setTextValue(event.target.value)}
                  />
                  <FieldHint>Saved with its time zone.</FieldHint>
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
                  <Label>Source</Label>
                  <Select value={basis} onValueChange={setSource}>
                    <SelectTrigger ariaLabel="Source">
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
                  <Label>Certainty</Label>
                  <Select value={modality} onValueChange={setCertainty}>
                    <SelectTrigger ariaLabel="Certainty">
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
          {error ? <p className="text-sm text-danger">{error}</p> : null}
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
