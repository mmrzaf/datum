import type { KnowledgeCommand } from '@datum/contracts'
import * as React from 'react'
import { toast } from 'sonner'
import { api } from '../../lib/api'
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
  }
  onDone: () => void
}): React.ReactElement {
  const [reviseOpen, setReviseOpen] = React.useState(false)
  const [status, setStatus] = React.useState(assertion.status)
  const [modality, setCertainty] = React.useState(assertion.modality)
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
      toast.success('Fact updated')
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
                        {value}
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
                        {value}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label>Note</Label>
              <Input
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Why you’re changing it"
              />
            </div>
            <FieldHint>
              Value substitution and correction are also available through the command API; this
              form covers epistemic status and modality.
            </FieldHint>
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
