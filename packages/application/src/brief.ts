import type { BriefItem, BriefResponse, BriefWindow, ResurfacingItem } from '@datum/contracts'
import { dueBy } from '@datum/contracts'
import { sql } from 'kysely'
import { agendaItems, briefingRange } from './agenda'
import { commitmentsSummary, tasksSummary } from './commitments'
import { findConflicts } from './conflicts'
import type { ServiceContext } from './context'
import { financialSummary } from './finance'

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000)
}

function ageDays(value: Date): number {
  return Math.max(0, Math.floor((Date.now() - value.getTime()) / (24 * 60 * 60 * 1000)))
}

function excerpt(text: string | null): string {
  const compact = (text ?? '').replace(/\s+/g, ' ').trim()
  return compact.length > 220 ? `${compact.slice(0, 219)}…` : compact
}

function briefHeadline(counts: BriefResponse['counts'], window: BriefWindow): string {
  const parts: string[] = []
  if (counts.overdue) parts.push(`${counts.overdue} overdue`)
  const due = counts.due - counts.overdue
  if (due) parts.push(`${due} due ${window === 'day' ? 'today' : 'this week'}`)
  if (counts.waitingDecisions)
    parts.push(
      `${counts.waitingDecisions} decision${counts.waitingDecisions === 1 ? '' : 's'} waiting`,
    )
  if (counts.openQuestions)
    parts.push(`${counts.openQuestions} open question${counts.openQuestions === 1 ? '' : 's'}`)
  if (!parts.length) return 'Nothing is pressing. The record is quiet.'
  const sentence = parts.join(' · ')
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`
}

export async function buildBrief(
  context: ServiceContext,
  window: BriefWindow = 'day',
): Promise<BriefResponse> {
  const { today, horizon } = briefingRange(window, context.timezone)
  const since = daysAgo(window === 'day' ? 1 : 7)
  const [agenda, tasks, commitments, finance, groups] = await Promise.all([
    agendaItems(context, { until: horizon }),
    tasksSummary(context),
    commitmentsSummary(context),
    financialSummary(context),
    findConflicts(context),
  ])
  // Someone else saying otherwise is not a decision waiting for the owner.
  const conflicts = groups.filter((group) => group.kind === 'conflict')

  const proposalRows = await sql<{
    id: string
    source_id: string
    summary: string
    source_title: string
    created_at: Date
  }>`
    SELECT p.id, sr.source_id, COALESCE(p.extraction->>'summary', '') AS summary,
           s.title AS source_title, p.created_at
      FROM proposals p
      JOIN source_revisions sr ON sr.id = p.source_revision_id
      JOIN sources s ON s.id = sr.source_id
     WHERE p.status = 'pending'
     ORDER BY p.created_at ASC
     LIMIT 200
  `.execute(context.db)

  const questionRows = await sql<{
    id: string
    source_id: string
    question: string
    source_title: string
    created_at: Date
  }>`
    SELECT c.id, c.source_id, c.question, s.title AS source_title, c.created_at
      FROM clarifications c
      JOIN sources s ON s.id = c.source_id
     WHERE c.status = 'open'
     ORDER BY c.created_at ASC
     LIMIT 200
  `.execute(context.db)

  const identityRows = await sql<{ id: string; label: string; created_at: Date }>`
    SELECT e.id, vol.label, o.created_at
      FROM entities e
      JOIN objects o ON o.id = e.id
      JOIN v_object_label vol ON vol.id = e.id
     WHERE NOT EXISTS (
       SELECT 1 FROM propositions p
         JOIN assertions a ON a.current_proposition_id = p.id
         JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
        WHERE p.kind = 'classification' AND p.subject_id = e.id
          AND ar.status = 'accepted' AND ar.polarity = 'positive'
     )
       AND NOT EXISTS (
         SELECT 1 FROM identity_mappings m
          WHERE m.from_entity_id = e.id AND m.reverted_at IS NULL
       )
     ORDER BY o.created_at ASC
     LIMIT 200
  `.execute(context.db)

  const recentRows = await sql<{
    id: string
    title: string
    created_at: Date
    content_text: string | null
  }>`
    SELECT s.id, s.title, s.created_at, sr.content_text
      FROM sources s
      JOIN source_revisions sr ON sr.source_id = s.id AND sr.revision = s.current_revision
     WHERE s.created_at >= ${since}
     ORDER BY s.created_at DESC
     LIMIT 6
  `.execute(context.db)

  const quietRows = await sql<{
    id: string
    title: string
    created_at: Date
    content_text: string | null
  }>`
    SELECT s.id, s.title, s.created_at, sr.content_text
      FROM sources s
      JOIN source_revisions sr ON sr.source_id = s.id AND sr.revision = s.current_revision
     WHERE s.last_opened_at IS NULL
       AND s.created_at < ${daysAgo(7)}
     ORDER BY s.created_at ASC
     LIMIT 200
  `.execute(context.db)

  const due: BriefItem[] = agenda.map((item) => ({
    kind: item.kind,
    id: item.id,
    label: item.label,
    detail: item.detail,
    date: item.dueDate,
    overdue: item.overdue,
    objectId: item.id,
  }))

  const waiting: BriefItem[] = []
  for (const proposal of proposalRows.rows.slice(0, 5)) {
    waiting.push({
      kind: 'proposal',
      id: proposal.id,
      label: proposal.summary || proposal.source_title,
      detail: `Interpretation waiting · ${proposal.source_title}`,
      date: proposal.created_at.toISOString(),
      overdue: false,
      objectId: proposal.source_id,
      sourceId: proposal.source_id,
    })
  }
  for (const question of questionRows.rows.slice(0, 5)) {
    waiting.push({
      kind: 'question',
      id: question.id,
      label: question.question,
      detail: `Question about ${question.source_title}`,
      date: question.created_at.toISOString(),
      overdue: false,
      sourceId: question.source_id,
    })
  }
  for (const conflict of conflicts.slice(0, 5)) {
    waiting.push({
      kind: 'conflict',
      id: conflict.id,
      label: `${conflict.subject.label} · ${conflict.propertyLabel}`,
      detail: `${conflict.claims.length} competing claims`,
      date: null,
      overdue: false,
      objectId: conflict.subject.id,
    })
  }
  for (const identity of identityRows.rows.slice(0, 5)) {
    waiting.push({
      kind: 'identity',
      id: identity.id,
      label: identity.label,
      detail: 'No accepted classification',
      date: identity.created_at.toISOString(),
      overdue: false,
      objectId: identity.id,
    })
  }

  const recent: BriefItem[] = recentRows.rows.map((source) => ({
    kind: 'source',
    id: source.id,
    label: source.title,
    detail: excerpt(source.content_text),
    date: source.created_at.toISOString(),
    overdue: false,
    objectId: source.id,
    sourceId: source.id,
  }))

  const resurfacing: ResurfacingItem[] = []
  for (const source of quietRows.rows.slice(0, 6)) {
    resurfacing.push({
      kind: 'source',
      id: source.id,
      label: source.title,
      detail: 'Captured and never opened',
      ageDays: ageDays(source.created_at),
      objectId: source.id,
      sourceId: source.id,
    })
  }
  for (const commitment of commitments.rows) {
    if (commitment.status !== 'open' || !commitment.dueDate) continue
    if (!commitment.overdue) continue
    const age = ageDays(new Date(`${dueBy(commitment.dueDate)}T00:00:00Z`))
    if (age < 7) continue
    resurfacing.push({
      kind: 'commitment',
      id: commitment.commitmentId,
      label: commitment.action ?? commitment.label,
      detail: `Promise to ${commitment.beneficiary.label} is ${age} days past due`,
      ageDays: age,
      objectId: commitment.commitmentId,
    })
  }
  for (const question of questionRows.rows) {
    const age = ageDays(question.created_at)
    if (age < 14) continue
    resurfacing.push({
      kind: 'question',
      id: question.id,
      label: question.question,
      detail: `Asked about ${question.source_title}`,
      ageDays: age,
      sourceId: question.source_id,
    })
  }
  for (const proposal of proposalRows.rows) {
    const age = ageDays(proposal.created_at)
    if (age < 7) continue
    resurfacing.push({
      kind: 'proposal',
      id: proposal.id,
      label: proposal.summary || proposal.source_title,
      detail: `Waiting on ${proposal.source_title}`,
      ageDays: age,
      objectId: proposal.source_id,
      sourceId: proposal.source_id,
    })
  }
  for (const identity of identityRows.rows) {
    const age = ageDays(identity.created_at)
    if (age < 7) continue
    resurfacing.push({
      kind: 'identity',
      id: identity.id,
      label: identity.label,
      detail: 'No accepted classification',
      ageDays: age,
      objectId: identity.id,
    })
  }
  resurfacing.sort((left, right) => right.ageDays - left.ageDays)

  const counts = {
    due: due.length,
    overdue: due.filter((item) => item.overdue).length,
    openTasks: tasks.totals.open,
    openCommitments: commitments.totals.open,
    openObligations: finance.rows.filter(
      (row) => row.dueDate && ['open', 'incomplete', 'conflict'].includes(row.status),
    ).length,
    waitingDecisions: proposalRows.rows.length + conflicts.length + identityRows.rows.length,
    openQuestions: questionRows.rows.length,
    conflicts: conflicts.length,
    unclassified: identityRows.rows.length,
    recentCaptures: recentRows.rows.length,
    resurfacing: resurfacing.length,
  }

  return {
    generatedAt: new Date().toISOString(),
    window,
    range: { from: today, to: horizon },
    headline: briefHeadline(counts, window),
    counts,
    due: due.slice(0, 30),
    waiting: waiting.slice(0, 10),
    recent,
    resurfacing: resurfacing.slice(0, 12),
  }
}
