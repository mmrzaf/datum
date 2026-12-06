import type { CalendarFeedToken } from '@datum/contracts'
import { useNavigate } from '@tanstack/react-router'
import { CalendarClock, Copy, KeyRound, LogOut, RefreshCw, ShieldCheck } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { api } from '../../lib/api'
import { useCreateCalendarToken, useCreateToken, useLogout } from '../../lib/hooks'
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogTrigger,
  FieldHint,
  Input,
  Label,
  Spinner,
} from '../ui'

export function PasswordDialog(): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const [currentPassword, setCurrentPassword] = React.useState('')
  const [newPassword, setNewPassword] = React.useState('')
  const [confirm, setConfirm] = React.useState('')
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    if (newPassword !== confirm) {
      setError('The new passwords don’t match.')
      return
    }
    setBusy(true)
    try {
      await api.changePassword(currentPassword, newPassword)
      toast.success('Password changed. Other sessions and tokens were signed out.')
      setOpen(false)
      setCurrentPassword('')
      setNewPassword('')
      setConfirm('')
    } catch (mutationError) {
      setError(mutationError instanceof Error ? mutationError.message : String(mutationError))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <ShieldCheck className="h-3.5 w-3.5" />
          Change password
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Change password"
        description="Other browsers and all API tokens will be signed out."
      >
        <form className="space-y-4" onSubmit={submit}>
          <div>
            <Label>Current password</Label>
            <Input
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              required
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label>New password</Label>
              <Input
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                required
              />
            </div>
            <div>
              <Label>Confirm</Label>
              <Input
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                required
              />
            </div>
          </div>
          {error ? <p className="text-sm text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={busy || newPassword.length < 10}>
              {busy ? <Spinner /> : null}
              Change password
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function SignOutButton(): React.ReactElement {
  const logout = useLogout()
  const navigate = useNavigate()
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={logout.isPending}
      onClick={() =>
        logout.mutate(undefined, {
          onSuccess: () => void navigate({ to: '/login', replace: true }),
          onError: (error) => toast.error(error.message),
        })
      }
    >
      {logout.isPending ? <Spinner /> : <LogOut className="h-3.5 w-3.5" />}
      Sign out
    </Button>
  )
}

export function TokenDialog(): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const [name, setName] = React.useState('')
  const [scopes, setScopes] = React.useState<string[]>(['read'])
  const [days, setDays] = React.useState('365')
  const [plaintext, setPlaintext] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const create = useCreateToken()
  const parsedDays = Number(days)
  const daysValid = days.trim() === '' || (Number.isInteger(parsedDays) && parsedDays >= 0)
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    if (!name.trim()) {
      setError('A token name is required.')
      return
    }
    if (!scopes.length) {
      setError('Choose at least one permission.')
      return
    }
    if (!daysValid) {
      setError('Expiry must be a whole number of days, or 0 for none.')
      return
    }
    create.mutate(
      {
        name: name.trim(),
        scopes: scopes as Array<'read' | 'propose'>,
        ...(parsedDays > 0 ? { expiresInDays: parsedDays } : {}),
      },
      {
        onSuccess: (result) => setPlaintext(result.plaintextToken),
        onError: (mutationError) => toast.error(mutationError.message),
      },
    )
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setPlaintext(null)
          setName('')
          setError(null)
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm">
          <KeyRound className="h-3.5 w-3.5" />
          New token
        </Button>
      </DialogTrigger>
      <DialogContent
        title={plaintext ? 'Token created' : 'New API token'}
        description="Tokens can read, or read and add notes. They can’t change or delete existing information."
      >
        {plaintext ? (
          <div className="space-y-4">
            <div className="rounded-md border border-success/25 bg-success-soft p-3">
              <p className="text-xs text-success">Copy this token now. It won’t be shown again.</p>
              <code className="mt-2 block break-all rounded bg-panel-raised px-2 py-2 font-mono text-xs text-ink">
                {plaintext}
              </code>
            </div>
            <div className="flex justify-end">
              <Button variant="primary" onClick={() => setOpen(false)}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <form className="space-y-4" onSubmit={submit}>
            <div>
              <Label htmlFor="token-name">Name</Label>
              <Input
                id="token-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="CLI on laptop"
                autoFocus
              />
            </div>
            <div>
              <Label>Permissions</Label>
              <div className="space-y-2">
                <Checkbox
                  checked={scopes.includes('read')}
                  onCheckedChange={(checked) =>
                    setScopes((current) =>
                      checked
                        ? [...new Set([...current, 'read'])]
                        : current.filter((scope) => scope !== 'read'),
                    )
                  }
                  label="Read: search and look things up"
                />
                <Checkbox
                  checked={scopes.includes('propose')}
                  onCheckedChange={(checked) =>
                    setScopes((current) =>
                      checked
                        ? [...new Set([...current, 'propose'])]
                        : current.filter((scope) => scope !== 'propose'),
                    )
                  }
                  label="Add: save notes and ask questions"
                />
              </div>
            </div>
            <div>
              <Label>Expires in days</Label>
              <Input
                value={days}
                onChange={(event) => setDays(event.target.value)}
                inputMode="numeric"
              />
              <FieldHint>0 means it never expires. You can revoke it at any time.</FieldHint>
            </div>
            {error ? <p className="text-sm text-danger">{error}</p> : null}
            <div className="flex justify-end gap-2">
              <Button onClick={() => setOpen(false)}>Cancel</Button>
              <Button
                type="submit"
                variant="primary"
                disabled={create.isPending || !name.trim() || !scopes.length || !daysValid}
              >
                {create.isPending ? <Spinner /> : null}
                Create token
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function CalendarFeedSection(): React.ReactElement {
  const create = useCreateCalendarToken()
  const [feed, setFeed] = React.useState<CalendarFeedToken | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const generate = () => {
    setError(null)
    create.mutate(undefined, {
      onSuccess: (token) => setFeed(token),
      onError: (mutationError) => setError(mutationError.message),
    })
  }
  return (
    <section className="surface p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-ink">Calendar feed</h2>
        </div>
        <CalendarClock className="h-5 w-5 text-faint" />
      </div>
      <p className="mt-2 text-xs leading-relaxed text-muted">
        Subscribe in a calendar app to see open tasks, promises and payments due as all-day events.
        The feed is read-only.
      </p>
      <div className="mt-4">
        <Button variant="secondary" size="sm" onClick={generate} disabled={create.isPending}>
          {create.isPending ? <Spinner /> : <RefreshCw className="h-3.5 w-3.5" />}
          {feed ? 'Rotate feed link' : 'Create feed link'}
        </Button>
      </div>
      {error ? <p className="mt-2 text-xs text-danger">{error}</p> : null}
      {feed ? (
        <div className="mt-3 rounded-md border border-success/25 bg-success-soft p-3">
          <p className="text-xs text-success">
            Copy this link now. Creating a new link turns off the old one.
          </p>
          <code className="mt-2 block break-all rounded bg-panel-raised px-2 py-2 font-mono text-xs text-ink">
            {feed.url}
          </code>
          <div className="mt-2 flex justify-end">
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                void navigator.clipboard.writeText(feed.url).then(() => toast.success('Copied'))
              }
            >
              <Copy className="h-3.5 w-3.5" />
              Copy link
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  )
}
