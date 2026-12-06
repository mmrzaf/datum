/**
 * Browser draft persistence is deliberately small: drafts are scoped to this
 * browser, expire after two weeks, and are erased on sign-out. Once a capture
 * is saved, its durable copy lives on the server.
 */
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000
const DRAFT_PREFIX = 'datum-draft:'
const FOUNDATION_TEXT_KEY = 'datum-foundation-draft'
const FOUNDATION_TITLE_KEY = 'datum-foundation-title'

interface StoredDraft {
  text: string
  updatedAt: number
}

function isDraftKey(key: string): boolean {
  return key.startsWith(DRAFT_PREFIX) || key === FOUNDATION_TEXT_KEY || key === FOUNDATION_TITLE_KEY
}

function parseDraft(raw: string | null): StoredDraft | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<StoredDraft>
    if (typeof value.text !== 'string' || typeof value.updatedAt !== 'number') return null
    if (Date.now() - value.updatedAt > MAX_AGE_MS) return null
    return { text: value.text, updatedAt: value.updatedAt }
  } catch {
    return null
  }
}

export function readDraft(key: string): string {
  const draft = parseDraft(localStorage.getItem(key))
  if (draft) return draft.text
  localStorage.removeItem(key)
  return ''
}

export function writeDraft(key: string, text: string): void {
  if (!text.trim()) {
    localStorage.removeItem(key)
    return
  }
  const value: StoredDraft = { text, updatedAt: Date.now() }
  localStorage.setItem(key, JSON.stringify(value))
}

export function removeDraft(key: string): void {
  localStorage.removeItem(key)
}

export function composerDraftKey(
  contextId: string | null | undefined,
  threadId: string | null | undefined,
): string {
  return `${DRAFT_PREFIX}${contextId ?? 'desk'}:${threadId ?? 'new'}`
}

export const foundationDraftKeys = {
  text: FOUNDATION_TEXT_KEY,
  title: FOUNDATION_TITLE_KEY,
} as const

export function clearBrowserDrafts(): void {
  for (let index = localStorage.length - 1; index >= 0; index -= 1) {
    const key = localStorage.key(index)
    if (key && isDraftKey(key)) localStorage.removeItem(key)
  }
}

export function pruneExpiredDrafts(): void {
  for (let index = localStorage.length - 1; index >= 0; index -= 1) {
    const key = localStorage.key(index)
    if (!key || !isDraftKey(key)) continue
    if (!parseDraft(localStorage.getItem(key))) localStorage.removeItem(key)
  }
}
