import type { EvidenceInput } from '@datum/contracts'
import {
  type FinancialSummary,
  type FinancialSummaryRow,
  type MoneyValue,
  partialDateRange,
  type Value,
} from '@datum/contracts'
import type { CatalogSnapshot } from '@datum/database'
import { addDecimalStrings, compareDecimalStrings, subtractDecimalStrings } from '@datum/kernel'
import type { ChangeRecorder } from './changeset.js'
import type { ServiceContext } from './context.js'
import { objectLabels } from './labels.js'
import {
  currentPropertyClaims,
  currentRelationExistence,
  evidenceForAssertions,
  participantsForRelations,
} from './queries.js'
import { createRelation } from './relations.js'

function moneyOf(value: Value): MoneyValue | null {
  return value.kind === 'money' ? value : null
}

function distinctAmounts(
  claims: Array<{ value: Value }>,
): Array<{ amount: string; currency: string }> {
  const seen = new Map<string, { amount: string; currency: string }>()
  for (const claim of claims) {
    const money = moneyOf(claim.value)
    if (money)
      seen.set(`${money.amount}|${money.currency}`, {
        amount: money.amount,
        currency: money.currency,
      })
  }
  return [...seen.values()]
}

export async function financialSummary(context: ServiceContext): Promise<FinancialSummary> {
  const warnings: FinancialSummary['warnings'] = []
  const obligations = await currentRelationExistence(context.db, {
    definitionKeys: ['core.obligation'],
  })
  const obligationIds = obligations.map((obligation) => obligation.relationId)
  const obligationParticipants = await participantsForRelations(context.db, obligationIds)
  const obligationClaims = await currentPropertyClaims(context.db, {
    subjectIds: obligationIds,
    propertyKeys: ['core.amount', 'core.due', 'core.settled'],
  })

  const allocations = await currentRelationExistence(context.db, {
    definitionKeys: ['core.allocation'],
  })
  const allocationIds = allocations.map((allocation) => allocation.relationId)
  const allocationParticipants = await participantsForRelations(context.db, allocationIds)
  const allocationClaims = await currentPropertyClaims(context.db, {
    subjectIds: allocationIds,
    propertyKeys: ['core.amount'],
  })

  const payments = await currentRelationExistence(context.db, {
    definitionKeys: ['core.payment'],
  })
  const paymentIds = payments.map((payment) => payment.relationId)
  const paymentClaims = await currentPropertyClaims(context.db, {
    subjectIds: paymentIds,
    propertyKeys: ['core.amount', 'core.occurred_at'],
  })

  const labelIds = new Set<string>()
  for (const participant of [...obligationParticipants, ...allocationParticipants]) {
    if (participant.objectId) labelIds.add(participant.objectId)
  }
  const labels = await objectLabels(context.db, [...labelIds])
  const evidenceMap = await evidenceForAssertions(
    context.db,
    obligationClaims.map((claim) => claim.assertionId),
  )

  const claimsBySubject = new Map<string, typeof obligationClaims>()
  for (const claim of [...obligationClaims, ...allocationClaims, ...paymentClaims]) {
    const list = claimsBySubject.get(claim.subjectId) ?? []
    list.push(claim)
    claimsBySubject.set(claim.subjectId, list)
  }

  const allocationByObligation = new Map<
    string,
    Array<{
      allocationId: string
      paymentId: string | null
      amounts: Array<{ amount: string; currency: string }>
    }>
  >()
  for (const allocation of allocations) {
    const participants = allocationParticipants.filter(
      (p) => p.relationId === allocation.relationId,
    )
    const obligationParticipant = participants.find((p) => p.roleKey === 'obligation')
    const paymentParticipant = participants.find((p) => p.roleKey === 'payment')
    if (!obligationParticipant?.objectId) continue
    const amounts = distinctAmounts(
      (claimsBySubject.get(allocation.relationId) ?? []).filter(
        (c) => c.propertyKey === 'core.amount',
      ),
    )
    const bucket = allocationByObligation.get(obligationParticipant.objectId) ?? []
    bucket.push({
      allocationId: allocation.relationId,
      paymentId: paymentParticipant?.objectId ?? null,
      amounts,
    })
    allocationByObligation.set(obligationParticipant.objectId, bucket)
  }

  const allocatedPaymentIds = new Set<string>()
  for (const bucket of allocationByObligation.values()) {
    for (const allocation of bucket)
      if (allocation.paymentId) allocatedPaymentIds.add(allocation.paymentId)
  }

  const rows: FinancialSummaryRow[] = []
  for (const obligation of obligations) {
    const participants = obligationParticipants.filter(
      (p) => p.relationId === obligation.relationId,
    )
    const debtor = participants.find((p) => p.roleKey === 'debtor')
    const creditor = participants.find((p) => p.roleKey === 'creditor')
    const claims = claimsBySubject.get(obligation.relationId) ?? []
    const principalClaims = claims.filter((c) => c.propertyKey === 'core.amount')
    const principals = distinctAmounts(principalClaims)
    const dueClaim = claims.find((c) => c.propertyKey === 'core.due')
    const settledClaim = claims.find(
      (c) => c.propertyKey === 'core.settled' && c.value.kind === 'boolean' && c.value.value,
    )
    const issues: string[] = []
    let currency = principals[0]?.currency ?? 'EUR'
    const principal: string | null =
      principals.length === 1 ? (principals[0]?.amount ?? null) : null
    if (principals.length === 0) issues.push('principal amount unknown')
    if (principals.length > 1) {
      const different = principals.some(
        (p) => p.currency !== principals[0]?.currency || p.amount !== principals[0]?.amount,
      )
      if (different) issues.push('conflicting principal amounts')
    }
    if (principals.length > 1) {
      const currencies = new Set(principals.map((p) => p.currency))
      if (currencies.size > 1) issues.push('multiple currencies')
    }

    let allocated = '0'
    const allocationCurrencies = new Set<string>()
    for (const allocation of allocationByObligation.get(obligation.relationId) ?? []) {
      if (allocation.amounts.length === 0) {
        issues.push('allocation amount unknown')
        continue
      }
      for (const amount of allocation.amounts) {
        allocationCurrencies.add(amount.currency)
        if (currency && amount.currency !== currency) {
          issues.push('allocation currency differs')
          continue
        }
        allocated = addDecimalStrings([allocated, amount.amount])
      }
    }
    if (allocationCurrencies.size > 1) issues.push('allocations use multiple currencies')
    if (principals.length > 1) currency = principals[0]?.currency ?? currency

    const conflictIssues = issues.some((issue) =>
      [
        'conflicting principal amounts',
        'multiple currencies',
        'allocation currency differs',
        'allocations use multiple currencies',
      ].includes(issue),
    )
    const incompleteIssue = issues.some((issue) => issue === 'allocation amount unknown')
    const balance: string | null =
      principal === null || conflictIssues || incompleteIssue
        ? null
        : subtractDecimalStrings(principal, allocated)
    let status: FinancialSummaryRow['status'] = 'open'
    if (conflictIssues) status = 'conflict'
    else if (principal === null || incompleteIssue) status = 'incomplete'
    else if (balance !== null && compareDecimalStrings(balance, '0') < 0) status = 'overpaid'
    else if (balance !== null && compareDecimalStrings(balance, '0') === 0) status = 'paid'
    else if (settledClaim) status = 'reported_settled'

    const dueDate = dueClaim?.value.kind === 'date' ? dueClaim.value.value : null
    rows.push({
      obligationId: obligation.relationId,
      obligationLabel: labels.get(obligation.relationId) ?? 'Obligation',
      debtor: {
        ...(debtor?.objectId ? { id: debtor.objectId } : {}),
        label: debtor?.objectId ? (labels.get(debtor.objectId) ?? 'Debtor') : 'Unknown debtor',
      },
      creditor: {
        ...(creditor?.objectId ? { id: creditor.objectId } : {}),
        label: creditor?.objectId
          ? (labels.get(creditor.objectId) ?? 'Creditor')
          : 'Unknown creditor',
      },
      currency,
      principal,
      allocated,
      balance,
      dueDate,
      status,
      issues,
      evidence:
        claimsBySubject
          .get(obligation.relationId)
          ?.flatMap((claim) => evidenceMap.get(claim.assertionId) ?? [])
          .slice(0, 10)
          .map((item) => ({
            id: item.id,
            excerpt: item.excerpt,
            sourceId: item.sourceId,
          })) ?? [],
    })
  }

  const totals = new Map<
    string,
    { knownBalance: string; obligations: number; incomplete: number }
  >()
  for (const row of rows) {
    const bucket = totals.get(row.currency) ?? { knownBalance: '0', obligations: 0, incomplete: 0 }
    bucket.obligations += 1
    if (row.balance === null) bucket.incomplete += 1
    else bucket.knownBalance = addDecimalStrings([bucket.knownBalance, row.balance])
    totals.set(row.currency, bucket)
  }

  const incomplete = rows.filter((row) => row.balance === null).length
  if (incomplete > 0) {
    warnings.push({
      code: 'INCOMPLETE_OBLIGATIONS',
      message: `${incomplete} obligation${incomplete === 1 ? '' : 's'} have an unknown or conflicting principal`,
      count: incomplete,
    })
  }
  const conflicts = rows.filter((row) => row.status === 'conflict').length
  if (conflicts > 0) {
    warnings.push({
      code: 'CONFLICTING_OBLIGATIONS',
      message: `${conflicts} obligation${conflicts === 1 ? '' : 's'} have conflicting or incompatible records`,
      count: conflicts,
    })
  }

  const unallocatedPayments: FinancialSummary['unallocatedPayments'] = []
  for (const payment of payments) {
    if (allocatedPaymentIds.has(payment.relationId)) continue
    const claims = claimsBySubject.get(payment.relationId) ?? []
    const amount = claims.find((c) => c.propertyKey === 'core.amount')
    const money = amount ? moneyOf(amount.value) : null
    if (!money) continue
    const occurred = claims.find((c) => c.propertyKey === 'core.occurred_at')
    unallocatedPayments.push({
      paymentId: payment.relationId,
      amount: money.amount,
      currency: money.currency,
      paidAt: occurred?.value.kind === 'date' ? occurred.value.value : null,
      label: labels.get(payment.relationId) ?? 'Payment',
    })
  }
  if (unallocatedPayments.length > 0) {
    warnings.push({
      code: 'UNALLOCATED_PAYMENTS',
      message: `${unallocatedPayments.length} payment${unallocatedPayments.length === 1 ? '' : 's'} are not allocated to an obligation`,
      count: unallocatedPayments.length,
    })
  }

  return {
    rows,
    totals: [...totals.entries()].map(([currency, bucket]) => ({ currency, ...bucket })),
    unallocatedPayments,
    warnings,
    completeness: warnings.length === 0 ? 'complete' : 'partial',
  }
}

