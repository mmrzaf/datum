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

/**
 * How a mentioned name relates to an established one: the same name, a whole-word part of it
 * (a first name or a surname, the way people usually refer to someone they know), or neither.
 * A nickname or a different spelling is neither: that link needs the owner's confirmation.
 */
export function nameCorrespondence(mention: string, established: string): 'same' | 'part' | null {
  const mentioned = labelTokens(mention)
  const known = labelTokens(established)
  if (!mentioned.length || !known.length) return null
  if (mentioned.join(' ') === known.join(' ')) return 'same'
  const knownSet = new Set(known)
  return mentioned.every((token) => knownSet.has(token)) ? 'part' : null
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

export const LABEL_STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'as',
  'at',
  'by',
  'for',
  'from',
  'her',
  'his',
  'in',
  'its',
  'my',
  'of',
  'on',
  'or',
  'our',
  'the',
  'their',
  'to',
  'with',
  'your',
])

export const CJK_LABEL = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

/**
 * A label is grounded when the capture contains it as a whole, or when every
 * significant word of it appears as a word in the capture ("Pay Stadtwerke
 * bill" for "pay the Stadtwerke electricity bill"). Substrings do not count:
 * "Mark" is not grounded by "market". A word the capture never used means the
 * model named something itself.
 */
export function labelGroundedIn(foldedSource: string, label: string): boolean {
  const folded = foldLabel(label)
  // Scripts without word spaces cannot be split reliably; for those, an exact
  // substring of the source is the best available check.
  if (CJK_LABEL.test(folded) && foldedSource.includes(folded)) return true
  const sourceWords = new Set(
    foldedSource.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 0),
  )
  const words = folded
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1 && !LABEL_STOPWORDS.has(word))
  return words.length > 0 && words.every((word) => sourceWords.has(word))
}

/** The folded words of a text, for checking whether names are mentioned in it. */
export function wordsOf(text: string): Set<string> {
  return new Set(
    foldLabel(text)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 0),
  )
}

/**
 * Whether any of an identity's names is recognisably mentioned: a whole word of one of them (a
 * first name, a surname) appears in the text. This is how the owner refers to people they know.
 */
export function namesMentioned(words: ReadonlySet<string>, names: readonly string[]): boolean {
  return names.some((name) =>
    labelTokens(name).some((token) => !LABEL_STOPWORDS.has(token) && words.has(token)),
  )
}
