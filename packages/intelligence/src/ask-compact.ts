export function jsonSize(value: unknown): number {
  return JSON.stringify(value).length
}

/**
 * Compact a tool result without ever cutting JSON mid-string. Large arrays and
 * strings are reduced first; truncation is then stated explicitly in the
 * result object so a model can tell a complete result from a reduced one.
 */
export function compactJson(value: unknown, max = 18_000): string {
  const initial = JSON.stringify(value)
  if (initial.length <= max) return initial
  if (Array.isArray(value)) {
    const reduced = reduceArray(value, max, 16)
    return JSON.stringify({ items: reduced.items, truncated: reduced.truncated })
  }
  if (!value || typeof value !== 'object') {
    return JSON.stringify({
      value: String(value).slice(0, Math.max(0, max - 120)),
      truncated: true,
    })
  }
  const objectValue = value as Record<string, unknown>
  let keepRows = 40
  let keepEvidence = 12
  let arrayLimit = 20
  let stringLimit = 2_000
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const candidate: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(objectValue)) {
      if (key === 'data' && Array.isArray(item)) {
        candidate.data = item.slice(0, keepRows)
        if (item.length > keepRows) {
          candidate.dataOmitted = item.length - keepRows
        }
      } else if (key === 'evidence' && Array.isArray(item)) {
        candidate.evidence = item.slice(0, keepEvidence)
        if (item.length > keepEvidence) {
          candidate.evidenceOmitted = item.length - keepEvidence
        }
      } else {
        candidate[key] = reduceValue(item, arrayLimit, stringLimit)
      }
    }
    candidate.truncated = true
    const text = JSON.stringify(candidate)
    if (text.length <= max) return text
    keepRows = Math.max(1, Math.floor(keepRows / 2))
    keepEvidence = Math.max(0, Math.floor(keepEvidence / 2))
    arrayLimit = Math.max(2, Math.floor(arrayLimit / 2))
    stringLimit = Math.max(200, Math.floor(stringLimit / 2))
  }
  const fallback = {
    truncated: true,
    reason: 'The complete result exceeded the tool budget.',
    summary: summarizeObject(objectValue),
  }
  return JSON.stringify(fallback)
}

export function reduceValue(value: unknown, arrayLimit: number, stringLimit: number): unknown {
  if (typeof value === 'string') {
    return value.length <= stringLimit
      ? value
      : `${value.slice(0, stringLimit)}… [${value.length - stringLimit} characters omitted]`
  }
  if (Array.isArray(value)) {
    const items = value
      .slice(0, arrayLimit)
      .map((item) => reduceValue(item, arrayLimit, stringLimit))
    return items
  }
  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      output[key] = reduceValue(item, arrayLimit, stringLimit)
    }
    return output
  }
  return value
}

export function reduceArray(
  value: unknown[],
  max: number,
  perItem: number,
): { items: unknown[]; truncated: boolean } {
  let length = Math.min(value.length, perItem)
  for (;;) {
    const items = value.slice(0, length)
    if (jsonSize(items) <= max || length <= 1) {
      return { items, truncated: value.length > length }
    }
    length = Math.max(1, Math.floor(length / 2))
  }
}

export function summarizeObject(value: Record<string, unknown>): Record<string, unknown> {
  const summary: Record<string, unknown> = {}
  for (const key of ['metadata', 'warnings', 'returned', 'hasMore', 'completeness', 'error']) {
    if (key in value) summary[key] = value[key]
  }
  if (Array.isArray(value.data)) summary.rowCount = value.data.length
  return summary
}

export function summaryFor(value: Record<string, unknown>): string {
  if (typeof value.error === 'string') return value.error
  if (Array.isArray(value.data)) {
    const metadata = value.metadata as { returned?: number; completeness?: string } | undefined
    return `${metadata?.returned ?? value.data.length} row(s), ${metadata?.completeness ?? 'unknown'} completeness`
  }
  if (Array.isArray(value.hits)) return `${value.hits.length} search hit(s)`
  if (Array.isArray(value.nodes))
    return `${value.nodes.length} node(s), ${Array.isArray(value.edges) ? value.edges.length : 0} edge(s)`
  return 'Tool result returned'
}
