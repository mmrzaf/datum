import type { KnowledgeCommand } from '@datum/contracts'
import { Link } from '@tanstack/react-router'
import * as React from 'react'
import { toast } from 'sonner'
import { api } from '../../lib/api'
import { modalityLabel, statusLabel } from '../../lib/utils'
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
} from '../ui'
import {
  DATE_HINT,
  editableText,
  isPartialDate,
  periodFrom,
  periodText,
  replacement,
} from './correction'

export function AssertionActions({
  assertion,
  onDone,
}: {
  assertion: {
    id: string
    revision: number
    status: string
    modality: string
    validity: import('@datum/contracts').Validity
    /** Someone else's claim, which the owner can take as their own. */
    assertedBy?: { id: string; label: string }
    /** The owner's own claim of it, once they agreed. */
    agreedAs?: string
    /** A property claim's value, corrected here when it is simple text, a number or a date. */
    value?: import('@datum/contracts').Value
  }
  onDone: () => void
}): React.ReactElement {
  const [reviseOpen, setReviseOpen] = React.useState(false)
  const [status, setStatus] = React.useState(assertion.status)
  const [modality, setCertainty] = React.useState(assertion.modality)
  const [note, setNote] = React.useState('')
  const period = periodText(assertion.validity)
  const [from, setFrom] = React.useState(period.from)
  const [to, setTo] = React.useState(period.to)
  const originalText = editableText(assertion.value)
  const [valueText, setValueText] = React.useState(originalText ?? '')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const revise = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    const dates = [from.trim(), to.trim()]
    const badDate = dates.find((text) => text && !isPartialDate(text))
    if (badDate) {
      setError(`“${badDate}” is not a date.`)
      return
    }
    const newValue = valueText.trim()
    if (originalText !== null && !newValue) {
      setError('A fact needs a value. To remove it, use Retract.')
      return
    }
    if (assertion.value?.kind === 'date' && newValue && !isPartialDate(newValue)) {
      setError(`“${newValue}” is not a date. ${DATE_HINT}`)
      return
    }
    const periodChanged = dates[0] !== period.from || dates[1] !== period.to
    const validity = periodChanged ? periodFrom(dates[0] ?? '', dates[1] ?? '') : null
    setBusy(true)
    try {
      await api.command({
        kind: 'reviseAssertion',
        assertionId: assertion.id,
        expectedRevision: assertion.revision,
        status: status as never,
        modality: modality as never,
        ...(periodChanged ? { validity: validity ?? { kind: 'unknown' } } : {}),
        ...(assertion.value && originalText !== null && newValue !== originalText
          ? { replacementValue: replacement(assertion.value, newValue) }
          : {}),
        ...(note ? { note } : {}),
        evidence: [],
      } as KnowledgeCommand)
      toast.success('Fact updated')
      setReviseOpen(false)
      onDone()
    } catch (mutationError) {
      setError(mutationError instanceof Error ? mutationError.message : String(mutationError))
    } finally {
      setBusy(false)
    }
  }
  const adopt = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.command({
        kind: 'adoptAssertion',
        assertionId: assertion.id,
        expectedRevision: assertion.revision,
      })
      toast.success('Now one of your facts too')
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
      toast.success('Fact removed')
      onDone()
    } catch (mutationError) {
      setError(mutationError instanceof Error ? mutationError.message : String(mutationError))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {assertion.assertedBy ? (
        <span className="text-sm text-muted">{assertion.assertedBy.label} says this</span>
      ) : null}
      {assertion.assertedBy && assertion.agreedAs ? (
        <Link
          to="/objects/$id"
          params={{ id: assertion.agreedAs }}
          className="text-sm font-medium text-accent hover:underline"
        >
          You agree
        </Link>
      ) : assertion.assertedBy ? (
        <Button
          variant="secondary"
          size="sm"
          disabled={busy}
          title="Agreeing records it as yours too, and keeps who said it first."
          onClick={() => void adopt()}
        >
          I agree
        </Button>
      ) : null}
      <Dialog open={reviseOpen} onOpenChange={setReviseOpen}>
        <DialogTrigger asChild>
          <Button variant="secondary" size="sm">
            Revise claim
          </Button>
        </DialogTrigger>
        <DialogContent title="Edit this fact" description="Earlier versions are kept in history.">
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
                        {statusLabel(value)}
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
                        {modalityLabel(value)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            {originalText !== null ? (
              <div>
                <Label htmlFor="revise-value">Value</Label>
                <Input
                  id="revise-value"
                  value={valueText}
                  onChange={(event) => setValueText(event.target.value)}
                />
              </div>
            ) : null}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="revise-from">From</Label>
                <Input
                  id="revise-from"
                  value={from}
                  onChange={(event) => setFrom(event.target.value)}
                  placeholder="2021"
                  inputMode="numeric"
                />
              </div>
              <div>
                <Label htmlFor="revise-to">Until</Label>
                <Input
                  id="revise-to"
                  value={to}
                  onChange={(event) => setTo(event.target.value)}
                  placeholder="2023-06"
                  inputMode="numeric"
                />
              </div>
            </div>
            <FieldHint>{DATE_HINT} Leave both empty when you don’t know.</FieldHint>
            <div>
              <Label htmlFor="revise-note">Note</Label>
              <Input
                id="revise-note"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Why you’re changing it"
              />
            </div>
            <FieldHint>The earlier version stays in the history.</FieldHint>
            {error ? <p className="text-sm text-danger">{error}</p> : null}
            <div className="flex justify-end gap-2">
              <Button onClick={() => setReviseOpen(false)}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={busy}>
                {busy ? <Spinner /> : null}
                Save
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
