import type { MergePreview, ObjectSummary } from '@datum/contracts'
import { valueEquals } from '@datum/kernel'
import { sql } from 'kysely'
import type { ServiceContext } from './context.js'
import { objectLabels } from './labels.js'
import { loadObjectSummaries } from './objects.js'
import { currentPropertyClaims } from './queries.js'

export async function mergePreview(
  context: ServiceContext,
  fromId: string,
  intoId: string,
): Promise<MergePreview> {
  if (fromId === intoId) {
    const error = new Error('Cannot merge an entity into itself')
    Object.assign(error, { code: 'VALIDATION' })
    throw error
  }
  if (fromId === context.ownerEntityId) {
    const error = new Error('The owner identity cannot be merged away')
    Object.assign(error, { code: 'FORBIDDEN' })
    throw error
  }
  const entities = await context.db
    .selectFrom('entities')
    .select('id')
    .where('id', 'in', [fromId, intoId])
    .execute()
  if (entities.length !== 2) {
    const error = new Error('Both identities must be existing entities')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  const active = await context.db
    .selectFrom('identity_mappings')
    .select(['from_entity_id', 'to_entity_id'])
    .where('reverted_at', 'is', null)
    .where((expression) =>
      expression.or([
        expression('from_entity_id', '=', fromId),
        expression('from_entity_id', '=', intoId),
        expression('to_entity_id', '=', fromId),
      ]),
    )
    .execute()
  if (active.length) {
    const error = new Error(
      'One of these identities already participates in a merge. Unmerge it before merging again.',
    )
    Object.assign(error, { code: 'CONFLICT' })
    throw error
  }
  const summaries = await loadObjectSummaries(context.db, [fromId, intoId])
  const counts = await sql<{
    assertions: string
    aliases: string
    participants: string
    perspectives: string
  }>`
    SELECT
      (SELECT count(*)::text FROM propositions p WHERE p.subject_id = ${fromId}) AS assertions,
      (SELECT count(*)::text FROM identity_aliases WHERE entity_id = ${fromId}) AS aliases,
      (SELECT count(*)::text FROM relation_participants WHERE object_id = ${fromId}) AS participants,
      (SELECT count(*)::text FROM assertion_revisions WHERE asserted_by_id = ${fromId} OR reported_by_id = ${fromId}) AS perspectives
  `.execute(context.db)
  const count = counts.rows[0]
  const claims = await currentPropertyClaims(context.db, {
    subjectIds: [fromId, intoId],
    statuses: ['accepted'],
  })
  const labels = await objectLabels(context.db, [fromId, intoId])
  const fromClaims = claims.filter((claim) => claim.subjectId === fromId)
  const intoClaims = claims.filter((claim) => claim.subjectId === intoId)
  const conflicts: MergePreview['conflicts'] = []
  const reported = new Set<string>()
  for (const left of fromClaims) {
    for (const right of intoClaims.filter((claim) => claim.propertyKey === left.propertyKey)) {
      if (valueEquals(left.value, right.value) || reported.has(left.propertyKey)) continue
      reported.add(left.propertyKey)
      const leftValue = JSON.stringify(left.value)
      const rightValue = JSON.stringify(right.value)
      conflicts.push({
        property: left.propertyKey,
        fromValue: left.value.kind === 'text' ? left.value.value : leftValue,
        intoValue: right.value.kind === 'text' ? right.value.value : rightValue,
      })
    }
  }
  const emptySummary = (id: string): ObjectSummary => ({
    id,
    kind: 'entity',
    label: labels.get(id) ?? 'Entity',
    typeKeys: [],
    typeLabels: [],
    createdAt: new Date().toISOString(),
  })
  return {
    from: summaries.get(fromId) ?? emptySummary(fromId),
    into: summaries.get(intoId) ?? emptySummary(intoId),
    counts: {
      assertions: Number(count?.assertions ?? '0'),
      aliases: Number(count?.aliases ?? '0'),
      relationParticipants: Number(count?.participants ?? '0'),
      perspectives: Number(count?.perspectives ?? '0'),
    },
    warnings:
      conflicts.length > 0
        ? [
            'The two identities have conflicting values for single-valued properties. Merging keeps both claims as conflicts until resolved.',
          ]
        : [],
    conflicts,
  }
}
