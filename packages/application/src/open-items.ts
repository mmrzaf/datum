import type { AssertionStatus, EpistemicBasis, EvidenceInput, MoneyValue } from '@datum/contracts'
import type { CatalogSnapshot } from '@datum/database'
import { compareDecimalStrings } from '@datum/kernel'
import type { ChangeRecorder } from './changeset'
import { recordPropertyClaim } from './claims'
import { commitmentsSummary, completeCommitment, tasksSummary } from './commitments'
import type { ServiceContext } from './context'
import { financialSummary, recordPayment } from './finance'
import { currentPropertyClaims } from './queries'
import { reviseAssertion } from './revisions'

/** Something still to be done or paid: a task, a promise or money owed. */
export interface OpenItem {
  id: string
  kind: 'task' | 'commitment' | 'obligation'
  /** Who owes what to whom, in words. */
  label: string
  dueDate: string | null
  /** For money: what is left to pay, when the amount is known. */
  balance: MoneyValue | null
}

/** What can become of an open item. */
export const OPEN_ITEM_CHANGES = ['done', 'paid', 'dropped', 'moved'] as const
export type OpenItemChange = (typeof OPEN_ITEM_CHANGES)[number]

export function isOpenItemChange(change: string): change is OpenItemChange {
  return (OPEN_ITEM_CHANGES as readonly string[]).includes(change)
}

export async function openItems(context: ServiceContext): Promise<Map<string, OpenItem>> {
  const [tasks, commitments, finance] = await Promise.all([
    tasksSummary(context),
    commitmentsSummary(context),
    financialSummary(context),
  ])
  const items = new Map<string, OpenItem>()
  const party = (side: { id?: string; label: string }) =>
    side.id === context.ownerEntityId ? 'the owner' : side.label
  for (const row of tasks.rows) {
    if (row.status !== 'open') continue
    items.set(row.taskId, {
      id: row.taskId,
      kind: 'task',
      label: row.action ?? row.label,
      dueDate: row.dueDate,
      balance: null,
    })
  }
  for (const row of commitments.rows) {
    if (row.status !== 'open') continue
    items.set(row.commitmentId, {
      id: row.commitmentId,
      kind: 'commitment',
      label: `${party(row.committer)} promised ${party(row.beneficiary)}: ${row.action ?? row.label}`,
      dueDate: row.dueDate,
      balance: null,
    })
  }
  for (const row of finance.rows) {
    if (!['open', 'incomplete', 'conflict'].includes(row.status)) continue
    items.set(row.obligationId, {
      id: row.obligationId,
      kind: 'obligation',
      label: `${party(row.debtor)} owes ${party(row.creditor)}${
        row.balance !== null ? ` ${row.balance} ${row.currency}` : ''
      }`,
      dueDate: row.dueDate,
      balance:
        row.balance !== null
          ? { kind: 'money', amount: row.balance, currency: row.currency }
          : null,
    })
  }
  return items
}

/** Why a change makes no sense for an item, or null when it does. */
export function openItemProblem(
  item: OpenItem,
  change: OpenItemChange,
  details: { due?: string | undefined; amount?: MoneyValue | undefined },
): string | null {
  if (item.kind === 'obligation' ? change === 'done' || change === 'dropped' : change === 'paid') {
    return `“${item.label}” cannot be ${change}`
  }
  if (change === 'moved' && !details.due) return `The new date for “${item.label}” is missing`
  if (change === 'paid' && details.amount) {
    if (compareDecimalStrings(details.amount.amount, '0') <= 0) {
      return 'A payment amount must be positive'
    }
    if (item.balance && item.balance.currency !== details.amount.currency) {
      return `“${item.label}” is in ${item.balance.currency}, not ${details.amount.currency}`
    }
  }
  return null
}

/**
 * Records what became of an open item. What the owner says goes through the same steps as doing it
 * by hand. Someone else's word is written beside it under their name and changes nothing the owner
 * sees as theirs to do.
 *
 * Money said to be paid without an amount is recorded as settled: the amount paid is not known,
 * and none is made up.
 */
export async function changeOpenItem(
  context: ServiceContext,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  options: {
    item: OpenItem
    change: OpenItemChange
    /** The day it was done, paid or dropped. */
    on: string
    /** For `moved`: the new date. */
    due?: string
    duePrecision?: 'year' | 'month' | 'day'
    amount?: MoneyValue
    basis: EpistemicBasis
    status: AssertionStatus
    assertedById?: string
    evidence: EvidenceInput[]
    changesetId: string
  },
): Promise<void> {
  const { item, change, changesetId, evidence } = options
  const own = !options.assertedById || options.assertedById === context.ownerEntityId
  const claim = (propertyKey: string, value: Parameters<typeof recordPropertyClaim>[4]['value']) =>
    recordPropertyClaim(context.db, context, catalog, recorder, {
      changesetId,
      subjectId: item.id,
      propertyKey,
      value,
      qualifiers: {
        basis: options.basis,
        status: options.status,
        modality: 'actual',
        ...(options.assertedById ? { assertedById: options.assertedById } : {}),
        evidence,
      },
    })
  const day = { kind: 'date', value: options.on, precision: 'day' } as const
  switch (change) {
    case 'done':
      if (own) {
        await completeCommitment(context, catalog, recorder, {
          commitmentId: item.id,
          completedAt: options.on,
          evidence,
          changesetId,
        })
      } else await claim('core.completed_at', day)
      return
    case 'dropped':
      await claim('core.cancelled_at', day)
      return
    case 'paid':
      if (own && options.amount && item.balance) {
        await recordPayment(context, catalog, recorder, {
          obligationId: item.id,
          amount: options.amount,
          paidAt: options.on,
          evidence,
          changesetId,
        })
      } else await claim('core.settled', { kind: 'boolean', value: true })
      return
    case 'moved': {
      if (!options.due) throw new Error(`The new date for “${item.label}” is missing`)
      const due = {
        kind: 'date',
        value: options.due,
        precision: options.duePrecision ?? 'day',
      } as const
      const current = own
        ? (
            await currentPropertyClaims(context.db, {
              subjectIds: [item.id],
              propertyKeys: ['core.due'],
              modalities: ['actual', 'intended'],
            })
          )[0]
        : undefined
      if (!current) {
        await claim('core.due', due)
        return
      }
      await reviseAssertion(context.db, catalog, recorder, {
        assertionId: current.assertionId,
        expectedRevision: current.revision,
        replacementValue: due,
        evidence,
        appendEvidence: true,
        note: 'Moved, as a later note says',
        changesetId,
      })
    }
  }
}
