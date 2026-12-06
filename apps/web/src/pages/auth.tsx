import type { SetupRequest } from '@datum/contracts'
import { useNavigate } from '@tanstack/react-router'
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
import { timeZones } from '../lib/utils'

const CURRENCIES = [
  'USD',
  'EUR',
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

function AuthFrame({
  title,
  subtitle,
  children,
}: {
  title: string
  subtitle: string
  children: React.ReactNode
}): React.ReactElement {
  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-8 flex flex-col items-center text-center">
          <DatumMark className="h-12 w-12 text-accent" />
          <h1 className="mt-5 text-2xl font-semibold text-ink">{title}</h1>
          <p className="mt-1.5 text-sm text-muted">{subtitle}</p>
        </div>
        <div className="surface p-6 shadow-sm">{children}</div>
      </div>
    </div>
  )
}

function ErrorLine({ message }: { message: string | null }): React.ReactElement | null {
  return message ? (
    <div className="rounded-md border border-danger/25 bg-danger-soft px-3 py-2 text-sm text-danger">
      {message}
    </div>
  ) : null
}

export function SetupPage(): React.ReactElement {
  const session = useSession()
  const setup = useSetup()
  const navigate = useNavigate()
  const zones = React.useMemo(() => timeZones(), [])
  const [displayName, setDisplayName] = React.useState('')
  const [password, setPassword] = React.useState('')
  const [confirm, setConfirm] = React.useState('')
  const [timezone, setTimezone] = React.useState(
    Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  )
  const [locale, setLocale] = React.useState('en')
  const [currency, setCurrency] = React.useState('USD')
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (session.data?.authenticated) void navigate({ to: '/', replace: true })
    if (session.data && !session.data.needsSetup) void navigate({ to: '/login', replace: true })
  }, [session.data, navigate])

  return (
    <AuthFrame
      title="Set up Datum"
      subtitle="Create your account. Everything stays on your server."
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          setError(null)
          if (password !== confirm) return setError('The passwords don’t match.')
          if (password.length < 10) return setError('Use at least 10 characters for the password.')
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
        }}
      >
        <div>
          <Label htmlFor="displayName">Your name</Label>
          <Input
            id="displayName"
            autoFocus
            autoComplete="name"
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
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
              placeholder="10 characters or more"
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
            <Label htmlFor="timezone">Time zone</Label>
            <Select value={timezone} onValueChange={setTimezone}>
              <SelectTrigger id="timezone" ariaLabel="Time zone">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[...new Set([timezone, ...zones])].map((zone) => (
                  <SelectItem key={zone} value={zone}>
                    {zone}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="currency">Currency</Label>
            <Select value={currency} onValueChange={setCurrency}>
              <SelectTrigger id="currency" ariaLabel="Currency">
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
          </div>
        </div>
        <div>
          <Label htmlFor="locale">Language for dates and numbers</Label>
          <Select value={locale} onValueChange={setLocale}>
            <SelectTrigger id="locale" ariaLabel="Language for dates and numbers">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="en">English</SelectItem>
              <SelectItem value="de">Deutsch</SelectItem>
              <SelectItem value="fr">Français</SelectItem>
              <SelectItem value="es">Español</SelectItem>
            </SelectContent>
          </Select>
          <FieldHint>You can change all of this later in Settings.</FieldHint>
        </div>
        <ErrorLine message={error} />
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
          Continue
        </Button>
      </form>
    </AuthFrame>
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

  return (
    <AuthFrame title="Datum" subtitle="Sign in to continue.">
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          setError(null)
          login.mutate(password, {
            onSuccess: () => void navigate({ to: '/', replace: true }),
            onError: (mutationError) => setError(mutationError.message),
          })
        }}
      >
        <div>
          <Label htmlFor="password">Password</Label>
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
        <ErrorLine message={error} />
        <Button
          type="submit"
          variant="primary"
          size="lg"
          className="w-full"
          disabled={login.isPending}
        >
          {login.isPending ? (
            <Spinner className="border-accent-ink/40 border-t-accent-ink" />
          ) : null}
          Sign in
        </Button>
      </form>
    </AuthFrame>
  )
}
