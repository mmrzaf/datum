import type { SetupRequest } from '@datum/contracts'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowRight, Check, LockKeyhole } from 'lucide-react'
import * as React from 'react'
import { DatumMark } from '../components/layout/AppShell'
import {
  Button,
  FieldHint,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
} from '../components/ui'
import { useLogin, useSession, useSetup } from '../lib/hooks'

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

const CURRENCIES = [
  'EUR',
  'USD',
  'GBP',
  'CHF',
  'CAD',
  'AUD',
  'JPY',
  'CNY',
  'INR',
  'SEK',
  'NOK',
  'DKK',
]

function BrandPanel(): React.ReactElement {
  return (
    <div className="relative hidden overflow-hidden bg-accent px-12 py-12 text-accent-ink lg:flex lg:w-[46%] lg:flex-col lg:justify-between">
      <div className="pointer-events-none absolute -right-16 top-1/3 hidden text-[#d6b678]/10 lg:block">
        <DatumMark className="h-[420px] w-[420px]" />
      </div>
      <div className="relative">
        <div className="flex items-center gap-3">
          <DatumMark className="h-9 w-9 text-[#d6b678]" />
          <span className="display text-[30px] tracking-[-0.02em]">Datum</span>
        </div>
      </div>
      <div className="relative max-w-md">
        <p className="eyebrow !text-[#d6b678]/80">A private instrument</p>
        <h1 className="display mt-3 text-[42px] leading-[1.08] text-[#fbf9f3]">
          Capture without restriction.
          <br />
          Structure without losing meaning.
        </h1>
        <p className="mt-5 max-w-sm text-[14px] leading-relaxed text-[#fbf9f3]/70">
          Datum is a personal information system: a semantic model of your life, knowledge,
          intentions and the world that touches them. It runs on your hardware, under your keys,
          without an autonomous agent behind it.
        </p>
        <ul className="mt-8 space-y-2.5 text-[13px] text-[#fbf9f3]/80">
          {[
            'Durable capture, before interpretation',
            'Identity, time, evidence and disagreement preserved',
            'Exact queries and a real graph, not a pile of notes',
            'Local models, replaceable at any time',
          ].map((item) => (
            <li key={item} className="flex items-start gap-2.5">
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d6b678]" />
              {item}
            </li>
          ))}
        </ul>
      </div>
      <p className="relative text-[11px] uppercase tracking-[0.16em] text-[#fbf9f3]/40">
        Owner-operated · self-hosted · portable
      </p>
    </div>
  )
}

