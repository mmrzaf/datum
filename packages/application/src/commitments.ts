import {
  type CommitmentRow,
  type CommitmentsResponse,
  type EvidenceInput,
  partialDateRange,
  type TaskRow,
  type TasksResponse,
  todayIsoDate,
} from '@datum/contracts'
import type { CatalogSnapshot } from '@datum/database'
import { sql } from 'kysely'
import type { ChangeRecorder } from './changeset'
import { recordPropertyClaim } from './claims'
import type { ServiceContext } from './context'
import { createEntity } from './entities'
import { objectLabels } from './labels'
import {
  currentPropertyClaims,
  currentRelationExistence,
  evidenceForAssertions,
  participantsForRelations,
} from './queries'
import { createRelation } from './relations'

function dateEnd(value: { kind: string; value?: string }): string | null {
  if (!value.value) return null
  if (value.kind === 'date') return partialDateRange(value.value).end
  if (value.kind === 'instant') return value.value.slice(0, 10)
  return null
}

// A promise or plan is recorded as an intention, not as a fact about the world.
// The operational views still have to see it, or a captured promise would
// disappear from the task and commitment surfaces that exist to act on it.
const OPERATIONAL_MODALITIES = ['actual', 'intended'] as const

export async function commitmentsSummary(context: ServiceContext): Promise<CommitmentsResponse> {
  const commitments = await currentRelationExistence(context.db, {
    definitionKeys: ['core.commitment'],
    modalities: OPERATIONAL_MODALITIES,
  })
  const ids = commitments.map((commitment) => commitment.relationId)
  const participants = await participantsForRelations(context.db, ids)
  const claims = await currentPropertyClaims(context.db, {
    subjectIds: ids,
    propertyKeys: [
      'core.action',
      'core.due',
      'core.condition',
      'core.completed_at',
      'core.cancelled_at',
    ],
    modalities: OPERATIONAL_MODALITIES,
  })
  const labels = await objectLabels(
    context.db,
    participants.map((participant) => participant.objectId).filter((id): id is string => !!id),
  )
  const evidenceMap = await evidenceForAssertions(
    context.db,
    claims.map((claim) => claim.assertionId),
  )
  const today = todayIsoDate(context.timezone)
  const rows: CommitmentRow[] = []
  for (const commitment of commitments) {
    const roleRows = participants.filter((p) => p.relationId === commitment.relationId)
    const committer = roleRows.find((p) => p.roleKey === 'committer')?.objectId
    const beneficiary = roleRows.find((p) => p.roleKey === 'beneficiary')?.objectId
    const ownClaims = claims.filter((claim) => claim.subjectId === commitment.relationId)
    const actionClaim = ownClaims.find((claim) => claim.propertyKey === 'core.action')
    const dueClaim = ownClaims.find((claim) => claim.propertyKey === 'core.due')
    const conditionClaim = ownClaims.find((claim) => claim.propertyKey === 'core.condition')
    const completedClaim = ownClaims.find((claim) => claim.propertyKey === 'core.completed_at')
    const cancelledClaim = ownClaims.find((claim) => claim.propertyKey === 'core.cancelled_at')
    const dueDate =
      dueClaim?.value.kind === 'date'
        ? dueClaim.value.value
        : dueClaim?.value.kind === 'instant'
          ? dueClaim.value.value.slice(0, 10)
          : null
    const dueEnd = dueClaim ? dateEnd(dueClaim.value as { kind: string; value?: string }) : null
    const overdue = !completedClaim && !cancelledClaim && dueEnd !== null && dueEnd < today
    const status = completedClaim ? 'done' : cancelledClaim ? 'cancelled' : 'open'
    const incomplete = !actionClaim || !beneficiary || !committer
    rows.push({
      commitmentId: commitment.relationId,
      label: actionClaim?.value.kind === 'text' ? actionClaim.value.value : 'Commitment',
      committer: {
        ...(committer ? { id: committer } : {}),
        label: committer ? (labels.get(committer) ?? 'Committer') : 'Unknown committer',
      },
      beneficiary: {
        ...(beneficiary ? { id: beneficiary } : {}),
        label: beneficiary ? (labels.get(beneficiary) ?? 'Beneficiary') : 'Unknown beneficiary',
      },
      action: actionClaim?.value.kind === 'text' ? actionClaim.value.value : null,
      dueDate,
      condition: conditionClaim?.value.kind === 'text' ? conditionClaim.value.value : null,
      status,
      overdue,
      incomplete,
      evidence: ownClaims
        .flatMap((claim) => evidenceMap.get(claim.assertionId) ?? [])
        .slice(0, 10)
        .map((item) => ({
          id: item.id,
          excerpt: item.excerpt,
          sourceId: item.sourceId,
        })),
    })
  }
  const open = rows.filter((row) => row.status === 'open')
  return {
    rows,
    totals: {
      open: open.length,
      overdue: open.filter((row) => row.overdue).length,
      incomplete: open.filter((row) => row.incomplete).length,
    },
    warnings: open.some((row) => row.incomplete)
      ? [
          {
            code: 'INCOMPLETE_COMMITMENTS',
            message: 'Some open commitments are missing an action, party or date',
          },
        ]
      : [],
  }
}

