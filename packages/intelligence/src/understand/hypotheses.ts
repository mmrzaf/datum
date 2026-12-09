import { currentSeq, type Executor } from '@datum/application'
import { sql } from 'kysely'
import { z } from 'zod'
import { stripJsonFences } from '../extraction-prompt'
import type { AiProvider } from '../provider'
import { storeDerivation } from './derive'
import { connectedPairs, heldConnections, pairKey } from './premises'
import { labelsOf, namePair, PERSONAL_TYPES } from './rules'
import { type Conclusion, conclusionKey } from './types'

/**
 * Hypotheses: connections no note states, found across notes and judged before anyone sees them.
 * Candidates come from structure alone (people at the same event, people who share several
 * connections), ranked by how much supports them. The model judges the strongest few from their
 * premises and must cite the ones it relies on; an answer that finds no support, or cites nothing
 * it was given, is kept as unsupported and never shown. A failed call records nothing, so the
 * question is asked again later. A hypothesis is never a premise and never a fact until the
 * owner confirms it.
 */
const RULE_VERSION = 1
const REPLY_TOKEN_LIMIT = 1_200

interface Candidate {
  ruleKey: 'knows.shared_event' | 'knows.shared_connections'
  conclusion: Conclusion
  premises: Set<string>
  score: number
  /** Said when the judge's words are not at hand. */
  fallback: string
}

export interface HypothesisReport {
  candidates: number
  judged: number
  plausible: number
  unsupported: number
  failed: number
}

export function emptyHypothesisReport(): HypothesisReport {
  return { candidates: 0, judged: 0, plausible: 0, unsupported: 0, failed: 0 }
}

/**
 * Finds and judges hypotheses. `focus` limits candidates to those involving these identities
 * (what a capture touched); without it the whole graph is considered (Reflect). `budget` caps
 * the judge's calls.
 */
export async function discoverHypotheses(
  db: Executor,
  ownerId: string,
  provider: AiProvider | null,
  options: { focus?: readonly string[]; budget: number; signal?: AbortSignal },
): Promise<HypothesisReport> {
  const report = emptyHypothesisReport()
  if (!provider) return report
  const focus = options.focus ? new Set(options.focus) : null
  const candidates = combine([
    ...(await sharedEvents(db, ownerId)),
    ...(await sharedConnections(db, ownerId)),
  ]).filter(
    (candidate) => !focus || Object.values(candidate.conclusion.roles).some((id) => focus.has(id)),
  )
  report.candidates = candidates.length
  const labels = await labelsOf(
    db,
    candidates.flatMap((candidate) => Object.values(candidate.conclusion.roles)),
    ownerId,
  )
  const names = (candidate: Candidate) =>
    Object.values(candidate.conclusion.roles)
      .map((id) => labels.get(id) ?? '')
      .sort((a, b) => a.localeCompare(b))
      .join(' ')
  // Strongest first; equal ones by name, never by id, so a replay judges the same ones.
  const ranked = candidates.sort(
    (a, b) =>
      b.score - a.score ||
      names(a).localeCompare(names(b)) ||
      conclusionKey(a.conclusion).localeCompare(conclusionKey(b.conclusion)),
  )
  const seq = await currentSeq(db)
  for (const candidate of ranked) {
    if (report.judged >= options.budget) break
    const key = conclusionKey(candidate.conclusion)
    const judgedOn = [...candidate.premises].sort().join(',')
    if (await judgedAlready(db, key, judgedOn)) continue
    report.judged += 1
    const verdict = await judge(db, ownerId, provider, candidate, labels, options.signal)
    if (verdict.kind === 'failed') {
      report.failed += 1
      continue
    }
    const supported = verdict.kind === 'plausible'
    await storeDerivation(
      db,
      {
        kind: 'hypothesis',
        ruleKey: candidate.ruleKey,
        ruleVersion: RULE_VERSION,
        label: supported ? verdict.label : 'plausible',
        conclusion: candidate.conclusion,
        premises: supported ? verdict.premises : [...candidate.premises],
        explanation: supported ? verdict.explanation : candidate.fallback,
        score: candidate.score,
      },
      key,
      seq,
      { judgedOn, unsupported: !supported },
    )
    if (supported) report.plausible += 1
    else report.unsupported += 1
  }
  return report
}