export interface RecordPaymentOptions {
  obligationId: string
  amount: MoneyValue
  paidAt: string
  evidence?: EvidenceInput[]
  note?: string
  changesetId: string
}

export async function recordPayment(
  context: ServiceContext,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  options: RecordPaymentOptions,
): Promise<{ paymentId: string; allocationId: string }> {
  const existence = await currentRelationExistence(context.db, {
    relationIds: [options.obligationId],
    definitionKeys: ['core.obligation'],
  })
  if (!existence.length) {
    const error = new Error('Obligation not found or not accepted')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  const participants = await participantsForRelations(context.db, [options.obligationId])
  const debtor = participants.find((p) => p.roleKey === 'debtor')?.objectId
  const creditor = participants.find((p) => p.roleKey === 'creditor')?.objectId
  if (!debtor || !creditor) {
    const error = new Error('Obligation is missing its debtor or creditor')
    Object.assign(error, { code: 'INCOMPLETE' })
    throw error
  }
  const claims = await currentPropertyClaims(context.db, {
    subjectIds: [options.obligationId],
    propertyKeys: ['core.amount'],
  })
  const principals = distinctAmounts(claims)
  if (principals.length !== 1) {
    const error = new Error(
      principals.length === 0
        ? 'The obligation has no accepted principal amount'
        : 'The obligation has conflicting principal amounts; resolve the conflict before recording a payment',
    )
    Object.assign(error, { code: principals.length === 0 ? 'INCOMPLETE' : 'CONFLICT' })
    throw error
  }
  const [principalMoney] = principals
  if (!principalMoney) {
    const error = new Error('The obligation has no accepted principal amount')
    Object.assign(error, { code: 'INCOMPLETE' })
    throw error
  }
  if (principalMoney.currency !== options.amount.currency) {
    const error = new Error(
      `The obligation is in ${principalMoney.currency}; this payment is in ${options.amount.currency}`,
    )
    Object.assign(error, { code: 'INCOMPATIBLE_UNIT' })
    throw error
  }
  if (compareDecimalStrings(options.amount.amount, '0') <= 0) {
    const error = new Error('A payment amount must be positive')
    Object.assign(error, { code: 'VALIDATION' })
    throw error
  }
  const qualifiers = {
    basis: 'stated' as const,
    status: 'accepted' as const,
    modality: 'actual' as const,
    polarity: 'positive' as const,
    ...(options.evidence ? { evidence: options.evidence } : {}),
  }
  const payment = await createRelation(context.db, context, catalog, recorder, {
    typeKey: 'core.payment',
    roles: { payer: { entityId: debtor }, payee: { entityId: creditor } },
    properties: [
      { propertyKey: 'core.amount', value: options.amount },
      {
        propertyKey: 'core.occurred_at',
        value: { kind: 'date', value: options.paidAt, precision: 'day' },
      },
    ],
    qualifiers,
    changesetId: options.changesetId,
  })
  const allocation = await createRelation(context.db, context, catalog, recorder, {
    typeKey: 'core.allocation',
    roles: {
      payment: { entityId: payment.relationId },
      obligation: { entityId: options.obligationId },
    },
    properties: [{ propertyKey: 'core.amount', value: options.amount }],
    qualifiers,
    changesetId: options.changesetId,
  })
  if (options.note) {
    recorder.record({
      kind: 'payment-note',
      objectId: payment.relationId,
      label: options.note,
      payload: { note: options.note },
    })
  }
  return { paymentId: payment.relationId, allocationId: allocation.relationId }
}

export function dueDateStart(value: Value): string | null {
  return value.kind === 'date' ? partialDateRange(value.value).start : null
}
