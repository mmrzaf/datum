export interface QuoteLocation {
  start: number
  end: number
  excerpt: string
  exact: boolean
}

/**
 * Evidence offsets are Unicode code point offsets, not UTF-16 code units, and
 * end is exclusive. This keeps them stable across JavaScript implementations and
 * matches the convention documented in the handbook.
 */
export function codePointLength(text: string): number {
  let count = 0
  for (const _ of text) count += 1
  return count
}

export function sliceCodePoints(text: string, start: number, end: number): string {
  const points = Array.from(text)
  return points.slice(start, end).join('')
}

function utf16ToCodePointIndex(text: string, utf16Index: number): number {
  let count = 0
  let index = 0
  for (const char of text) {
    if (index >= utf16Index) return count
    index += char.length
    count += 1
  }
  return count
}

function cleanQuote(quote: string): string {
  let value = quote.trim()
  const pairs: Array<[string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ['“', '”'],
    ['‘', '’'],
    ['«', '»'],
    ['「', '」'],
  ]
  for (const [open, close] of pairs) {
    if (value.length >= 2 && value.startsWith(open) && value.endsWith(close)) {
      value = value.slice(open.length, -close.length).trim()
      break
    }
  }
  return value
}

function normalizedWithMap(text: string): {
  value: string
  starts: number[]
  ends: number[]
} {
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  let value = ''
  const starts: number[] = []
  const ends: number[] = []
  let codePointIndex = 0
  for (const segment of segmenter.segment(text)) {
    const original = segment.segment
    const length = codePointLength(original)
    const normalized = original.normalize('NFC')
    for (const _ of normalized) {
      starts.push(codePointIndex)
      ends.push(codePointIndex + length)
    }
    value += normalized
    codePointIndex += length
  }
  return { value, starts, ends }
}

/**
 * Locate a model-supplied quote in the original source. Exact matches are
 * preferred; a case-insensitive match is accepted and represented by the exact
 * source text. Whitespace is significant: if the model paraphrases, the evidence
 * is rejected rather than silently attributed.
 */
export function locateQuote(text: string, rawQuote: string): QuoteLocation | null {
  const quote = cleanQuote(rawQuote)
  if (!quote) return null
  const direct = text.indexOf(quote)
  if (direct >= 0) {
    const start = utf16ToCodePointIndex(text, direct)
    return {
      start,
      end: start + codePointLength(quote),
      excerpt: quote,
      exact: true,
    }
  }
  const lowerText = text.toLowerCase()
  const lowerQuote = quote.toLowerCase()
  const insensitive = lowerText.indexOf(lowerQuote)
  if (insensitive >= 0) {
    // Lengths of lowercased strings can differ for a few scripts. Only accept
    // this path when the UTF-16 span has the same length, which covers the
    // ordinary Latin/Cyrillic/Greek cases without risking corrupted offsets.
    if (lowerText.length === text.length) {
      const start = utf16ToCodePointIndex(text, insensitive)
      const end = start + codePointLength(quote)
      return { start, end, excerpt: sliceCodePoints(text, start, end), exact: false }
    }
  }
  const normalizedText = normalizedWithMap(text)
  const normalizedQuote = normalizedWithMap(quote)
  if (!normalizedQuote.value) return null
  const normalizedIndex = normalizedText.value.indexOf(normalizedQuote.value)
  if (normalizedIndex < 0) return null
  const startCodePoint = utf16ToCodePointIndex(normalizedText.value, normalizedIndex)
  const quoteCodePoints = codePointLength(normalizedQuote.value)
  const start = normalizedText.starts[startCodePoint]
  const end = normalizedText.ends[startCodePoint + quoteCodePoints - 1]
  if (start === undefined || end === undefined) return null
  return { start, end, excerpt: sliceCodePoints(text, start, end), exact: false }
}

export function validateSpan(text: string, start: number, end: number): boolean {
  if (!Number.isInteger(start) || !Number.isInteger(end)) return false
  if (start < 0 || end <= start) return false
  return end <= codePointLength(text)
}

export function excerptForSpan(text: string, start: number, end: number, max = 400): string {
  const excerpt = sliceCodePoints(text, start, Math.min(end, start + max))
  return excerpt.replace(/\s+/g, ' ').trim()
}

/** Collapse runs of whitespace while preserving a mapping to code point offsets. */
export function collapseWhitespaceWithMap(text: string): { value: string; map: number[] } {
  const points = Array.from(text)
  let value = ''
  let pendingSpace = false
  const map: number[] = []
  points.forEach((char, index) => {
    if (/\s/.test(char)) {
      if (value.length > 0) pendingSpace = true
      return
    }
    if (pendingSpace) {
      value += ' '
      map.push(index - 1)
      pendingSpace = false
    }
    value += char
    map.push(index)
  })
  return { value, map }
}