/** Candidates for the same conclusion found in more than one way support each other. */
function combine(candidates: Candidate[]): Candidate[] {
  const byKey = new Map<string, Candidate>()
  for (const candidate of candidates) {
    const key = conclusionKey(candidate.conclusion)
    const known = byKey.get(key)
    if (!known) {
      byKey.set(key, { ...candidate, premises: new Set(candidate.premises) })
      continue
    }
    for (const premise of candidate.premises) known.premises.add(premise)
    known.score += candidate.score
  }
  return [...byKey.values()]
}

/**
 * Asked before on exactly these premises, or already answered by the owner: the same question
 * gets the same answer, and is not asked again. New or changed premises ask again.
 */
async function judgedAlready(db: Executor, key: string, judgedOn: string): Promise<boolean> {
  const existing = await db
    .selectFrom('derivations')
    .select(['state', 'judged_on'])
    .where('conclusion_key', '=', key)
    .executeTakeFirst()
  if (!existing) return false
  if (existing.state === 'confirmed' || existing.state === 'rejected') return true
  return existing.state !== 'withdrawn' && existing.judged_on === judgedOn
}

/** `knows` is directional; the pair is ordered by id, so the same pair has one key. */
function knows(first: string, second: string): Conclusion {
  const [subject, contact] = first < second ? [first, second] : [second, first]
  return { type: 'core.knows', roles: { subject, contact } }
}

async function sharedEvents(db: Executor, ownerId: string): Promise<Candidate[]> {
  const rows = await sql<{
    first: string
    second: string
    event: string
    first_revision: string
    second_revision: string
  }>`
    WITH ${heldConnections(ownerId, ['core.participation'])},
    attended AS (
      SELECT p.object_id AS person, e.object_id AS event, p.revision_id
        FROM held p
        JOIN held e ON e.relation_id = p.relation_id AND e.role_key = 'event'
       WHERE p.role_key = 'participant'
    )
    SELECT a.person::text AS first, b.person::text AS second, a.event::text AS event,
           a.revision_id::text AS first_revision, b.revision_id::text AS second_revision
      FROM attended a
      JOIN attended b ON b.event = a.event AND a.person < b.person
     WHERE ${isPerson(sql`a.person`, ownerId)} AND ${isPerson(sql`b.person`, ownerId)}
     ORDER BY 1, 2, 3
  `.execute(db)
  const known = await connectedPairs(db, PERSONAL_TYPES)
  const labels = await labelsOf(
    db,
    rows.rows.map((row) => row.event),
    ownerId,
  )
  return rows.rows
    .filter((row) => !known.has(pairKey(row.first, row.second)))
    .map((row) => ({
      ruleKey: 'knows.shared_event' as const,
      conclusion: knows(row.first, row.second),
      premises: new Set([row.first_revision, row.second_revision]),
      score: 1,
      fallback: `Both were at ${labels.get(row.event) ?? 'the same event'}.`,
    }))
}

