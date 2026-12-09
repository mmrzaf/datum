import type { Modality } from '@datum/contracts'
import type { RawBuilder } from 'kysely'
import { sql } from 'kysely'
import type { ResolvedScope } from './scope'

type Fragment = RawBuilder<unknown>

/**
 * One definition of assertion visibility for every query surface: structured
 * queries, graph traversal, timelines, evidence and Ask. A revision is visible
 * when it is the latest revision committed at or before the knowledge cutoff and
 * it satisfies the requested status, modality, polarity, perspective and validity scope.
 */
export function visibleAssertionsCte(scope: ResolvedScope): Fragment {
  const statuses =
    scope.assertions === 'accepted'
      ? ['accepted']
      : scope.assertions === 'unverified'
        ? ['accepted', 'unverified', 'disputed']
        : ['accepted', 'unverified', 'disputed', 'retracted']
  const visibleStatuses = scope.includeRetracted
    ? [...new Set([...statuses, 'retracted'])]
    : statuses.filter((status) => status !== 'retracted')
  const statusCondition = sql`ar.status IN (${sql.join(
    visibleStatuses.map((value) => sql`${value}`),
    sql`, `,
  )})`
  const modalityCondition =
    scope.modalities === 'any'
      ? sql`TRUE`
      : sql`ar.modality IN (${sql.join(
          (scope.modalities as Modality[]).map((value) => sql`${value}`),
          sql`, `,
        )})`
  const polarityCondition = scope.includeNegative ? sql`TRUE` : sql`ar.polarity = 'positive'`
  // Someone else's claim is theirs; the owner holds it only by adopting it as their own claim.
  const perspectiveCondition =
    scope.perspective === 'everyone'
      ? sql`TRUE`
      : sql`(ar.asserted_by_id IS NULL OR ar.asserted_by_id = ${scope.ownerEntityId}::uuid)`
  const validityCondition = sql`(
    ar.validity_kind = 'atemporal'
    OR (ar.validity_kind = 'unknown' AND ${scope.includeUnknownValidity}::boolean)
    OR (
      ar.validity_kind = 'interval'
      AND COALESCE(ar.valid_from_date, DATE '-infinity') <= ${scope.validTo}::date
      AND COALESCE(ar.valid_to_date, DATE 'infinity') >= ${scope.validFrom}::date
    )
  )`
  const currentJoin = scope.current
    ? sql`JOIN assertions a ON a.id = ar.assertion_id AND a.current_revision = ar.revision`
    : sql``
  const revisionCondition = scope.current
    ? sql``
    : sql`AND ar.revision = (
        SELECT max(ar2.revision)
          FROM assertion_revisions ar2
          JOIN changesets cs2 ON cs2.id = ar2.changeset_id
         WHERE ar2.assertion_id = ar.assertion_id
           AND cs2.committed_seq <= ${scope.knownAtSeq}
      )`
  return sql`visible_assertions AS MATERIALIZED (
    SELECT ar.id AS revision_id, ar.assertion_id, ar.proposition_id, ar.status,
           ar.modality, ar.polarity, ar.basis, ar.validity_kind, ar.valid_from_date,
           ar.valid_to_date, ar.asserted_by_id, ar.revision, ar.created_at
      FROM assertion_revisions ar
      ${currentJoin}
     WHERE ${statusCondition} AND ${modalityCondition} AND ${polarityCondition}
       AND ${perspectiveCondition} AND ${validityCondition}
       ${revisionCondition}
  )`
}

/**
 * The latest relation revision supported by a visible assertion for each
 * relation. This is the binding used by relation patterns and role
 * projections, so historical queries never read present-day participants.
 */
export function visibleRelationRevisionsCte(): Fragment {
  return sql`visible_relation_revisions AS MATERIALIZED (
    SELECT DISTINCT ON (p.relation_id)
           p.relation_id, p.relation_revision_id
      FROM visible_assertions va
      JOIN propositions p ON p.id = va.proposition_id
      JOIN relation_revisions rr ON rr.id = p.relation_revision_id
     WHERE p.kind = 'relation' AND p.relation_id IS NOT NULL
       AND va.polarity = 'positive'
     ORDER BY p.relation_id, rr.revision DESC
  )`
}

export function queryScopeCtes(scope: ResolvedScope): Fragment {
  return sql`WITH ${visibleAssertionsCte(scope)}, ${visibleRelationRevisionsCte()}`
}
