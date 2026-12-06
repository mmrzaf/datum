import { type ConflictClaimInput, findPropertyConflicts } from '@datum/kernel'
import { describe, expect, it } from 'vitest'

function claim(overrides: Partial<ConflictClaimInput> = {}): ConflictClaimInput {
  return {
    assertionId: crypto.randomUUID(),
    subjectId: '00000000-0000-0000-0000-000000000001',
    propertyKey: 'core.amount',
    value: { kind: 'money', amount: '100', currency: 'EUR' },
    validity: { kind: 'atemporal' },
    status: 'accepted',
    polarity: 'positive',
    ...overrides,
  }
}

describe('conflict policy', () => {
  it('keeps identical values from becoming conflicts', () => {
    expect(findPropertyConflicts([claim(), claim()])).toEqual([])
  })

  it('flags disagreeing values over overlapping validity', () => {
    const left = claim({
      value: { kind: 'money', amount: '100', currency: 'EUR' },
      validity: {
        kind: 'interval',
        from: { kind: 'date', value: '2024-01-01', precision: 'day' },
        to: { kind: 'date', value: '2024-12-31', precision: 'day' },
      },
    })
    const right = claim({
      value: { kind: 'money', amount: '120', currency: 'EUR' },
      validity: {
        kind: 'interval',
        from: { kind: 'date', value: '2024-06-01', precision: 'day' },
        to: { kind: 'date', value: '2025-01-31', precision: 'day' },
      },
    })
    expect(findPropertyConflicts([left, right])).toHaveLength(1)
  })

  it('does not flag values separated by non-overlapping validity', () => {
    const left = claim({
      value: { kind: 'money', amount: '100', currency: 'EUR' },
      validity: {
        kind: 'interval',
        from: { kind: 'date', value: '2024-01-01', precision: 'day' },
        to: { kind: 'date', value: '2024-06-30', precision: 'day' },
      },
    })
    const right = claim({
      value: { kind: 'money', amount: '120', currency: 'EUR' },
      validity: {
        kind: 'interval',
        from: { kind: 'date', value: '2024-07-01', precision: 'day' },
        to: { kind: 'date', value: '2024-12-31', precision: 'day' },
      },
    })
    expect(findPropertyConflicts([left, right])).toEqual([])
  })

  it('never treats retracted or negative claims as operational conflicts', () => {
    const left = claim()
    const right = claim({
      value: { kind: 'money', amount: '120', currency: 'EUR' },
      status: 'retracted',
    })
    const negative = claim({
      value: { kind: 'money', amount: '90', currency: 'EUR' },
      polarity: 'negative',
    })
    expect(findPropertyConflicts([left, right, negative])).toEqual([])
  })

  it('never compares claims about different subjects', () => {
    const left = claim()
    const right = claim({
      subjectId: '00000000-0000-0000-0000-000000000002',
      value: { kind: 'money', amount: '120', currency: 'EUR' },
    })
    expect(findPropertyConflicts([left, right])).toEqual([])
  })

  it('flags unknown validity as a potential conflict', () => {
    const left = claim()
    const right = claim({
      value: { kind: 'money', amount: '120', currency: 'EUR' },
      validity: { kind: 'unknown' },
    })
    expect(findPropertyConflicts([left, right])).toHaveLength(1)
  })
})
