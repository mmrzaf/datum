import type {
  EntityDetailView,
  ObjectDetail,
  ObjectSummary,
  RelationDetailView,
} from '@datum/contracts'
import { loadCatalog } from '@datum/database'
import { sql } from 'kysely'
import type { ServiceContext } from './context'
import { objectLabels } from './labels'
import {
  assertionDetail,
  countDefinitionUsage,
  definitionDetail,
  sourceDetail,
} from './object-detail-kinds'
import {
  appearancesOf,
  assertionSummaries,
  currentAssertionRows,
  evidenceViews,
  historyViews,
  iso,
  parseValue,
  propertyClaimViews,
  relationAppearances,
} from './object-detail-parts'
import { loadObjectSummaries } from './objects'

export async function getObjectDetail(
  context: ServiceContext,
  objectId: string,
): Promise<ObjectDetail | null> {
  const object = await context.db
    .selectFrom('objects')
    .select(['id', 'kind', 'created_at'])
    .where('id', '=', objectId)
    .executeTakeFirst()
  if (!object) return null
  const catalog = await loadCatalog(context.db)
  const summaries = await loadObjectSummaries(context.db, [objectId])
  const summary: ObjectSummary = summaries.get(objectId) ?? {
    id: objectId,
    kind: object.kind,
    label: 'Object',
    typeKeys: [],
    typeLabels: [],
    createdAt: iso(object.created_at),
  }
  const propertyClaims = await propertyClaimViews(
    context,
    catalog,
    objectId,
    await objectLabels(context.db, [objectId]),
  )
  const assertionRows = await currentAssertionRows(context.db, objectId)
  const referenced = new Set<string>()
  for (const claim of propertyClaims) {
    if (claim.value.kind === 'reference') referenced.add(claim.value.id)
    if (claim.assertedBy) referenced.add(claim.assertedBy.id)
  }
  for (const row of assertionRows) {
    if (row.subjectId) referenced.add(row.subjectId)
    if (row.assertedById) referenced.add(row.assertedById)
    if (row.valuePayload) {
      const value = parseValue(row.valuePayload)
      if (value.kind === 'reference') referenced.add(value.id)
    }
  }
  referenced.add(context.ownerEntityId)
  referenced.delete(objectId)
  const labels = await objectLabels(context.db, [...referenced])
  labels.set(objectId, summary.label)
  const assertions = await assertionSummaries(
    context.db,
    objectId,
    context.locale,
    labels,
    context.ownerEntityId,
  )
  const relations = await relationAppearances(context, catalog, objectId, labels)
  const evidence = await evidenceViews(
    context.db,
    assertionRows.map((row) => row.assertionId),
  )
  const history = await historyViews(context.db, objectId)

  let entity: EntityDetailView | undefined
  if (object.kind === 'entity') {
    const aliases = await context.db
      .selectFrom('identity_aliases')
      .select(['label', 'kind', 'is_preferred'])
      .where('entity_id', '=', objectId)
      .orderBy('is_preferred', 'desc')
      .orderBy('created_at', 'asc')
      .execute()
    const merge = await sql<{ to_id: string; label: string }>`
      SELECT m.to_entity_id AS to_id, vol.label
        FROM identity_mappings m
        JOIN v_object_label vol ON vol.id = m.to_entity_id
       WHERE m.from_entity_id = ${objectId} AND m.reverted_at IS NULL
       LIMIT 1
    `.execute(context.db)
    const merged = merge.rows[0]
    // A note imported or captured late keeps the time it was written, so that is what dates it.
    const noted = await sql<{ notes: number; first_at: Date | null; last_at: Date | null }>`
      WITH touched AS (
        SELECT ar.id FROM assertion_revisions ar
          JOIN propositions p ON p.id = ar.proposition_id
         WHERE p.subject_id = ${objectId}
        UNION
        SELECT ar.id FROM assertion_revisions ar
          JOIN propositions p ON p.id = ar.proposition_id
          JOIN relation_participants rp ON rp.relation_revision_id = p.relation_revision_id
         WHERE p.kind = 'relation' AND rp.object_id = ${objectId}
      )
      SELECT count(DISTINCT sr.source_id)::int AS notes,
             min(COALESCE((sr.metadata->>'recordedAt')::timestamptz, sr.created_at)) AS first_at,
             max(COALESCE((sr.metadata->>'recordedAt')::timestamptz, sr.created_at)) AS last_at
        FROM touched t
        JOIN evidence e ON e.assertion_revision_id = t.id
        JOIN source_revisions sr ON sr.id = e.source_revision_id
    `.execute(context.db)
    const seen = noted.rows[0]
    entity = {
      typeKeys: summary.typeKeys,
      typeLabels: summary.typeLabels,
      aliases: aliases.map((alias) => ({
        label: alias.label,
        kind: alias.kind,
        isPreferred: alias.is_preferred,
      })),
      names: aliases.map((alias) => alias.label),
      ...(merged ? { mergedInto: { id: merged.to_id, label: merged.label } } : {}),
      ...(propertyClaims.find((claim) => claim.propertyKey === 'core.description')
        ? {
            description: propertyClaims
              .filter(
                (claim) => claim.propertyKey === 'core.description' && claim.value.kind === 'text',
              )
              .map((claim) => (claim.value.kind === 'text' ? claim.value.value : ''))
              .join('\n\n'),
          }
        : {}),
      counts: {
        assertions: assertions.length,
        relations: relations.length,
        sources: new Set(evidence.map((item) => item.sourceId)).size,
      },
      ...(seen?.notes && seen.first_at && seen.last_at
        ? {
            noted: {
              notes: Number(seen.notes),
              first: iso(seen.first_at),
              last: iso(seen.last_at),
            },
          }
        : {}),
    }
  }

  let relation: RelationDetailView | undefined
  if (object.kind === 'relation') {
    const relationRow = await sql<{
      key: string
      label: string
      revision: number
      relation_revision: number
    }>`
      SELECT d.key, dr.label, dr.revision, r.current_revision AS relation_revision
        FROM relations r
        JOIN definitions d ON d.id = r.definition_id
        JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
        JOIN definition_revisions dr ON dr.id = rr.definition_revision_id
       WHERE r.id = ${objectId}
    `.execute(context.db)
    const info = relationRow.rows[0]
    if (info) {
      const [existence] = await appearancesOf(context, catalog, [objectId], objectId, labels)
      const existenceAssertion = assertions.find(
        (assertion) => assertion.propositionKind === 'relation',
      )
      relation = {
        typeKey: info.key,
        typeLabel: info.label,
        definitionRevision: info.revision,
        relationRevision: info.relation_revision,
        roles: existence?.roles ?? [],
        properties: propertyClaims,
        ...(existenceAssertion ? { existence: existenceAssertion } : {}),
      }
    }
  }

  const definition = await definitionDetail(
    context.db,
    catalog,
    objectId,
    catalog.byId.has(objectId) ? await countDefinitionUsage(context, objectId) : 0,
  )
  const source = object.kind === 'source' ? await sourceDetail(context.db, objectId) : undefined
  const assertion =
    object.kind === 'assertion' ? await assertionDetail(context, objectId, labels) : undefined

  return {
    object: summary,
    ...(entity ? { entity } : {}),
    ...(relation ? { relation } : {}),
    ...(definition ? { definition } : {}),
    ...(source ? { source } : {}),
    ...(assertion ? { assertion } : {}),
    properties: propertyClaims,
    relations,
    assertions,
    evidence,
    history,
    graphStats: {
      nodes: new Set(relations.map((relation) => relation.relationId)).size + 1,
      edges: relations.length,
    },
  }
}
