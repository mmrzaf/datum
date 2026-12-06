import * as React from 'react'
import { toast } from 'sonner'
import { useCompleteCommitment, useRecordPayment } from '../../lib/hooks'
import { today } from '../../lib/utils'
import { Button, Dialog, DialogContent, DialogTrigger, Input, Label } from '../ui'

export function PaymentDialog({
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
          toast.success('Payment added')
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
          Add payment
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Add a payment"
        description="Applied to this amount owed. The currency must match."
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
          {error ? <p className="text-sm text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={payment.isPending}>
              Add payment
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function CompleteDialog({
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
        description="The completion date is saved in its history."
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