export async function completeCommitment(
  context: ServiceContext,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  options: {
    commitmentId: string
    completedAt: string
    evidence?: EvidenceInput[]
    note?: string
    changesetId: string
  },
): Promise<void> {
  const existence = await currentRelationExistence(context.db, {
    relationIds: [options.commitmentId],
    definitionKeys: ['core.commitment'],
    modalities: OPERATIONAL_MODALITIES,
  })
  if (!existence.length) {
    const task = await sql<{ id: string }>`
      SELECT p.subject_id AS id
        FROM propositions p
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
        JOIN definitions d ON d.id = p.definition_id
       WHERE p.kind = 'classification'
         AND p.subject_id = ${options.commitmentId}
         AND d.key = 'core.task'
         AND ar.status = 'accepted'
         AND ar.polarity = 'positive'
       LIMIT 1
    `.execute(context.db)
    if (!task.rows.length) {
      const error = new Error('Task or commitment not found or not accepted')
      Object.assign(error, { code: 'NOT_FOUND' })
      throw error
    }
  }
  const existing = await currentPropertyClaims(context.db, {
    subjectIds: [options.commitmentId],
    propertyKeys: ['core.completed_at', 'core.cancelled_at'],
  })
  if (existing.some((claim) => claim.propertyKey === 'core.completed_at')) {
    const error = new Error(
      'This task or commitment is already completed; revise its claim instead',
    )
    Object.assign(error, { code: 'CONFLICT' })
    throw error
  }
  if (existing.some((claim) => claim.propertyKey === 'core.cancelled_at')) {
    const error = new Error('This task or commitment is cancelled and cannot be completed')
    Object.assign(error, { code: 'CONFLICT' })
    throw error
  }
  await recordPropertyClaim(context.db, context, catalog, recorder, {
    changesetId: options.changesetId,
    subjectId: options.commitmentId,
    propertyKey: 'core.completed_at',
    value: { kind: 'date', value: options.completedAt, precision: 'day' },
    qualifiers: {
      basis: 'stated',
      status: 'accepted',
      modality: 'actual',
      ...(options.evidence ? { evidence: options.evidence } : {}),
    },
  })
  if (options.note) {
    recorder.record({
      kind: 'completion-note',
      objectId: options.commitmentId,
      label: options.note,
      payload: { note: options.note },
    })
  }
}

