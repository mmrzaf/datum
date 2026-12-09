import type { DateValue } from '@datum/contracts'

/**
 * A conclusion Datum can offer: a connection the catalog can record, so confirming it records an
 * ordinary claim. Roles name entity ids; for a symmetric connection the pair is ordered by id so
 * the same conclusion always has the same key. Whether two identities are one is not a
 * conclusion here: possible duplicates have their own lane (ADR-052).
 */
export interface Conclusion {
  type: string
  roles: Record<string, string>
  /** The period the conclusion holds, as far as the premises show it. */
  from?: DateValue
  to?: DateValue
}

export interface Derived {
  kind: 'rule' | 'hypothesis'
  ruleKey: string
  ruleVersion: number
  /** `follows`: exact from the premises. `plausible`: supported, not certain. `correlation`. */
  label: 'follows' | 'plausible' | 'correlation'
  conclusion: Conclusion
  /** Current assertion revisions the conclusion rests on. Never another derivation. */
  premises: string[]
  explanation: string
  score: number
}

export function conclusionKey(conclusion: Conclusion): string {
  const roles = Object.entries(conclusion.roles)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([role, id]) => `${role}=${id}`)
  return `${conclusion.type}|${roles.join('|')}`
}

export function participantsOf(conclusion: Conclusion): string[] {
  return [...new Set(Object.values(conclusion.roles))]
}