/** People who share at least two connections (other than the owner) but are not known to know each other. */
async function sharedConnections(db: Executor, ownerId: string): Promise<Candidate[]> {
  const rows = await sql<{
    person: string
    neighbour: string
    revision: string
    degree: number
  }>`
    WITH ${heldConnections(ownerId, [
      'core.employment',
      'core.membership',
      'core.founder_of',
      'core.contribution',
      'core.involvement',
      'core.education',
      'core.knows',
      'core.friendship',
      'core.family',
    ])},
    link AS (
      SELECT DISTINCT x.object_id AS person, y.object_id AS neighbour, x.revision_id
        FROM held x
        JOIN held y ON y.relation_id = x.relation_id AND y.object_id <> x.object_id
       WHERE ${isPerson(sql`x.object_id`, ownerId)} AND y.object_id <> ${ownerId}
    ),
    degree AS (SELECT neighbour, count(DISTINCT person)::int AS degree FROM link GROUP BY neighbour)
    SELECT l.person::text AS person, l.neighbour::text AS neighbour,
           l.revision_id::text AS revision, d.degree
      FROM link l JOIN degree d USING (neighbour)
     WHERE d.degree >= 2
     ORDER BY 1, 2
  `.execute(db)
  const byNeighbour = new Map<string, Array<{ person: string; revision: string }>>()
  const degree = new Map<string, number>()
  for (const row of rows.rows) {
    byNeighbour.set(row.neighbour, [...(byNeighbour.get(row.neighbour) ?? []), row])
    degree.set(row.neighbour, row.degree)
  }
  const pairs = new Map<
    string,
    { first: string; second: string; via: Set<string>; premises: Set<string>; score: number }
  >()
  for (const [neighbour, people] of byNeighbour) {
    for (const a of people) {
      for (const b of people) {
        if (a.person >= b.person) continue
        const key = pairKey(a.person, b.person)
        const pair = pairs.get(key) ?? {
          first: a.person,
          second: b.person,
          via: new Set(),
          premises: new Set(),
          score: 0,
        }
        if (!pair.via.has(neighbour)) {
          pair.via.add(neighbour)
          // Adamic–Adar: a connection shared by few people says more than one shared by many.
          pair.score += 1 / Math.log(1 + (degree.get(neighbour) ?? 2))
        }
        pair.premises.add(a.revision)
        pair.premises.add(b.revision)
        pairs.set(key, pair)
      }
    }
  }
  const known = await connectedPairs(db, PERSONAL_TYPES)
  const kept = [...pairs.entries()].filter(([key, pair]) => pair.via.size >= 2 && !known.has(key))
  const labels = await labelsOf(
    db,
    kept.flatMap(([, pair]) => [...pair.via]),
    ownerId,
  )
  return kept.map(([, pair]) => ({
    ruleKey: 'knows.shared_connections' as const,
    conclusion: knows(pair.first, pair.second),
    premises: pair.premises,
    score: pair.score,
    fallback: `Both are connected to ${[...pair.via]
      .map((id) => labels.get(id) ?? 'the same')
      .sort((a, b) => a.localeCompare(b))
      .join(' and ')}.`,
  }))
}

/**
 * A person other than the owner. Everyone in the owner's notes is someone the owner knows, so a
 * conclusion about the owner's own relationships would tell them nothing.
 */
function isPerson(term: ReturnType<typeof sql>, ownerId: string) {
  return sql`(${term} <> ${ownerId} AND EXISTS (
    SELECT 1 FROM propositions tp
      JOIN assertions ta ON ta.current_proposition_id = tp.id
      JOIN assertion_revisions tr ON tr.assertion_id = ta.id AND tr.revision = ta.current_revision
      JOIN definitions td ON td.id = tp.definition_id
     WHERE tp.kind = 'classification' AND tp.subject_id = ${term} AND td.key = 'core.person'
       AND tr.status <> 'retracted' AND tr.polarity = 'positive'
  ))`
}

const verdictSchema = z.object({
  verdict: z.enum(['plausible', 'unsupported']),
  label: z.enum(['plausible', 'correlation']).default('plausible'),
  explanation: z.string().trim().min(1).max(400),
  premises: z.array(z.string()).max(20).default([]),
})

type Verdict =
  | {
      kind: 'plausible'
      label: 'plausible' | 'correlation'
      explanation: string
      premises: string[]
    }
  | { kind: 'unsupported' }
  | { kind: 'failed' }

/**
 * Asks the model whether the premises support the conclusion. A reply that finds no support, or
 * cites a fact it was not given, is unsupported; a call that fails or cannot be read is `failed`
 * and leaves nothing behind.
 */