export function SetupPage(): React.ReactElement {
  const session = useSession()
  const setup = useSetup()
  const navigate = useNavigate()
  const [displayName, setDisplayName] = React.useState('')
  const [password, setPassword] = React.useState('')
  const [confirm, setConfirm] = React.useState('')
  const [timezone, setTimezone] = React.useState(
    Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  )
  const [locale, setLocale] = React.useState('en')
  const [currency, setCurrency] = React.useState('EUR')
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (session.data?.authenticated) void navigate({ to: '/', replace: true })
    if (session.data && !session.data.needsSetup) void navigate({ to: '/login', replace: true })
  }, [session.data, navigate])

  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    if (password !== confirm) {
      setError('The passwords do not match.')
      return
    }
    if (password.length < 10) {
      setError('Use at least 10 characters for the owner password.')
      return
    }
    const body: SetupRequest = {
      password,
      displayName: displayName.trim(),
      timezone,
      locale,
      baseCurrency: currency,
    }
    setup.mutate(body, {
      onSuccess: () => void navigate({ to: '/', replace: true }),
      onError: (mutationError) => setError(mutationError.message),
    })
  }

  return (
    <div className="flex min-h-screen bg-canvas">
      <BrandPanel />
      <div className="flex w-full flex-col px-6 py-10 sm:px-12 lg:w-[54%] lg:px-20">
        <div className="mb-8 flex items-center gap-2.5 lg:hidden">
          <DatumMark className="h-8 w-8 text-accent" />
          <span className="display text-[25px]">Datum</span>
        </div>
        <div className="my-auto w-full max-w-md self-center">
          <div className="eyebrow">First run</div>
          <h1 className="display mt-2 text-[34px] leading-tight text-ink">
            Create your instrument
          </h1>
          <p className="mt-2 text-[13.5px] leading-relaxed text-muted">
            One owner, one private account. The password protects the web interface; your PostgreSQL
            data remains under your infrastructure.
          </p>
          <form className="mt-8 space-y-5" onSubmit={submit}>
            <div>
              <Label htmlFor="displayName">Your name</Label>
              <Input
                id="displayName"
                autoFocus
                autoComplete="name"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                placeholder="How Datum should address you"
                required
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="password">Password</Label>
                <Input
                  id="password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="At least 10 characters"
                  required
                />
              </div>
              <div>
                <Label htmlFor="confirm">Confirm password</Label>
                <Input
                  id="confirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(event) => setConfirm(event.target.value)}
                  required
                />
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="timezone">Timezone</Label>
                <Select value={timezone} onValueChange={setTimezone}>
                  <SelectTrigger id="timezone" ariaLabel="Timezone">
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
                <FieldHint>Used for relative dates, due dates and local-day queries.</FieldHint>
              </div>
              <div>
                <Label htmlFor="currency">Base currency</Label>
                <Select value={currency} onValueChange={setCurrency}>
                  <SelectTrigger id="currency" ariaLabel="Base currency">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CURRENCIES.map((code) => (
                      <SelectItem key={code} value={code}>
                        {code}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldHint>Display default; amounts keep their original currency.</FieldHint>
              </div>
            </div>
            <div>
              <Label htmlFor="locale">Locale</Label>
              <Select value={locale} onValueChange={setLocale}>
                <SelectTrigger id="locale" ariaLabel="Locale">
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
            {error ? (
              <div className="rounded-md border border-danger/25 bg-danger-soft px-3 py-2 text-[12.5px] text-danger">
                {error}
              </div>
            ) : null}
            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="w-full"
              disabled={setup.isPending}
            >
              {setup.isPending ? (
                <Spinner className="border-accent-ink/40 border-t-accent-ink" />
              ) : null}
              Begin using Datum
              {!setup.isPending ? <ArrowRight className="h-4 w-4" /> : null}
            </Button>
            <p className="flex items-center justify-center gap-1.5 text-[11px] text-faint">
              <LockKeyhole className="h-3 w-3" />
              Sessions are HttpOnly and revocable. No telemetry leaves this instance.
            </p>
          </form>
          <p className="mt-10 text-center text-[11.5px] text-faint">
            Already set up?{' '}
            <Link to="/login" className="text-brass hover:underline">
              Sign in
            </Link>
          </p>
        </div>
      </div>
    </div>
  )
}

export function LoginPage(): React.ReactElement {
  const session = useSession()
  const login = useLogin()
  const navigate = useNavigate()
  const [password, setPassword] = React.useState('')
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (session.data?.authenticated) void navigate({ to: '/', replace: true })
    if (session.data?.needsSetup) void navigate({ to: '/setup', replace: true })
  }, [session.data, navigate])

  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    login.mutate(password, {
      onSuccess: () => void navigate({ to: '/', replace: true }),
      onError: (mutationError) => setError(mutationError.message),
    })
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-10 flex flex-col items-center text-center">
          <DatumMark className="h-12 w-12 text-accent" />
          <h1 className="display mt-4 text-[34px] leading-none text-ink">Datum</h1>
          <p className="mt-2 text-[12px] uppercase tracking-[0.16em] text-faint">
            Private instrument
          </p>
        </div>
        <div className="surface p-6">
          <h2 className="display text-[22px] text-ink">Welcome back</h2>
          <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
            Sign in to your owner account. The data stays here.
          </p>
          <form className="mt-6 space-y-4" onSubmit={submit}>
            <div>
              <Label htmlFor="password">Owner password</Label>
              <Input
                id="password"
                type="password"
                autoFocus
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </div>
            {error ? (
              <div className="rounded-md border border-danger/25 bg-danger-soft px-3 py-2 text-[12.5px] text-danger">
                {error}
              </div>
            ) : null}
            <Button
              type="submit"
              variant="primary"
              className="w-full"
              size="lg"
              disabled={login.isPending}
            >
              {login.isPending ? (
                <Spinner className="border-accent-ink/40 border-t-accent-ink" />
              ) : null}
              Sign in
            </Button>
          </form>
        </div>
        <p className="mt-6 text-center text-[11.5px] text-faint">
          Local deployments can also use an API token from Settings.
        </p>
      </div>
    </div>
  )
}

export function useSessionRedirect(): void {
  const session = useSession()
  const navigate = useNavigate()
  React.useEffect(() => {
    if (session.data && !session.data.authenticated) {
      void navigate({ to: session.data.needsSetup ? '/setup' : '/login', replace: true })
    }
  }, [session.data, navigate])
}