export async function tasksSummary(context: ServiceContext): Promise<TasksResponse> {
  const definition = await context.db
    .selectFrom('definitions')
    .select('id')
    .where('key', '=', 'core.task')
    .executeTakeFirst()
  if (!definition) return { rows: [], totals: { open: 0, overdue: 0, done: 0 } }
  const rows = await context.db
    .selectFrom('propositions')
    .innerJoin('assertions', 'assertions.current_proposition_id', 'propositions.id')
    .innerJoin('assertion_revisions', (join) =>
      join
        .onRef('assertion_revisions.assertion_id', '=', 'assertions.id')
        .onRef('assertion_revisions.revision', '=', 'assertions.current_revision'),
    )
    .select('propositions.subject_id')
    .where('propositions.kind', '=', 'classification')
    .where('propositions.definition_id', '=', definition.id)
    .where('assertion_revisions.status', '=', 'accepted')
    .where('assertion_revisions.polarity', '=', 'positive')
    .execute()
  const ids = [...new Set(rows.map((row) => row.subject_id).filter((id): id is string => !!id))]
  const claims = await currentPropertyClaims(context.db, {
    subjectIds: ids,
    propertyKeys: [
      'core.action',
      'core.due',
      'core.completed_at',
      'core.cancelled_at',
      'core.priority',
    ],
    modalities: OPERATIONAL_MODALITIES,
  })
  const labels = await objectLabels(context.db, ids)
  const today = todayIsoDate(context.timezone)
  const taskRows: TaskRow[] = ids.map((taskId) => {
    const own = claims.filter((claim) => claim.subjectId === taskId)
    const action = own.find((claim) => claim.propertyKey === 'core.action')
    const due = own.find((claim) => claim.propertyKey === 'core.due')
    const completed = own.find((claim) => claim.propertyKey === 'core.completed_at')
    const cancelled = own.find((claim) => claim.propertyKey === 'core.cancelled_at')
    const priority = own.find((claim) => claim.propertyKey === 'core.priority')
    const dueEnd = due ? dateEnd(due.value as { kind: string; value?: string }) : null
    const status = completed ? 'done' : cancelled ? 'cancelled' : 'open'
    return {
      taskId,
      label: labels.get(taskId) ?? 'Task',
      action: action?.value.kind === 'text' ? action.value.value : null,
      dueDate:
        due?.value.kind === 'date'
          ? due.value.value
          : due?.value.kind === 'instant'
            ? due.value.value.slice(0, 10)
            : null,
      priority: priority?.value.kind === 'text' ? priority.value.value : null,
      status,
      overdue: status === 'open' && dueEnd !== null && dueEnd < today,
      incomplete: !action,
    }
  })
  const open = taskRows.filter((row) => row.status === 'open')
  return {
    rows: taskRows,
    totals: {
      open: open.length,
      overdue: open.filter((row) => row.overdue).length,
      done: taskRows.filter((row) => row.status === 'done').length,
    },
  }
}

export async function createTask(
  context: ServiceContext,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  options: {
    changesetId: string
    label: string
    description?: string
    due?: string
    projectIds?: string[]
    evidence?: EvidenceInput[]
  },
): Promise<string> {
  const taskId = await createEntity(context.db, context, catalog, recorder, {
    label: options.label,
    typeKeys: ['core.task'],
    ...(options.description ? { description: options.description } : {}),
    qualifiers: {
      basis: 'stated',
      status: 'accepted',
      modality: 'actual',
      ...(options.evidence ? { evidence: options.evidence } : {}),
    },
    changesetId: options.changesetId,
  })
  // The task action is the label; record it explicitly so it is queryable.
  await recordPropertyClaim(context.db, context, catalog, recorder, {
    changesetId: options.changesetId,
    subjectId: taskId,
    propertyKey: 'core.action',
    value: { kind: 'text', value: options.label },
    qualifiers: { basis: 'stated', status: 'accepted', modality: 'actual' },
  })
  if (options.due) {
    await recordPropertyClaim(context.db, context, catalog, recorder, {
      changesetId: options.changesetId,
      subjectId: taskId,
      propertyKey: 'core.due',
      value: options.due.includes('T')
        ? { kind: 'instant', value: options.due }
        : { kind: 'date', value: options.due, precision: 'day' },
      qualifiers: { basis: 'stated', status: 'accepted', modality: 'actual' },
    })
  }
  for (const projectId of options.projectIds ?? []) {
    await createRelation(context.db, context, catalog, recorder, {
      typeKey: 'core.related_to',
      roles: { subject: { entityId: taskId }, object: { entityId: projectId } },
      qualifiers: { basis: 'stated', status: 'accepted', modality: 'actual' },
      changesetId: options.changesetId,
    })
  }
  return taskId
}