async function judge(
  db: Executor,
  ownerId: string,
  provider: AiProvider,
  candidate: Candidate,
  labels: Map<string, string>,
  signal?: AbortSignal,
): Promise<Verdict> {
  const facts = await premiseFacts(db, [...candidate.premises], ownerId)
  if (!facts.length) return { kind: 'unsupported' }
  const ids = Object.values(candidate.conclusion.roles)
  const pair = namePair(
    labels.get(ids[0] ?? '') ?? 'someone',
    labels.get(ids[1] ?? '') ?? 'someone',
  )
  const question = `Do ${pair} plausibly know each other?`
  const system = `You check a possible connection in a private personal knowledge base for its owner.
You see only numbered facts the owner holds, each with the words it came from. Decide whether the
facts make the connection plausible. Being at the same place or sharing contacts is a reason to
look, not proof: say "plausible" only when the facts together make it likely, and "unsupported"
otherwise. Never claim causation. Use "correlation" when the facts only co-occur.
Reply with JSON only:
{"verdict": "plausible"|"unsupported", "label": "plausible"|"correlation",
 "explanation": "one plain sentence to the owner saying why, in everyday words: 'Sam and Tomas were both at Lotte's birthday dinner.' No fact numbers, no 'listed as participants'",
 "premises": ["F1", ...]  // the facts you rely on, by number
}`
  const user = `QUESTION
${question}

FACTS
${facts.map((fact, index) => `F${index + 1}: ${fact.text}`).join('\n')}`
  let parsed: z.infer<typeof verdictSchema>
  try {
    const response = await provider.chat({
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: 0.1,
      responseFormat: 'json',
      maxOutputTokens: REPLY_TOKEN_LIMIT,
      ...(signal ? { signal } : {}),
    })
    parsed = verdictSchema.parse(JSON.parse(stripJsonFences(response.content)))
  } catch (error) {
    if (signal?.aborted) throw error
    return { kind: 'failed' }
  }
  if (parsed.verdict !== 'plausible') return { kind: 'unsupported' }
  const cited = parsed.premises.map((name) => {
    const index = /^F(\d+)$/.exec(name.trim())?.[1]
    return index ? facts[Number(index) - 1]?.revisionId : undefined
  })
  if (!cited.length || cited.some((id) => !id)) return { kind: 'unsupported' }
  return {
    kind: 'plausible',
    label: parsed.label,
    explanation: withoutFactNumbers(parsed.explanation),
    premises: [...new Set(cited as string[])],
  }
}

/** The owner reads the explanation; the numbers were only for the judge ("(F1, F2)", "F7–F12"). */
export function withoutFactNumbers(text: string): string {
  return text
    .replace(/\s*\((?:F\d+(?:\s*[–-]\s*F\d+)?[,;\s]*(?:and\s+)?)+\)/g, '')
    .replace(/\s+([.,;:])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/** Each premise as a sentence: the connection, who takes part, and the words it came from. */
async function premiseFacts(
  db: Executor,
  revisionIds: readonly string[],
  ownerId: string,
): Promise<Array<{ revisionId: string; text: string }>> {
  if (!revisionIds.length) return []
  const rows = await sql<{
    revision_id: string
    type: string
    participants: Array<{ role: string; id: string | null; label: string }>
    excerpt: string | null
  }>`
    SELECT ar.id::text AS revision_id, COALESCE(dr.label, d.key) AS type,
           ARRAY(
             SELECT json_build_object('role', rp.role_key, 'id', rp.object_id, 'label', COALESCE(ol.label, '?'))
               FROM relation_participants rp
               LEFT JOIN v_object_label ol ON ol.id = rp.object_id
              WHERE rp.relation_revision_id = p.relation_revision_id
              ORDER BY rp.role_key, rp.ordinal
           ) AS participants,
           (SELECT ev.excerpt FROM evidence ev WHERE ev.assertion_revision_id = ar.id
             ORDER BY ev.excerpt LIMIT 1) AS excerpt
      FROM assertion_revisions ar
      JOIN propositions p ON p.id = ar.proposition_id
      JOIN definitions d ON d.id = p.definition_id
      LEFT JOIN definition_revisions dr ON dr.definition_id = d.id AND dr.revision = d.current_revision
     WHERE ar.id IN (${sql.join(revisionIds.map((id) => sql`${id}::uuid`))})
     ORDER BY ar.id
  `.execute(db)
  return (
    rows.rows
      .map((row) => ({
        revisionId: row.revision_id,
        text: `${row.type}: ${row.participants
          .map(
            (participant) =>
              `${participant.role} = ${participant.id === ownerId ? 'the owner' : participant.label}`,
          )
          .join(', ')}${row.excerpt ? ` ("${row.excerpt.slice(0, 240)}")` : ''}`,
      }))
      // Numbered by what they say, so the same facts make the same question on every run.
      .sort((a, b) => a.text.localeCompare(b.text) || a.revisionId.localeCompare(b.revisionId))
  )
}
