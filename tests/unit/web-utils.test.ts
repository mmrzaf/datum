import { afterEach, describe, expect, it } from 'vitest'
import { formatDate, modelStatus, readerPhrase } from '../../apps/web/src/lib/utils'

const originalTimezone = process.env.TZ

afterEach(() => {
  if (originalTimezone === undefined) delete process.env.TZ
  else process.env.TZ = originalTimezone
})

describe('web date and model copy', () => {
  it('keeps a date-only value on its own calendar day west of UTC', () => {
    process.env.TZ = 'America/Los_Angeles'
    expect(formatDate('2024-09-01')).toBe('Sep 1, 2024')
  })

  it('still presents a timestamp in the viewer timezone', () => {
    process.env.TZ = 'America/Los_Angeles'
    expect(formatDate('2024-09-01T02:00:00Z')).toBe('Aug 31, 2024')
  })

  it('keeps partial dates on the period they name', () => {
    process.env.TZ = 'America/Los_Angeles'
    expect(formatDate('2024-09')).toBe('September 2024')
    expect(formatDate('2024')).toBe('2024')
  })

  it('does not claim a network or unverified endpoint is on this machine', () => {
    expect(readerPhrase('local')).toBe('read by a loopback endpoint')
    expect(readerPhrase('local')).not.toMatch(/this machine/)
    expect(readerPhrase('network')).toMatch(/network/)
    expect(readerPhrase('unknown')).toMatch(/unverified/)
  })

  it('distinguishes an unconfigured, offline and ready model endpoint', () => {
    expect(modelStatus(undefined)).toMatchObject({ state: 'checking', ready: false })
    expect(modelStatus({ configured: false, reachable: null, location: 'local' })).toMatchObject({
      state: 'off',
      tone: 'muted',
      ready: false,
    })
    expect(modelStatus({ configured: true, reachable: null, location: 'local' })).toMatchObject({
      state: 'checking',
      ready: false,
    })
    expect(modelStatus({ configured: true, reachable: false, location: 'network' })).toMatchObject({
      state: 'offline',
      tone: 'warning',
      ready: false,
    })
    expect(modelStatus({ configured: true, reachable: true, location: 'local' })).toMatchObject({
      state: 'ready',
      tone: 'success',
      ready: true,
      text: 'read by a loopback endpoint',
    })
  })
})
