import { dueBy, todayIsoDate } from '@datum/contracts'
import { formatMoneyExact } from '@datum/kernel'
import { commitmentsSummary, tasksSummary } from './commitments'
import type { ServiceContext } from './context'
import { financialSummary } from './finance'

export type AgendaKind = 'task' | 'commitment' | 'obligation'

export interface AgendaItem {
  kind: AgendaKind
  id: string
  label: string
  detail: string
  dueDate: string
  overdue: boolean
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

/**
 * Due work from the three operational surfaces. The item carries only what a
 * calendar, a brief or a dossier needs; the canonical object remains the source
 * of truth.
 */
export async function agendaItems(
  context: ServiceContext,
  options: { until?: string } = {},
): Promise<AgendaItem[]> {
  const [tasks, commitments, finance] = await Promise.all([
    tasksSummary(context),
    commitmentsSummary(context),
    financialSummary(context),
  ])
  const today = todayIsoDate(context.timezone)
  const items: AgendaItem[] = []

  for (const task of tasks.rows) {
    if (task.status !== 'open' || !task.dueDate) continue
    items.push({
      kind: 'task',
      id: task.taskId,
      label: task.action ?? task.label,
      detail: 'Task',
      dueDate: task.dueDate,
      overdue: task.overdue,
    })
  }

  for (const commitment of commitments.rows) {
    if (commitment.status !== 'open' || !commitment.dueDate) continue
    items.push({
      kind: 'commitment',
      id: commitment.commitmentId,
      label: commitment.action ?? commitment.label,
      detail:
        commitment.beneficiary.id === context.ownerEntityId
          ? `${commitment.committer.label} promised you`
          : `Promise to ${commitment.beneficiary.label}`,
      dueDate: commitment.dueDate,
      overdue: commitment.overdue,
    })
  }

  for (const row of finance.rows) {
    if (!row.dueDate) continue
    if (!['open', 'incomplete', 'conflict'].includes(row.status)) continue
    const amount =
      row.balance !== null
        ? `${formatMoneyExact(row.balance, row.currency)} left`
        : row.principal !== null
          ? formatMoneyExact(row.principal, row.currency)
          : row.currency
    items.push({
      kind: 'obligation',
      id: row.obligationId,
      label:
        row.debtor.id === context.ownerEntityId
          ? `You owe ${row.creditor.label}`
          : row.creditor.id === context.ownerEntityId
            ? `${row.debtor.label} owes you`
            : `${row.debtor.label} owes ${row.creditor.label}`,
      detail: amount,
      dueDate: row.dueDate,
      overdue: dueBy(row.dueDate) < today,
    })
  }

  const horizon = options.until ?? addDays(today, 365 * 20)
  return items
    .filter((item) => item.dueDate <= horizon)
    .sort((left, right) => dueBy(left.dueDate).localeCompare(dueBy(right.dueDate)))
}

export function briefingRange(
  window: 'day' | 'week',
  timezone: string,
): {
  today: string
  horizon: string
} {
  const today = todayIsoDate(timezone)
  return { today, horizon: addDays(today, window === 'day' ? 0 : 7) }
}
