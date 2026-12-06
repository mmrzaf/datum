import type { CalendarFeedToken } from '@datum/contracts'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  Bot,
  CalendarClock,
  Check,
  Copy,
  Database,
  Download,
  KeyRound,
  LogOut,
  RefreshCw,
  Server,
  ShieldCheck,
  Upload,
} from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogTrigger,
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
  Switch,
} from '../components/ui'
import { api, queryClient } from '../lib/api'
import {
  useCancelJob,
  useCreateCalendarToken,
  useCreateToken,
  useJobs,
  useLogout,
  useRetryJob,
  useRevokeToken,
  useSettings,
  useStatus,
  useTokens,
  useUpdateSettings,
} from '../lib/hooks'
import { formatDate, formatDateTime } from '../lib/utils'

const TIMEZONES = [
  'Europe/Berlin',
  'Europe/London',
  'Europe/Paris',
  'Europe/Madrid',
  'Europe/Rome',
  'Europe/Istanbul',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Asia/Tehran',
  'Asia/Dubai',
  'Asia/Tokyo',
  'Asia/Singapore',
  'Australia/Sydney',
  'UTC',
]

function PasswordDialog(): React.ReactElement {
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
      setError('The new passwords do not match.')
      return
    }
    setBusy(true)
    try {
      await api.changePassword(currentPassword, newPassword)
      toast.success('Password changed. Other sessions and tokens were revoked.')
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
        title="Change owner password"
        description="All other browser sessions and API tokens will be revoked."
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
          {error ? <p className="text-[12px] text-danger">{error}</p> : null}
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

const JOB_LABELS: Record<string, string> = {
  'interpret.source': 'Capture interpretation',
  'foundation.run': 'Narrative reading',
  'embeddings.refresh': 'Embedding refresh',
}

function ProcessingPanel(): React.ReactElement {
  const jobs = useJobs()
  const retry = useRetryJob()
  const cancel = useCancelJob()
  const active = (jobs.data?.jobs ?? []).filter((job) => job.status !== 'succeeded').slice(0, 6)
  return (
    <div className="surface p-4">
      <div className="flex items-center justify-between">
        <div className="eyebrow">Processing</div>
        <span className="text-[10px] text-faint">
          {active.length ? `${active.length} open` : 'clear'}
        </span>
      </div>
      {active.length ? (
        <ul className="mt-2 space-y-2">
          {active.map((job) => (
            <li key={job.id} className="border-t border-line pt-2 first:border-0 first:pt-0">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-[11px] text-ink-soft">
                    {JOB_LABELS[job.kind] ?? job.kind}
                  </div>
                  <div className="mt-0.5 text-[10px] text-faint">
                    {job.status} · attempt {job.attempts}/{job.maxAttempts}
                  </div>
                </div>
                {job.status === 'failed' || job.status === 'cancelled' ? (
                  <button
                    type="button"
                    className="text-[10px] text-brass hover:underline"
                    disabled={retry.isPending}
                    onClick={() =>
                      retry.mutate(job.id, { onError: (error) => toast.error(error.message) })
                    }
                  >
                    Retry
                  </button>
                ) : null}
                {job.status === 'queued' || job.status === 'running' ? (
                  <button
                    type="button"
                    className="text-[10px] text-faint hover:text-danger"
                    disabled={cancel.isPending}
                    onClick={() =>
                      cancel.mutate(job.id, { onError: (error) => toast.error(error.message) })
                    }
                  >
                    Cancel
                  </button>
                ) : null}
              </div>
              {job.errorMessage ? (
                <p className="mt-1 line-clamp-2 text-[10px] leading-relaxed text-danger">
                  {job.errorMessage}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-[10.5px] leading-relaxed text-faint">
          No queued, running or failed work. Explicitly requested reading resumes automatically
          after a restart.
        </p>
      )}
    </div>
  )
}

function SignOutButton(): React.ReactElement {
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

function CalendarFeedSection(): React.ReactElement {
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
          <div className="eyebrow">Calendar</div>
          <h2 className="display mt-1 text-[21px] text-ink">Read-only feed</h2>
        </div>
        <CalendarClock className="h-5 w-5 text-faint" />
      </div>
      <p className="mt-2 text-[11.5px] leading-relaxed text-muted">
        Subscribe in a calendar app to see open tasks, promises and obligations as all-day events.
        The feed is read-only and never changes the record.
      </p>
      <div className="mt-4">
        <Button variant="secondary" size="sm" onClick={generate} disabled={create.isPending}>
          {create.isPending ? <Spinner /> : <RefreshCw className="h-3.5 w-3.5" />}
          {feed ? 'Rotate feed link' : 'Create feed link'}
        </Button>
      </div>
      {error ? <p className="mt-2 text-[11.5px] text-danger">{error}</p> : null}
      {feed ? (
        <div className="mt-3 rounded-md border border-success/25 bg-success-soft p-3">
          <p className="text-[11px] text-success">
            Copy this link now. Rotating revokes the previous calendar link; it also appears as a
            revocable token under API tokens.
          </p>
          <code className="mt-2 block break-all rounded bg-panel-raised px-2 py-2 font-mono text-[10.5px] text-ink">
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

function TokenDialog(): React.ReactElement {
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
      setError('Choose at least one capability.')
      return
    }
    if (!daysValid) {
      setError('Expiry must be a whole number of days, or 0 for no expiry.')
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
        title={plaintext ? 'Token created' : 'Create an API token'}
        description="Tokens are read-only or proposal-only by default. They cannot approve ontology changes, delete data or directly edit canonical claims."
      >
        {plaintext ? (
          <div className="space-y-4">
            <div className="rounded-md border border-success/25 bg-success-soft p-3">
              <p className="text-[11.5px] text-success">
                Copy this token now. It is shown once and stored hashed.
              </p>
              <code className="mt-2 block break-all rounded bg-panel-raised px-2 py-2 font-mono text-[11px] text-ink">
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
              <Label>Capabilities</Label>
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
                  label="Read — search, query, inspect"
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
                  label="Propose — save captures and ask (no direct canonical edits)"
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
              <FieldHint>Set 0 for no expiry. Revoke at any time.</FieldHint>
            </div>
            {error ? <p className="text-[12px] text-danger">{error}</p> : null}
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

export function SettingsPage(): React.ReactElement {
  const settings = useSettings()
  const status = useStatus()
  const tokens = useTokens()
  const update = useUpdateSettings()
  const revoke = useRevokeToken()
  const [displayName, setDisplayName] = React.useState('')
  const [timezone, setTimezone] = React.useState('UTC')
  const [locale, setLocale] = React.useState('en')
  const [currency, setCurrency] = React.useState('EUR')
  const [autoIntegrate, setAutoIntegrate] = React.useState(true)
  const [threshold, setThreshold] = React.useState('0.55')
  const [exporting, setExporting] = React.useState(false)
  const [importing, setImporting] = React.useState(false)
  const [importPreview, setImportPreview] = React.useState<unknown>(null)
  const [importFile, setImportFile] = React.useState<File | null>(null)
  const [importConfirm, setImportConfirm] = React.useState('')
  const [reindexing, setReindexing] = React.useState(false)
  const indexStatus = useQuery({
    queryKey: ['index-status'],
    queryFn: () => api.indexStatus(),
    refetchInterval: 15_000,
  })

  React.useEffect(() => {
    if (!settings.data) return
    setDisplayName(settings.data.displayName)
    setTimezone(settings.data.timezone)
    setLocale(settings.data.locale)
    setCurrency(settings.data.baseCurrency)
    setAutoIntegrate(settings.data.autoIntegrate)
    setThreshold(String(settings.data.confidenceThreshold))
  }, [settings.data])

  const save = (event: React.FormEvent) => {
    event.preventDefault()
    update.mutate(
      {
        displayName,
        timezone,
        locale,
        baseCurrency: currency,
        autoIntegrate,
        confidenceThreshold: Number(threshold),
      },
      {
        onSuccess: () => toast.success('Settings saved'),
        onError: (error) => toast.error(error.message),
      },
    )
  }

  const download = async () => {
    setExporting(true)
    try {
      const blob = await api.exportData()
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `datum-export-${new Date().toISOString().slice(0, 10)}.zip`
      anchor.click()
      URL.revokeObjectURL(url)
      toast.success('Export downloaded')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setExporting(false)
    }
  }

  const dryRun = async (file: File) => {
    setImportFile(file)
    setImporting(true)
    setImportPreview(null)
    try {
      const preview = await api.importData(file)
      setImportPreview(preview)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setImporting(false)
    }
  }

  const applyImport = async () => {
    if (!importFile || importConfirm !== 'REPLACE') return
    setImporting(true)
    try {
      const result = await api.importData(importFile, 'REPLACE')
      toast.success('Import applied. Reindexing…')
      setImportPreview(result)
      setImportConfirm('')
      setImportFile(null)
      await api.reindex()
      void indexStatus.refetch()
      queryClient.clear()
      window.location.assign('/')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setImporting(false)
    }
  }

  if (settings.isLoading) return <Skeleton className="h-96" />
  if (settings.isError || !settings.data) {
    return (
      <div className="surface p-6">
        <div className="eyebrow">Settings</div>
        <h2 className="display mt-1 text-[21px] text-ink">Settings could not be loaded</h2>
        <p className="mt-2 text-[12.5px] text-muted">
          {settings.error?.message ?? 'The server did not return settings.'} The form is disabled so
          it cannot overwrite real values with defaults.
        </p>
        <Button className="mt-4" onClick={() => void settings.refetch()}>
          Retry
        </Button>
      </div>
    )
  }

  return (
    <div>
      <PageHeader
        eyebrow="Settings"
        title="The instrument’s controls"
        description="Owner preferences, model status, portable data and access tokens. Records live in your PostgreSQL database; a configured model endpoint is told which text to read."
      />
      <form onSubmit={save} className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-6">
          <section className="surface p-5">
            <div className="eyebrow">Owner</div>
            <h2 className="display mt-1 text-[21px] text-ink">Profile and defaults</h2>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <Label>Display name</Label>
                <Input
                  aria-label="Display name"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="settings-timezone">Timezone</Label>
                <Select value={timezone} onValueChange={setTimezone}>
                  <SelectTrigger id="settings-timezone" ariaLabel="Timezone">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {[...new Set([timezone, ...TIMEZONES])].map((zone) => (
                      <SelectItem key={zone} value={zone}>
                        {zone}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="settings-locale">Locale</Label>
                <Select value={locale} onValueChange={setLocale}>
                  <SelectTrigger id="settings-locale" ariaLabel="Locale">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="en">English</SelectItem>
                    <SelectItem value="de">Deutsch</SelectItem>
                    <SelectItem value="fr">Français</SelectItem>
                    <SelectItem value="es">Español</SelectItem>
                  </SelectContent>
                </Select>
                <FieldHint>
                  How you write dates and numbers. Datum reads your captures with it; the interface
                  stays in English.
                </FieldHint>
              </div>
              <div>
                <Label>Base currency</Label>
                <Input
                  aria-label="Base currency"
                  value={currency}
                  onChange={(event) => setCurrency(event.target.value.toUpperCase())}
                  maxLength={3}
                />
              </div>
            </div>
            <div className="mt-5 border-t border-line pt-4">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-[13px] font-medium text-ink">
                    Automatic low-risk integration
                  </div>
                  <p className="mt-0.5 text-[11.5px] text-muted">
                    Integrate validated, unambiguous extraction. Ambiguity, conflicts, new concepts
                    and identity merges still require review.
                  </p>
                </div>
                <Switch
                  checked={autoIntegrate}
                  onCheckedChange={setAutoIntegrate}
                  aria-label="Automatic low-risk integration"
                />
              </div>
              <div className="mt-4 max-w-xs">
                <Label>Review confidence threshold</Label>
                <Input
                  aria-label="Review confidence threshold"
                  value={threshold}
                  onChange={(event) => setThreshold(event.target.value)}
                  inputMode="decimal"
                />
                <FieldHint>
                  Model confidence is only a routing hint, never factual probability.
                </FieldHint>
              </div>
            </div>
            <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
              <div className="flex flex-wrap items-center gap-1">
                <PasswordDialog />
                <SignOutButton />
              </div>
              <Button type="submit" variant="primary" disabled={update.isPending}>
                {update.isPending ? <Spinner /> : <Check className="h-3.5 w-3.5" />}
                Save settings
              </Button>
            </div>
          </section>

          <section className="surface p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="eyebrow">Data</div>
                <h2 className="display mt-1 text-[21px] text-ink">Portable, yours</h2>
              </div>
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void download()}
                  disabled={exporting}
                >
                  {exporting ? <Spinner /> : <Download className="h-3.5 w-3.5" />}
                  Export ZIP
                </Button>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-line bg-panel-raised px-3 py-1.5 text-[12.5px] font-medium text-ink hover:bg-panel-sunken">
                  <Upload className="h-3.5 w-3.5" />
                  Choose import
                  <input
                    type="file"
                    accept=".zip,application/zip"
                    className="hidden"
                    onChange={(event) => {
                      const file = event.target.files?.[0]
                      if (file) void dryRun(file)
                    }}
                  />
                </label>
              </div>
            </div>
            <p className="mt-2 max-w-2xl text-[11.5px] leading-relaxed text-muted">
              The export contains canonical records, sources, ontology revisions, evidence,
              changesets and artifact bytes. It excludes logins, sessions and rebuildable indexes.
              Import replaces canonical data in this instance and rebuilds indexes.
            </p>
            {importPreview ? (
              <div className="mt-4 rounded-lg border border-warning/25 bg-warning-soft p-3.5">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-warning">
                  Import preview
                </div>
                <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[10.5px] text-ink-soft">
                  {JSON.stringify(importPreview, null, 2)}
                </pre>
                <div className="mt-3 flex flex-wrap items-end gap-2">
                  <div className="w-40">
                    <Label>Type REPLACE to apply</Label>
                    <Input
                      value={importConfirm}
                      onChange={(event) => setImportConfirm(event.target.value)}
                    />
                  </div>
                  <Button
                    variant="danger"
                    disabled={importConfirm !== 'REPLACE' || importing || !importFile}
                    onClick={() => void applyImport()}
                  >
                    {importing ? <Spinner /> : null}
                    Replace canonical data
                  </Button>
                </div>
              </div>
            ) : null}
            <div className="mt-5 grid gap-3 border-t border-line pt-4 sm:grid-cols-2">
              <div className="rounded-md border border-line bg-panel-sunken/50 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-medium text-ink">Search index</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={reindexing}
                    onClick={async () => {
                      setReindexing(true)
                      try {
                        const report = await api.reindex()
                        toast.success(`Reindexed ${report.indexed} documents`)
                        void indexStatus.refetch()
                      } catch (error) {
                        toast.error(error instanceof Error ? error.message : String(error))
                      } finally {
                        setReindexing(false)
                      }
                    }}
                  >
                    {reindexing ? (
                      <Spinner className="h-3.5 w-3.5" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    Reindex
                  </Button>
                </div>
                <p className="mt-1 text-[10.5px] text-muted">
                  {indexStatus.data
                    ? `${(indexStatus.data as { search: { dirty: boolean; lastIndexedAt: string | null } }).search.dirty ? 'stale' : 'current'} · ${
                        (indexStatus.data as { search: { lastIndexedAt: string | null } }).search
                          .lastIndexedAt
                          ? formatDateTime(
                              (indexStatus.data as { search: { lastIndexedAt: string } }).search
                                .lastIndexedAt,
                            )
                          : 'never'
                      }`
                    : 'loading…'}
                </p>
              </div>
              <div className="rounded-md border border-line bg-panel-sunken/50 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-medium text-ink">Embeddings</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={async () => {
                      try {
                        await api.rebuildEmbeddings()
                        toast.success('Embedding refresh queued')
                      } catch (error) {
                        toast.error(error instanceof Error ? error.message : String(error))
                      }
                    }}
                  >
                    Rebuild
                  </Button>
                </div>
                <p className="mt-1 text-[10.5px] text-muted">
                  {status.data?.ai.semanticSearchAvailable
                    ? 'semantic search active'
                    : 'not built or no embedding model'}
                </p>
              </div>
            </div>
          </section>

          <section className="surface p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="eyebrow">Access</div>
                <h2 className="display mt-1 text-[21px] text-ink">API tokens</h2>
              </div>
              <TokenDialog />
            </div>
            <p className="mt-2 text-[11.5px] text-muted">
              Read-only or propose-capable tokens for a CLI or local client. Owner sessions remain
              the only route to direct writes and approvals.
            </p>
            <div className="mt-4 divide-y divide-line rounded-md border border-line">
              {tokens.isError ? (
                <p className="px-3 py-3 text-[11.5px] text-danger">
                  Tokens could not be loaded: {tokens.error.message}
                </p>
              ) : tokens.data?.length ? (
                tokens.data.map((token) => (
                  <div
                    key={token.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"
                  >
                    <div>
                      <div className="text-[12.5px] text-ink">{token.name}</div>
                      <div className="text-[10.5px] text-faint">
                        {token.scopes.join(', ')} · created {formatDate(token.createdAt)}
                        {token.lastUsedAt ? ` · used ${formatDate(token.lastUsedAt)}` : ''}
                      </div>
                    </div>
                    {token.revokedAt ? (
                      <Badge tone="danger">revoked</Badge>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          revoke.mutate(token.id, {
                            onSuccess: () => toast.success('Token revoked'),
                            onError: (error) => toast.error(error.message),
                          })
                        }
                      >
                        Revoke
                      </Button>
                    )}
                  </div>
                ))
              ) : (
                <p className="px-3 py-3 text-[11.5px] text-muted">No API tokens.</p>
              )}
            </div>
          </section>

          <CalendarFeedSection />
        </div>

        <aside className="space-y-3">
          <div className="surface p-4">
            <div className="eyebrow">Intelligence</div>
            <div className="mt-2 space-y-2 text-[11.5px]">
              <div className="flex items-center gap-2">
                <Bot className="h-3.5 w-3.5 text-faint" />
                <span className="text-muted">Provider</span>
                <span className="ml-auto text-ink-soft">{status.data?.ai.provider ?? '—'}</span>
              </div>
              <div className="flex items-center gap-2">
                <Server className="h-3.5 w-3.5 text-faint" />
                <span className="text-muted">Model</span>
                <span className="ml-auto max-w-[150px] truncate font-mono text-[10.5px] text-ink-soft">
                  {status.data?.ai.model ?? 'not configured'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Database className="h-3.5 w-3.5 text-faint" />
                <span className="text-muted">Embeddings</span>
                <span className="ml-auto max-w-[150px] truncate font-mono text-[10.5px] text-ink-soft">
                  {status.data?.ai.embeddingModel ?? 'none'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-3.5 w-3.5 text-faint" />
                <span className="text-muted">Endpoint</span>
                <span className="ml-auto text-ink-soft">
                  {status.data?.ai.configured
                    ? status.data.ai.location === 'local'
                      ? 'loopback'
                      : status.data.ai.location === 'network'
                        ? 'network'
                        : 'unverified'
                    : 'not configured'}
                </span>
              </div>
            </div>
            <p className="mt-3 border-t border-line pt-2 text-[10.5px] leading-relaxed text-faint">
              {status.data?.ai.configured
                ? status.data.ai.location === 'local'
                  ? 'The configured endpoint is loopback (same host). Datum cannot verify whether that endpoint forwards data elsewhere.'
                  : status.data.ai.location === 'network'
                    ? 'The endpoint is not loopback. Captured text and questions are sent to that address; Datum cannot verify who operates it.'
                    : 'Datum could not classify the endpoint. Treat it as remote.'
                : 'Datum works without a model. Configure an OpenAI-compatible endpoint with environment variables; there is no automatic cloud fallback.'}
            </p>
          </div>
          <div className="surface p-4">
            <div className="eyebrow">Instrument status</div>{' '}
            <div className="mt-2 space-y-1.5 text-[11.5px]">
              <div className="flex justify-between">
                <span className="text-muted">Version</span>
                <span className="font-mono text-ink-soft">{status.data?.version}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Database</span>
                <span className="text-ink-soft">
                  {status.data?.database.healthy
                    ? `${status.data.database.latencyMs} ms`
                    : 'unhealthy'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Uptime</span>
                <span className="text-ink-soft">
                  {status.data ? `${Math.floor(status.data.uptimeSeconds / 60)} min` : '—'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Sources</span>
                <span className="font-mono text-ink-soft">
                  {status.data?.counts.sources ?? '—'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Claims</span>
                <span className="font-mono text-ink-soft">
                  {status.data?.counts.assertions ?? '—'}
                </span>
              </div>
            </div>
          </div>
          <ProcessingPanel />
          <div className="surface p-4">
            <div className="flex items-center gap-2 text-[11px] text-muted">
              <ShieldCheck className="h-3.5 w-3.5 text-success" />
              Private by default
            </div>
            <p className="mt-2 text-[10.5px] leading-relaxed text-faint">
              No analytics, telemetry or mandatory cloud. Captured text is sent only to the model
              endpoint shown here when interpretation or Ask runs. Backups and exports are your
              responsibility; test restoration before relying on them.
            </p>
          </div>
        </aside>
      </form>
    </div>
  )
}
