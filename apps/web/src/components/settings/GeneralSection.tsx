import { Check } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { useSettings, useUpdateSettings } from '../../lib/hooks'
import { timeZones } from '../../lib/utils'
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
  Skeleton,
  Spinner,
  Switch,
} from '../ui'

import { PasswordDialog, SignOutButton } from './Security'

export function GeneralSection(): React.ReactElement {
  const settings = useSettings()
  const update = useUpdateSettings()
  const [displayName, setDisplayName] = React.useState('')
  const [timezone, setTimezone] = React.useState('UTC')
  const [locale, setLocale] = React.useState('en')
  const [currency, setCurrency] = React.useState('USD')
  const [autoIntegrate, setAutoIntegrate] = React.useState(true)
  const [threshold, setThreshold] = React.useState('0.55')
  const zones = React.useMemo(() => timeZones(), [])

  React.useEffect(() => {
    if (!settings.data) return
    setDisplayName(settings.data.displayName)
    setTimezone(settings.data.timezone)
    setLocale(settings.data.locale)
    setCurrency(settings.data.baseCurrency)
    setAutoIntegrate(settings.data.autoIntegrate)
    setThreshold(String(settings.data.confidenceThreshold))
  }, [settings.data])

  if (settings.isLoading) return <Skeleton className="h-96" />
  if (settings.isError || !settings.data) {
    return (
      <div className="surface p-6">
        <h2 className="text-lg font-semibold">Settings couldn’t be loaded</h2>
        <p className="mt-2 text-sm text-muted">
          {settings.error?.message ?? 'The server didn’t return your settings.'} Saving is disabled
          so nothing is overwritten with defaults.
        </p>
        <Button className="mt-4" onClick={() => void settings.refetch()}>
          Try again
        </Button>
      </div>
    )
  }

  return (
    <form
      className="surface space-y-6 p-5 sm:p-6"
      onSubmit={(event) => {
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
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="settings-name">Name</Label>
          <Input
            id="settings-name"
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="settings-timezone">Time zone</Label>
          <Select value={timezone} onValueChange={setTimezone}>
            <SelectTrigger id="settings-timezone" ariaLabel="Time zone">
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
          <Label htmlFor="settings-locale">Language for dates and numbers</Label>
          <Select value={locale} onValueChange={setLocale}>
            <SelectTrigger id="settings-locale" ariaLabel="Language for dates and numbers">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="en">English</SelectItem>
              <SelectItem value="de">Deutsch</SelectItem>
              <SelectItem value="fr">Français</SelectItem>
              <SelectItem value="es">Español</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor="settings-currency">Currency</Label>
          <Input
            id="settings-currency"
            value={currency}
            onChange={(event) => setCurrency(event.target.value.toUpperCase())}
            maxLength={3}
          />
        </div>
      </div>
      <div className="border-t border-line pt-5">
        <div className="flex items-start justify-between gap-6">
          <div>
            <p className="text-sm font-medium text-ink">Add clear facts automatically</p>
            <p className="mt-0.5 text-sm text-muted">
              When Datum reads a note it adds what is unambiguous and asks you about the rest.
            </p>
          </div>
          <Switch
            checked={autoIntegrate}
            onCheckedChange={setAutoIntegrate}
            aria-label="Add clear facts automatically"
          />
        </div>
        <div className="mt-4 max-w-xs">
          <Label htmlFor="settings-threshold">Ask me below this confidence</Label>
          <Input
            id="settings-threshold"
            value={threshold}
            onChange={(event) => setThreshold(event.target.value)}
            inputMode="decimal"
          />
          <FieldHint>A number from 0 to 1. Higher means Datum asks you more often.</FieldHint>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-5">
        <div className="flex flex-wrap items-center gap-1">
          <PasswordDialog />
          <SignOutButton />
        </div>
        <Button type="submit" variant="primary" disabled={update.isPending}>
          {update.isPending ? <Spinner className="h-3.5 w-3.5" /> : <Check className="h-4 w-4" />}
          Save
        </Button>
      </div>
    </form>
  )
}
