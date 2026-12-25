/**
 * Exact decimal arithmetic for money and measured quantities. Values are
 * represented as an integer coefficient and a decimal scale, never as IEEE-754
 * floating point. This module has no I/O and is safe in browser and server code.
 */
export interface Decimal {
  unscaled: bigint
  scale: number
}

const DECIMAL_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/

export function parseDecimal(input: string): Decimal {
  const value = input.trim()
  if (!DECIMAL_PATTERN.test(value)) throw new Error(`Invalid decimal: ${input}`)
  const negative = value.startsWith('-')
  const unsigned = negative ? value.slice(1) : value
  const [whole = '0', fraction = ''] = unsigned.split('.')
  const digits = `${whole}${fraction}`.replace(/^0+(?=\d)/, '')
  const unscaled = BigInt(digits === '' ? '0' : digits) * (negative ? -1n : 1n)
  return { unscaled, scale: fraction.length }
}

export function decimalToString(value: Decimal): string {
  const negative = value.unscaled < 0n
  const digits = (negative ? -value.unscaled : value.unscaled).toString()
  const padded = digits.padStart(value.scale + 1, '0')
  const whole = value.scale === 0 ? padded : padded.slice(0, -value.scale)
  const fraction = value.scale === 0 ? '' : padded.slice(-value.scale)
  const trimmedFraction = fraction.replace(/0+$/, '')
  const body = trimmedFraction ? `${whole}.${trimmedFraction}` : whole
  return negative && body !== '0' ? `-${body}` : body
}

function align(a: Decimal, b: Decimal): [bigint, bigint, number] {
  const scale = Math.max(a.scale, b.scale)
  return [
    a.unscaled * 10n ** BigInt(scale - a.scale),
    b.unscaled * 10n ** BigInt(scale - b.scale),
    scale,
  ]
}

export function addDecimals(a: Decimal, b: Decimal): Decimal {
  const [x, y, scale] = align(a, b)
  return { unscaled: x + y, scale }
}

export function subtractDecimals(a: Decimal, b: Decimal): Decimal {
  const [x, y, scale] = align(a, b)
  return { unscaled: x - y, scale }
}

export function compareDecimals(a: Decimal, b: Decimal): -1 | 0 | 1 {
  const [x, y] = align(a, b)
  if (x < y) return -1
  if (x > y) return 1
  return 0
}

export function negateDecimal(value: Decimal): Decimal {
  return { unscaled: -value.unscaled, scale: value.scale }
}

export function absDecimal(value: Decimal): Decimal {
  return { unscaled: value.unscaled < 0n ? -value.unscaled : value.unscaled, scale: value.scale }
}

export function sumDecimals(values: readonly Decimal[]): Decimal {
  return values.reduce<Decimal>((total, value) => addDecimals(total, value), {
    unscaled: 0n,
    scale: 0,
  })
}

export function addDecimalStrings(values: readonly string[]): string {
  return decimalToString(sumDecimals(values.map(parseDecimal)))
}

export function subtractDecimalStrings(a: string, b: string): string {
  return decimalToString(subtractDecimals(parseDecimal(a), parseDecimal(b)))
}

export function compareDecimalStrings(a: string, b: string): -1 | 0 | 1 {
  return compareDecimals(parseDecimal(a), parseDecimal(b))
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  EUR: '€',
  USD: '$',
  GBP: '£',
  CHF: 'CHF ',
  JPY: '¥',
  CNY: '¥',
  INR: '₹',
  CAD: 'CA$',
  AUD: 'A$',
  SEK: 'kr ',
  NOK: 'kr ',
  DKK: 'kr ',
}

/** Group the integer part without converting the amount to a JS number. */
export function formatAmount(amount: string, fractionDigits = 2): string {
  const decimal = parseDecimal(amount)
  const negative = decimal.unscaled < 0n
  let absolute = decimal.unscaled < 0n ? -decimal.unscaled : decimal.unscaled
  let scale = decimal.scale
  if (scale > fractionDigits) {
    const factor = 10n ** BigInt(scale - fractionDigits)
    absolute = (absolute + factor / 2n) / factor
    scale = fractionDigits
  }
  const rounded = decimalToString({ unscaled: absolute, scale })
  const [whole = '0', fraction = ''] = rounded.split('.')
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const shownFraction =
    fractionDigits > 0 ? `.${fraction.padEnd(fractionDigits, '0').slice(0, fractionDigits)}` : ''
  const body = `${grouped}${shownFraction}`
  const isZero = /^[0,.]*$/.test(body)
  return `${negative && !isZero ? '−' : ''}${body}`
}

/** A whole amount is written without cents, as people write it; anything else keeps every digit. */
export function formatMoneyExact(
  amount: string,
  currency: string,
  fractionDigits?: number,
): string {
  const symbol = CURRENCY_SYMBOLS[currency] ?? `${currency} `
  const { scale } = parseDecimal(amount)
  const digits = fractionDigits ?? (scale ? Math.max(2, scale) : 0)
  const formatted = formatAmount(amount, digits)
  return formatted.startsWith('−') ? `−${symbol}${formatted.slice(1)}` : `${symbol}${formatted}`
}
