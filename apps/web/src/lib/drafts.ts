/**
 * Browser draft persistence is deliberately small and temporary: drafts are
 * scoped to this browser, expire after two weeks, and are erased on sign-out.
 * Once a capture is saved, its durable copy lives on the server.
 */
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000
const DRAFT_PREFIX = 'datum-draft:'
const FOUNDATION_TEXT_KEY = 'datum-foundation-draft'
const FOUNDATION_TITLE_KEY = 'datum-foundation-title'

interface StoredDraft {
  text: string
  updatedAt: number
}

function parseDraft(raw: string | null): string {
  if (!raw) return ''
  try {
    const value = JSON.parse(raw) as Partial<StoredDraft>
    if (typeof value.text !== 'string') return ''
    if (typeof value.updatedAt === 'number' && Date.now() - value.updatedAt > MAX_AGE_MS) {
      return ''
    }
    return value.text
  } catch {
    return raw
  }
}

export function readDraft(key: string): string {
  const text = parseDraft(localStorage.getItem(key))
  if (text) return text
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
  const keys: string[] = []
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index)
    if (
      key &&
      (key.startsWith(DRAFT_PREFIX) || key === FOUNDATION_TEXT_KEY || key === FOUNDATION_TITLE_KEY)
    ) {
      keys.push(key)
    }
  }
  for (const key of keys) localStorage.removeItem(key)
}

export function pruneExpiredDrafts(): void {
  const stale: string[] = []
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index)
    if (!key) continue
    if (
      !key.startsWith(DRAFT_PREFIX) &&
      key !== FOUNDATION_TEXT_KEY &&
      key !== FOUNDATION_TITLE_KEY
    )
      continue
    const raw = localStorage.getItem(key)
    if (!raw) continue
    try {
      const value = JSON.parse(raw) as Partial<StoredDraft>
      if (typeof value.updatedAt !== 'number' || Date.now() - value.updatedAt > MAX_AGE_MS) {
        stale.push(key)
      }
    } catch {
      // Legacy plain-text drafts are adopted by the next read.
    }
  }
  for (const key of stale) localStorage.removeItem(key)
}
