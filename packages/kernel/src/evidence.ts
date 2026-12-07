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
 * Build a Markdown-free view of the text for quote matching. Emphasis markers,
 * list bullets and runs of whitespace are dropped while every character keeps a
 * mapping back to its original code point span.
 */
function plainWithMap(text: string): {
  value: string
  starts: number[]
  ends: number[]
} {
  const points = Array.from(text)
  let value = ''
  const starts: number[] = []
  const ends: number[] = []
  let index = 0
  let lineStart = true
  while (index < points.length) {
    const char = points[index]
    if (char === undefined) break
    if (lineStart && /\s/.test(char)) {
      index += 1
      continue
    }
    if (
      lineStart &&
      (char === '-' || char === '*' || char === '+') &&
      /\s/.test(points[index + 1] ?? '')
    ) {
      index += 1
      while (index < points.length && points[index] !== '\n' && /\s/.test(points[index] ?? '')) {
        index += 1
      }
      lineStart = false
      continue
    }
    lineStart = false
    if (char === '*' || char === '_' || char === '`') {
      index += 1
      continue
    }
    if (/\s/.test(char)) {
      let end = index
      while (end < points.length && /\s/.test(points[end] ?? '')) {
        if (points[end] === '\n' || points[end] === '\r') lineStart = true
        end += 1
      }
      if (value.length > 0 && end < points.length) {
        value += ' '
        starts.push(index)
        ends.push(end)
      }
      index = end
      continue
    }
    value += char
    starts.push(index)
    ends.push(index + 1)
    index += 1
  }
  return { value, starts, ends }
}

/**
 * Locate a model-supplied quote in the original source. Exact matches are
 * preferred; a case-insensitive or Markdown-free match is accepted and
 * represented by the exact source text. If the model paraphrases, the evidence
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
  if (normalizedIndex >= 0) {
    const startCodePoint = utf16ToCodePointIndex(normalizedText.value, normalizedIndex)
    const quoteCodePoints = codePointLength(normalizedQuote.value)
    const start = normalizedText.starts[startCodePoint]
    const end = normalizedText.ends[startCodePoint + quoteCodePoints - 1]
    if (start !== undefined && end !== undefined) {
      return { start, end, excerpt: sliceCodePoints(text, start, end), exact: false }
    }
  }
  return locatePlain(text, quote)
}

function locatePlain(text: string, quote: string): QuoteLocation | null {
  const plainText = plainWithMap(text)
  const plainQuote = plainWithMap(quote)
  if (!plainQuote.value) return null
  let plainIndex = plainText.value.indexOf(plainQuote.value)
  let quoteCodePoints = codePointLength(plainQuote.value)
  if (plainIndex < 0) {
    const lowerText = plainText.value.toLowerCase()
    const lowerQuote = plainQuote.value.toLowerCase()
    if (lowerText.length === plainText.value.length) {
      plainIndex = lowerText.indexOf(lowerQuote)
      quoteCodePoints = codePointLength(lowerQuote)
    }
  }
  if (plainIndex < 0) return null
  const startCodePoint = utf16ToCodePointIndex(plainText.value, plainIndex)
  const start = plainText.starts[startCodePoint]
  const end = plainText.ends[startCodePoint + quoteCodePoints - 1]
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
