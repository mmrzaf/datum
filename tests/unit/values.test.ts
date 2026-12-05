import {
  canonicalizeValue,
  canonicalJson,
  dateValueSchema,
  normalizeUnit,
  partialDateRange,
  rangeValueSchema,
  valueSchema,
} from '@datum/contracts'
import { locateQuote, valueEquals } from '@datum/kernel'
import { describe, expect, it } from 'vitest'

describe('typed value contracts', () => {
  it('never lets date precision contradict the supplied components', () => {
    expect(() => dateValueSchema.parse({ kind: 'date', value: '2024', precision: 'day' })).toThrow()
    expect(() =>
      dateValueSchema.parse({ kind: 'date', value: '2024-05-17', precision: 'year' }),
    ).toThrow()
    expect(
      dateValueSchema.parse({ kind: 'date', value: '2024-05', precision: 'month' }).value,
    ).toBe('2024-05')
  })

  it('supports historical years without mapping them into the twentieth century', () => {
    expect(partialDateRange('0050-02')).toEqual({ start: '0050-02-01', end: '0050-02-28' })
    expect(partialDateRange('0052-02')).toEqual({ start: '0052-02-01', end: '0052-02-29' })
    expect(
      dateValueSchema.parse({ kind: 'date', value: '0050-01-01', precision: 'day' }).value,
    ).toBe('0050-01-01')
  })

  it('rejects impossible instants and canonicalizes equivalent offsets', () => {
    expect(() => valueSchema.parse({ kind: 'instant', value: '2024-02-30T00:00:00Z' })).toThrow()
    expect(() =>
      valueSchema.parse({ kind: 'instant', value: '2024-04-31T12:00:00+02:00' }),
    ).toThrow()
    const a = valueSchema.parse({ kind: 'instant', value: '2024-05-01T00:00:00Z' })
    const b = valueSchema.parse({ kind: 'instant', value: '2024-05-01T02:00:00+02:00' })
    expect(valueEquals(a, b)).toBe(true)
    expect(canonicalizeValue(a)).toMatchObject({ value: '2024-05-01T00:00:00.000Z' })
  })

  it('validates ranges by their declared kind and order', () => {
    expect(
      rangeValueSchema.parse({ kind: 'range', of: 'date', lower: '2020', upper: '2021' }),
    ).toMatchObject({ kind: 'range', of: 'date' })
    expect(() =>
      rangeValueSchema.parse({ kind: 'range', of: 'date', lower: 'not-a-date', upper: '2021' }),
    ).toThrow()
    expect(() =>
      rangeValueSchema.parse({ kind: 'range', of: 'date', lower: '2021', upper: '2020' }),
    ).toThrow()
    expect(() =>
      rangeValueSchema.parse({ kind: 'range', of: 'decimal', lower: '10', upper: '2' }),
    ).toThrow()
    expect(() =>
      rangeValueSchema.parse({ kind: 'range', of: 'money', lower: '10', upper: '20' }),
    ).toThrow()
    const dateRange = valueSchema.parse({
      kind: 'range',
      of: 'date',
      lower: '2020',
      upper: '2021',
    })
    expect(() => canonicalizeValue(dateRange)).not.toThrow()
  })

  it('canonical JSON is independent of insertion order', () => {
    const left = canonicalJson({ é: 1, 'e\u0301': 2, z: 3, a: 4 })
    const right = canonicalJson({ a: 4, z: 3, 'e\u0301': 2, é: 1 })
    expect(left).toBe(right)
  })

  it('compares canonical decimals rather than their spelling', () => {
    const a = valueSchema.parse({ kind: 'money', amount: '1', currency: 'EUR' })
    const b = valueSchema.parse({ kind: 'money', amount: '1.00', currency: 'eur' })
    expect(valueEquals(a, b)).toBe(true)
  })

  it('preserves unit symbol case where it changes meaning', () => {
    expect(normalizeUnit('MB')).toBe('MB')
    expect(normalizeUnit('Mb')).toBe('Mb')
    expect(normalizeUnit('hours')).toBe('hour')
  })
})

describe('evidence quote cleaning', () => {
  it('preserves apostrophes that are part of the source text', () => {
    const text = "In the '90s the firm grew. Employees' skills improved."
    const decade = locateQuote(text, "'90s")
    expect(decade?.excerpt).toBe("'90s")
    const possessive = locateQuote(text, "Employees' skills")
    expect(possessive?.excerpt).toBe("Employees' skills")
  })

  it('strips only a matching outer quotation pair', () => {
    const text = 'He said "this is exact" yesterday.'
    const location = locateQuote(text, '"this is exact"')
    expect(location?.excerpt).toBe('this is exact')
  })

  it('matches canonically equivalent Unicode normalization', () => {
    const text = 'The cafe\u0301 is open.'
    const location = locateQuote(text, 'café')
    expect(location).not.toBeNull()
    expect(location?.exact).toBe(false)
  })
})
