/**
 * Labels are lookup affordances, never identity. Normalization supports
 * matching while leaving the displayed label untouched.
 */
export function normalizeLabel(label: string): string {
  return label
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2018\u2019\u201c\u201d]/g, "'")
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * A looser form for comparing two pieces of text in memory (accents and punctuation dropped).
 * Never use it against the stored `normalized` alias column, which keeps accents: query that
 * with `normalizeLabel`.
 */
export function foldLabel(label: string): string {
  return normalizeLabel(label)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s'+#.-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function labelTokens(label: string): string[] {
  return foldLabel(label)
    .split(/\s+/)
    .map((token) => token.replace(/^['.-]+|['.-]+$/g, ''))
    .filter((token) => token.length > 1)
}

export function sameNormalizedLabel(a: string, b: string): boolean {
  return foldLabel(a) === foldLabel(b)
}

export function mentionCandidates(text: string, label: string): boolean {
  const foldedText = ` ${foldLabel(text)} `
  const foldedLabel = foldLabel(label)
  if (foldedLabel.length < 2) return false
  return foldedText.includes(` ${foldedLabel} `)
}

export function truncate(value: string, max: number): string {
  if (value.length <= max) return value
  return `${value.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}
