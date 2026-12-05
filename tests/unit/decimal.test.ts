import { canonicalDecimal } from '@datum/contracts'
import {
  addDecimalStrings,
  addDecimals,
  compareDecimalStrings,
  decimalToString,
  formatAmount,
  formatMoneyExact,
  parseDecimal,
  subtractDecimalStrings,
  sumDecimals,
} from '@datum/kernel'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

const decimalArb = fc
  .tuple(fc.bigInt({ min: -(10n ** 18n), max: 10n ** 18n }), fc.integer({ min: 0, max: 6 }))
  .map(([unscaled, scale]) => ({ unscaled, scale }))

describe('exact decimal arithmetic', () => {
  it('round-trips canonical decimals', () => {
    for (const value of ['0', '1', '-1', '0.5', '-1250.75', '1000000000000000000.01']) {
      expect(decimalToString(parseDecimal(value))).toBe(
        value.includes('.') ? value.replace(/\.?0+$/, '') : value,
      )
    }
  })

  it('canonicalizes insignificant zeros', () => {
    expect(canonicalDecimal('0010.5000')).toBe('10.5')
    expect(canonicalDecimal('-0.000')).toBe('0')
    expect(canonicalDecimal('240')).toBe('240')
  })

  it('adds and subtracts exactly', () => {
    expect(addDecimalStrings(['0.1', '0.2'])).toBe('0.3')
    expect(addDecimalStrings(['1250.50', '240'])).toBe('1490.5')
    expect(subtractDecimalStrings('240', '100')).toBe('140')
    expect(subtractDecimalStrings('240.00', '240')).toBe('0')
  })

  it('compares without floating point', () => {
    expect(compareDecimalStrings('0.1', '0.2')).toBe(-1)
    expect(compareDecimalStrings('0.10', '0.1')).toBe(0)
    expect(compareDecimalStrings('999999999999999999.01', '999999999999999999.02')).toBe(-1)
  })

  it('formats money from the exact decimal string', () => {
    expect(formatMoneyExact('1250.5', 'EUR')).toBe('€1,250.50')
    expect(formatMoneyExact('-4', 'USD')).toBe('−$4.00')
    expect(formatMoneyExact('1.005', 'EUR')).toBe('€1.005')
    expect(formatMoneyExact('1.005', 'EUR', 2)).toBe('€1.01')
    expect(formatAmount('-0.004', 2)).toBe('0.00')
    expect(formatAmount('-0.005', 2)).toBe('−0.01')
  })

  it('addition is commutative and associative over arbitrary decimals', () => {
    fc.assert(
      fc.property(decimalArb, decimalArb, decimalArb, (a, b, c) => {
        const sum1 = addDecimals(a, b)
        const sum2 = addDecimals(b, a)
        expect(decimalToString(sum1)).toBe(decimalToString(sum2))
        const left = addDecimals(addDecimals(a, b), c)
        const right = addDecimals(a, addDecimals(b, c))
        expect(decimalToString(left)).toBe(decimalToString(right))
        expect(decimalToString(sumDecimals([a, b, c]))).toBe(decimalToString(left))
      }),
      { numRuns: 250 },
    )
  })
})
