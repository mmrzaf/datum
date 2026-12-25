import type { ServiceContext } from '@datum/application'
import { runCommands } from '@datum/application'
import type { Validity } from '@datum/contracts'
import { nameCorrespondence, namesMentioned, wordsOf } from '@datum/kernel'
import { sql } from 'kysely'
import { type Span, spansTouch, validitySpan } from './relation-cleanup'
import { findPossibleDuplicates } from './resolve/duplicates'

/**
 * A read-only integrity audit of knowledge written by earlier versions, and a repair that applies
 * only the items the owner names. Every repair is an ordinary attributable changeset; nothing is
 * deleted except a wrongly attached name, whose label and reason stay in the changeset.
 *
 * - `stints:*` A duplicate cleanup that merged separate stints (a gap between the periods) into
 *   one widened relation. Repair restores each stint as its own relation.
 * - `alias:*` A name the model attached to an established identity during automatic
 *   integration, matching none of its earlier names. Repair removes the name.
 * - `link:*` An automatically linked identity whose names do not appear in the note or its
 *   thread. Reported for the owner to check; not repaired automatically.
 * - `merge:*` A merge made before merges kept history: earlier knowledge now reads as the
 *   surviving identity. Reported only.
 * - `names:*` Identities that could be one, as the Inbox offers them. Reported only.
 * - `attributed:*` An accepted claim someone else made. The default view shows what the owner
 *   holds, so it now reads as theirs until the owner agrees with it. Before 1.4 a later note of
 *   the owner's saying the same was folded into the other person's claim; such a claim is marked,
 *   because the owner said it too. Reported only.
 * - `joined:*` A promise, debt or payment that took in another one between the same people, because
 *   until 1.5 a repeated connection was recognised only by who takes part. Its action or amount
 *   was given more than once. Reported only.
 * - `voices:*` One person's claim that a duplicate cleanup retracted into the same connection
 *   held by someone else, so only the other's word remained. Reported only.
 */
export type IntegrityKind =
  | 'stints'
  | 'voices'
  | 'alias'
  | 'link'
  | 'merge'
  | 'names'
  | 'attributed'
  | 'joined'

export interface IntegrityItem {
  id: string
  kind: IntegrityKind
  repairable: boolean
  summary: string
  details: Record<string, unknown>
}

export interface IntegrityReport {
  items: IntegrityItem[]
  counts: Record<IntegrityKind, number>
}

export async function auditIntegrity(context: ServiceContext): Promise<IntegrityReport> {
  const items = [
    ...(await collapsedStints(context)).map((group) => group.item),
    ...(await foldedVoices(context)),
    ...(await suspectAliases(context)),
    ...(await ungroundedLinks(context)),
    ...(await historicMerges(context)),
    ...(await possibleDuplicates(context)),
    ...(await attributedClaims(context)),
    ...(await joinedOccurrences(context)),
  ]
  const counts: Record<IntegrityKind, number> = {
    stints: 0,
    voices: 0,
    alias: 0,
    link: 0,
    merge: 0,
    names: 0,
    attributed: 0,
    joined: 0,
  }
  for (const item of items) counts[item.kind] += 1
  return { items, counts }
}

export interface IntegrityRepairResult {
  applied: string[]
  skipped: Array<{ id: string; reason: string }>
  affectedObjectIds: string[]
}

export async function repairIntegrity(
  context: ServiceContext,
  ids: readonly string[],
): Promise<IntegrityRepairResult> {
  const result: IntegrityRepairResult = { applied: [], skipped: [], affectedObjectIds: [] }
  const groups = new Map((await collapsedStints(context)).map((group) => [group.item.id, group]))
  const aliases = new Map((await suspectAliases(context)).map((item) => [item.id, item]))
  for (const id of ids) {
    const group = groups.get(id)
    const alias = aliases.get(id)
    if (group) {
      if (group.conflict) {
        result.skipped.push({ id, reason: group.conflict })
        continue
      }
      const outcome = await runCommands(context, {
        idempotencyKey: `integrity-repair:${id}`,
        note: 'Restore stints that a duplicate cleanup merged into one relation',
        commands: group.commands,
      })
      result.applied.push(id)
      result.affectedObjectIds.push(...outcome.affectedObjects.map((object) => object.id))
    } else if (alias) {
      const outcome = await runCommands(context, {
        idempotencyKey: `integrity-repair:${id}`,
        note: 'Remove a name attached by an unconfirmed identity link',
        commands: [
          {
            kind: 'removeAlias',
            entityId: alias.details.entityId as string,
            label: alias.details.alias as string,
            reason: 'Attached automatically by a link whose names did not match',
          },
        ],
      })
      result.applied.push(id)
      result.affectedObjectIds.push(...outcome.affectedObjects.map((object) => object.id))
    } else {
      result.skipped.push({ id, reason: 'Not a repairable item in the current audit' })
    }
  }
  return result
}

interface RevisionState {
  assertionId: string
  revision: number
  status: string
  validityKind: string
  validFrom: unknown
  validTo: unknown
  evidence: EvidenceRow[]
}

interface EvidenceRow {
  sourceRevisionId: string
  start: number | null
  end: number | null
  excerpt: string | null
  relation: 'supports' | 'contradicts' | 'qualifies'
}

interface StintGroup {
  item: IntegrityItem
  conflict: string | null
  commands: Parameters<typeof runCommands>[1]['commands']
}

/** One duplicate cleanup changeset's merge into one survivor, reconstructed from its records. */
async function collapsedStints(context: ServiceContext): Promise<StintGroup[]> {
  const retractions = await sql<{
    changeset_id: string
    committed_seq: string
    assertion_id: string
    revision: number
    survivor_relation_id: string
    relation_id: string
    label: string | null
  }>`
    SELECT ci.changeset_id, c.committed_seq::text AS committed_seq, ci.object_id AS assertion_id,
           (ci.payload->>'revision')::int AS revision,
           substring(ci.payload->>'reason' from 'Duplicate of relation ([0-9a-f-]{36})')
             AS survivor_relation_id,
           rr.relation_id, vol.label
      FROM change_items ci
      JOIN changesets c ON c.id = ci.changeset_id
      JOIN assertion_revisions ar
        ON ar.assertion_id = ci.object_id AND ar.revision = (ci.payload->>'revision')::int
      JOIN propositions p ON p.id = ar.proposition_id AND p.kind = 'relation'
      JOIN relation_revisions rr ON rr.id = p.relation_revision_id
      LEFT JOIN v_object_label vol ON vol.id = rr.relation_id
     WHERE ci.kind = 'retract' AND ci.payload->>'reason' LIKE 'Duplicate of relation %'
     ORDER BY c.committed_seq, ci.ordinal
  `.execute(context.db)

  const byGroup = new Map<string, typeof retractions.rows>()
  for (const row of retractions.rows) {
    const key = `${row.survivor_relation_id}:${row.changeset_id}`
    byGroup.set(key, [...(byGroup.get(key) ?? []), row])
  }

  const groups: StintGroup[] = []
  for (const [key, rows] of byGroup) {
    const first = rows[0]
    if (!first) continue
    const survivor = await survivorBefore(context, first.survivor_relation_id, first.committed_seq)
    if (!survivor) continue
    const duplicates: Array<{ row: (typeof rows)[number]; before: RevisionState }> = []
    for (const row of rows) {
      // A duplicate that is no longer retracted has been restored since; it is not damage.
      const current = await revisionState(context, row.assertion_id)
      if (current?.status !== 'retracted') continue
      const before = await revisionState(context, row.assertion_id, row.revision - 1)
      if (before) duplicates.push({ row, before })
    }
    const survivorSpan = spanOfState(survivor.before)
    const inSurvivorStint: RevisionState[] = [survivor.before]
    const collapsed: typeof duplicates = []
    // Rebuild the survivor's own stint first, then everything that does not touch it was a
    // separate stint folded in by the cleanup.
    let stint: Span | null = survivorSpan
    for (const duplicate of [...duplicates].sort(
      (a, b) => (spanOfState(a.before)?.start ?? 0) - (spanOfState(b.before)?.start ?? 0),
    )) {
      const span = spanOfState(duplicate.before)
      if (!span || !stint || spansTouch(stint, span)) {
        inSurvivorStint.push(duplicate.before)
        if (span && stint) {
          stint = { start: Math.min(stint.start, span.start), end: Math.max(stint.end, span.end) }
        }
        continue
      }
      collapsed.push(duplicate)
    }
    if (!collapsed.length) continue

    const conflict = await stintConflict(context, survivor, collapsed)
    const commands: StintGroup['commands'] = []
    if (!conflict) {
      for (const { row, before } of collapsed) {
        commands.push({
          kind: 'reviseAssertion',
          assertionId: row.assertion_id,
          expectedRevision: row.revision,
          status: before.status as 'accepted' | 'unverified' | 'disputed',
          validity: validityOfState(before),
          evidence: before.evidence.map(evidenceInput),
          note: 'Restored: a separate stint, not a duplicate',
        })
        commands.push(...(await propertyRestores(context, first.changeset_id, row.relation_id)))
      }
      commands.push({
        kind: 'reviseAssertion',
        assertionId: survivor.current.assertionId,
        expectedRevision: survivor.current.revision,
        validity: unionValidity(inSurvivorStint),
        evidence: uniqueEvidence(inSurvivorStint.flatMap((state) => state.evidence)).map(
          evidenceInput,
        ),
        note: 'Restored the period and evidence of this stint only',
      })
    }
    groups.push({
      conflict,
      commands,
      item: {
        id: `stints:${key}`,
        kind: 'stints',
        repairable: conflict === null,
        summary: `${first.label ?? 'A connection'}: ${collapsed.length + 1} separate periods were merged into one`,
        details: {
          survivorRelationId: first.survivor_relation_id,
          periods: [survivor.before, ...collapsed.map((item) => item.before)].map(describePeriod),
          ...(conflict ? { conflict } : {}),
        },
      },
    })
  }
  return groups
}

async function survivorBefore(
  context: ServiceContext,
  relationId: string,
  cleanupSeq: string,
): Promise<{ before: RevisionState; current: RevisionState } | null> {
  const rows = await sql<{ assertion_id: string; revision: number }>`
    SELECT ar.assertion_id, max(ar.revision) AS revision
      FROM assertion_revisions ar
      JOIN changesets c ON c.id = ar.changeset_id
      JOIN propositions p ON p.id = ar.proposition_id AND p.kind = 'relation'
      JOIN relation_revisions rr ON rr.id = p.relation_revision_id
     WHERE rr.relation_id = ${relationId} AND c.committed_seq < ${cleanupSeq}::bigint
       AND ar.status <> 'retracted'
     GROUP BY ar.assertion_id
     ORDER BY max(c.committed_seq) DESC
     LIMIT 1
  `.execute(context.db)
  const row = rows.rows[0]
  if (!row) return null
  const before = await revisionState(context, row.assertion_id, row.revision)
  const current = await revisionState(context, row.assertion_id)
  return before && current ? { before, current } : null
}

async function revisionState(
  context: ServiceContext,
  assertionId: string,
  revision?: number,
): Promise<RevisionState | null> {
  const rows = await sql<{
    id: string
    revision: number
    status: string
    validity_kind: string
    valid_from: unknown
    valid_to: unknown
  }>`
    SELECT ar.id, ar.revision, ar.status, ar.validity_kind, ar.valid_from, ar.valid_to
      FROM assertion_revisions ar
     WHERE ar.assertion_id = ${assertionId}
       AND ar.revision = ${
         revision === undefined
           ? sql`(SELECT current_revision FROM assertions WHERE id = ${assertionId})`
           : sql`${revision}`
       }
  `.execute(context.db)
  const row = rows.rows[0]
  if (!row) return null
  const evidence = await sql<{
    source_revision_id: string
    start_offset: number | null
    end_offset: number | null
    excerpt: string | null
    relation: EvidenceRow['relation']
  }>`
    SELECT source_revision_id, start_offset, end_offset, excerpt, relation
      FROM evidence WHERE assertion_revision_id = ${row.id}
     ORDER BY id
  `.execute(context.db)
  return {
    assertionId,
    revision: row.revision,
    status: row.status,
    validityKind: row.validity_kind,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    evidence: evidence.rows.map((item) => ({
      sourceRevisionId: item.source_revision_id,
      start: item.start_offset,
      end: item.end_offset,
      excerpt: item.excerpt,
      relation: item.relation,
    })),
  }
}

/** A stint group can only be restored exactly while nobody has changed it since the cleanup. */
async function stintConflict(
  context: ServiceContext,
  survivor: { current: RevisionState },
  collapsed: Array<{ row: { assertion_id: string; revision: number; changeset_id: string } }>,
): Promise<string | null> {
  for (const { row } of collapsed) {
    const current = await revisionState(context, row.assertion_id)
    if (current?.revision !== row.revision) {
      return 'A merged period was changed after the cleanup; restore it by hand.'
    }
  }
  const latest = await sql<{ changeset_id: string }>`
    SELECT changeset_id FROM assertion_revisions
     WHERE assertion_id = ${survivor.current.assertionId} AND revision = ${survivor.current.revision}
  `.execute(context.db)
  const cleanup = collapsed[0]?.row.changeset_id
  const survivorChangeset = latest.rows[0]?.changeset_id
  const revisedLater = await sql<{ later: boolean }>`
    SELECT (SELECT committed_seq FROM changesets WHERE id = ${survivorChangeset ?? null}::uuid)
         > (SELECT committed_seq FROM changesets WHERE id = ${cleanup ?? null}::uuid) AS later
  `.execute(context.db)
  return revisedLater.rows[0]?.later
    ? 'The surviving connection was changed after the cleanup; restore it by hand.'
    : null
}

/** Revives the properties a cleanup moved off a duplicate and retracts the copies it made. */
async function propertyRestores(
  context: ServiceContext,
  changesetId: string,
  duplicateRelationId: string,
): Promise<StintGroup['commands']> {
  const moved = await sql<{
    assertion_id: string
    revision: number
    definition_id: string
    value_payload: unknown
    survivor_relation_id: string
  }>`
    SELECT ci.object_id AS assertion_id, (ci.payload->>'revision')::int AS revision,
           p.definition_id, v.payload AS value_payload,
           substring(ci.payload->>'reason' from 'copied to ([0-9a-f-]{36})') AS survivor_relation_id
      FROM change_items ci
      JOIN assertion_revisions ar
        ON ar.assertion_id = ci.object_id AND ar.revision = (ci.payload->>'revision')::int
      JOIN propositions p ON p.id = ar.proposition_id
      LEFT JOIN values v ON v.id = p.value_id
     WHERE ci.changeset_id = ${changesetId} AND ci.kind = 'retract'
       AND ci.payload->>'reason' LIKE ${`Duplicate property on relation ${duplicateRelationId};%`}
  `.execute(context.db)
  const commands: StintGroup['commands'] = []
  for (const property of moved.rows) {
    commands.push({
      kind: 'reviseAssertion',
      assertionId: property.assertion_id,
      expectedRevision: property.revision,
      status: 'accepted',
      note: 'Restored with its own stint',
    })
    const copies = await sql<{ assertion_id: string; revision: number }>`
      SELECT a.id AS assertion_id, a.current_revision AS revision
        FROM assertions a
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = 1
        JOIN propositions p ON p.id = ar.proposition_id
        LEFT JOIN values v ON v.id = p.value_id
       WHERE ar.changeset_id = ${changesetId}
         AND p.subject_id = ${property.survivor_relation_id}
         AND p.definition_id = ${property.definition_id}
         AND v.payload = ${JSON.stringify(property.value_payload)}::jsonb
    `.execute(context.db)
    for (const copy of copies.rows) {
      commands.push({
        kind: 'retractAssertion',
        assertionId: copy.assertion_id,
        expectedRevision: copy.revision,
        reason: 'Copied from a separate stint by a duplicate cleanup',
      })
    }
  }
  return commands
}

function spanOfState(state: RevisionState): Span | null {
  return validitySpan({ kind: state.validityKind, from: state.validFrom, to: state.validTo })
}

function validityOfState(state: RevisionState): Validity {
  if (state.validityKind !== 'interval') return { kind: state.validityKind } as Validity
  return {
    kind: 'interval',
    ...(state.validFrom ? { from: state.validFrom } : {}),
    ...(state.validTo ? { to: state.validTo } : {}),
  } as Validity
}

function unionValidity(states: RevisionState[]): Validity {
  const dated = states.filter((state) => spanOfState(state) !== null)
  const first = dated[0]
  if (!first) return validityOfState(states[0] as RevisionState)
  const from = dated
    .filter((state) => state.validFrom)
    .sort((a, b) => (spanOfState(a)?.start ?? 0) - (spanOfState(b)?.start ?? 0))[0]?.validFrom
  const open = dated.some((state) => !state.validTo)
  const to = open
    ? undefined
    : dated.sort((a, b) => (spanOfState(a)?.end ?? 0) - (spanOfState(b)?.end ?? 0)).at(-1)?.validTo
  return {
    kind: 'interval',
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  } as Validity
}

function uniqueEvidence(items: EvidenceRow[]): EvidenceRow[] {
  const seen = new Set<string>()
  return items.filter((item) => {
    const key = `${item.sourceRevisionId}|${item.start}|${item.end}|${item.excerpt}|${item.relation}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function evidenceInput(item: EvidenceRow) {
  return {
    sourceRevisionId: item.sourceRevisionId,
    ...(item.start !== null && item.end !== null ? { start: item.start, end: item.end } : {}),
    ...(item.excerpt ? { excerpt: item.excerpt } : {}),
    relation: item.relation,
  }
}

function describePeriod(state: RevisionState): string {
  const date = (value: unknown) =>
    value && typeof value === 'object' && 'value' in value
      ? String((value as { value: unknown }).value)
      : null
  if (state.validityKind !== 'interval') return 'no dates'
  return `${date(state.validFrom) ?? '?'} – ${date(state.validTo) ?? 'open'}`
}

/** Names attached during automatic integration that match none of the identity's earlier names. */
async function suspectAliases(context: ServiceContext): Promise<IntegrityItem[]> {
  const rows = await sql<{
    alias_id: string
    entity_id: string
    alias: string
    committed_seq: string
    earlier: string[] | null
    entity_label: string | null
    excerpt: string | null
  }>`
    SELECT a.id AS alias_id, a.entity_id, a.label AS alias, c.committed_seq::text AS committed_seq,
           ARRAY(
             SELECT e.label FROM identity_aliases e
               LEFT JOIN changesets ec ON ec.id = e.created_changeset_id
              WHERE e.entity_id = a.entity_id AND e.id <> a.id
                AND (ec.committed_seq IS NULL OR ec.committed_seq < c.committed_seq)
           ) AS earlier,
           vol.label AS entity_label,
           left(sr.content_text, 200) AS excerpt
      FROM identity_aliases a
      JOIN changesets c ON c.id = a.created_changeset_id AND c.kind = 'interpretation_auto'
      LEFT JOIN v_object_label vol ON vol.id = a.entity_id
      LEFT JOIN source_revisions sr ON sr.id = (c.metadata->>'sourceRevisionId')::uuid
     ORDER BY c.committed_seq
  `.execute(context.db)
  return rows.rows
    .filter((row) => {
      const earlier = row.earlier ?? []
      if (!earlier.length) return false
      return !earlier.some(
        (name) =>
          nameCorrespondence(row.alias, name) !== null ||
          nameCorrespondence(name, row.alias) !== null,
      )
    })
    .map((row) => ({
      id: `alias:${row.alias_id}`,
      kind: 'alias' as const,
      repairable: true,
      summary: `"${row.alias}" was attached to ${row.entity_label ?? 'an identity'} automatically`,
      details: {
        entityId: row.entity_id,
        alias: row.alias,
        earlierNames: row.earlier ?? [],
        note: row.excerpt,
      },
    }))
}

/** Established identities linked automatically from notes that never name them. */
async function ungroundedLinks(context: ServiceContext): Promise<IntegrityItem[]> {
  const rows = await sql<{
    changeset_id: string
    relation_id: string
    entity_id: string
    entity_label: string | null
    names: string[] | null
    source_text: string | null
    thread_text: string | null
    context_ids: string[] | null
  }>`
    SELECT DISTINCT c.id AS changeset_id, rr.relation_id, rp.object_id AS entity_id,
           vol.label AS entity_label,
           ARRAY(SELECT label FROM identity_aliases WHERE entity_id = rp.object_id) AS names,
           sr.content_text AS source_text,
           (SELECT string_agg(osr.content_text, E'\\n')
              FROM sources os
              JOIN source_revisions osr ON osr.source_id = os.id AND osr.revision = os.current_revision
             WHERE os.thread_id = s.thread_id AND os.id <> s.id
               AND os.created_at <= s.created_at) AS thread_text,
           s.context_object_ids AS context_ids
      FROM changesets c
      JOIN relation_revisions rr ON rr.changeset_id = c.id
      JOIN relation_participants rp ON rp.relation_revision_id = rr.id
      JOIN entities e ON e.id = rp.object_id
      JOIN source_revisions sr ON sr.id = (c.metadata->>'sourceRevisionId')::uuid
      JOIN sources s ON s.id = sr.source_id
      LEFT JOIN v_object_label vol ON vol.id = rp.object_id
     WHERE c.kind IN ('interpretation', 'interpretation_auto')
       AND rp.object_id <> ${context.ownerEntityId}
       AND EXISTS (
         SELECT 1 FROM identity_aliases ea
           JOIN changesets ecs ON ecs.id = ea.created_changeset_id
          WHERE ea.entity_id = rp.object_id AND ecs.committed_seq < c.committed_seq
       )
  `.execute(context.db)
  const items: IntegrityItem[] = []
  for (const row of rows.rows) {
    if ((row.context_ids ?? []).includes(row.entity_id)) continue
    const words = wordsOf(`${row.source_text ?? ''}\n${row.thread_text ?? ''}`)
    if (namesMentioned(words, row.names ?? [])) continue
    items.push({
      id: `link:${row.changeset_id}:${row.relation_id}:${row.entity_id}`,
      kind: 'link',
      repairable: false,
      summary: `${row.entity_label ?? 'An identity'} was linked from a note that never names it`,
      details: {
        relationId: row.relation_id,
        entityId: row.entity_id,
        note: (row.source_text ?? '').slice(0, 200),
      },
    })
  }
  return items
}

async function historicMerges(context: ServiceContext): Promise<IntegrityItem[]> {
  const rows = await sql<{
    id: string
    from_label: string | null
    to_label: string | null
    created_at: Date
  }>`
    SELECT m.id, fa.label AS from_label, vol.label AS to_label, m.created_at
      FROM identity_mappings m
      LEFT JOIN LATERAL (
        SELECT ia.label
          FROM change_items ci
          JOIN identity_aliases ia
            ON ia.id::text IN (SELECT jsonb_array_elements_text(ci.payload->'aliasIds'))
         WHERE ci.changeset_id = m.changeset_id AND ci.kind = 'merge'
         LIMIT 1
      ) fa ON true
      LEFT JOIN v_object_label vol ON vol.id = m.to_entity_id
     WHERE m.reverted_at IS NULL AND m.payload ? 'propositionIds'
     ORDER BY m.created_at
  `.execute(context.db)
  return rows.rows.map((row) => ({
    id: `merge:${row.id}`,
    kind: 'merge' as const,
    repairable: false,
    summary: `${row.from_label ?? 'An identity'} was merged into ${row.to_label ?? 'another'} on ${row.created_at.toISOString().slice(0, 10)}; knowledge from before reads as the merged identity`,
    details: { mappingId: row.id },
  }))
}

/** Identities that could be one, found the way the Inbox finds them. */
async function possibleDuplicates(context: ServiceContext): Promise<IntegrityItem[]> {
  const found = await findPossibleDuplicates(context.db, context.ownerEntityId)
  return found.map((duplicate) => ({
    id: `names:${[duplicate.keep.id, duplicate.merge.id].sort().join(',')}`,
    kind: 'names' as const,
    repairable: false,
    summary: `Possibly the same: ${duplicate.keep.label} and ${duplicate.merge.label} (${duplicate.reasons.join('; ')})`,
    details: { entityIds: [duplicate.keep.id, duplicate.merge.id] },
  }))
}

/** Accepted claims someone other than the owner made, which the default view no longer shows. */
async function foldedVoices(context: ServiceContext): Promise<IntegrityItem[]> {
  const rows = await sql<{
    assertion_id: string
    relation: string | null
    retracted: string | null
    kept: string | null
    excerpt: string | null
  }>`
    WITH folded AS (
      SELECT ci.object_id AS assertion_id, (ci.payload->>'revision')::int AS revision,
             substring(ci.payload->>'reason' from 'Duplicate of relation ([0-9a-f-]{36})')::uuid
               AS survivor_id
        FROM change_items ci
       WHERE ci.kind = 'retract' AND ci.payload->>'reason' LIKE 'Duplicate of relation %'
    )
    SELECT f.assertion_id, label.label AS relation,
           COALESCE(gone_by.label, 'You') AS retracted, COALESCE(kept_by.label, 'You') AS kept,
           ev.excerpt
      FROM folded f
      JOIN assertions a ON a.id = f.assertion_id
      JOIN assertion_revisions now ON now.assertion_id = a.id AND now.revision = a.current_revision
      JOIN assertion_revisions before
        ON before.assertion_id = a.id AND before.revision = f.revision - 1
      JOIN relations sr ON sr.id = f.survivor_id
      JOIN relation_revisions srr ON srr.relation_id = sr.id AND srr.revision = sr.current_revision
      JOIN propositions sp ON sp.relation_revision_id = srr.id AND sp.kind = 'relation'
      JOIN assertions sa ON sa.current_proposition_id = sp.id
      JOIN assertion_revisions sar ON sar.assertion_id = sa.id AND sar.revision = sa.current_revision
      LEFT JOIN v_object_label label ON label.id = sr.id
      LEFT JOIN v_object_label gone_by
        ON gone_by.id = before.asserted_by_id AND before.asserted_by_id <> ${context.ownerEntityId}
      LEFT JOIN v_object_label kept_by
        ON kept_by.id = sar.asserted_by_id AND sar.asserted_by_id <> ${context.ownerEntityId}
      LEFT JOIN LATERAL (
        SELECT e.excerpt FROM evidence e
         WHERE e.assertion_revision_id = before.id
         ORDER BY e.created_at LIMIT 1
      ) ev ON true
     WHERE now.status = 'retracted'
       AND COALESCE(before.asserted_by_id, ${context.ownerEntityId})
           <> COALESCE(sar.asserted_by_id, ${context.ownerEntityId})
     ORDER BY a.created_at
  `.execute(context.db)
  return rows.rows.map((row) => ({
    id: `voices:${row.assertion_id}`,
    kind: 'voices' as const,
    repairable: false,
    summary: `${row.retracted}'s word on ${row.relation ?? 'a connection'} was folded into ${row.kept}'s: ${
      row.excerpt ? `“${row.excerpt.slice(0, 160)}”` : 'no quote'
    }`,
    details: { assertionId: row.assertion_id },
  }))
}

async function attributedClaims(context: ServiceContext): Promise<IntegrityItem[]> {
  const rows = await sql<{
    assertion_id: string
    asserter: string | null
    claim: string | null
    excerpt: string | null
    owner_too: boolean
  }>`
    SELECT a.id AS assertion_id, who.label AS asserter, what.label AS claim, ev.excerpt,
           -- Only the owner's own statement could make a merged claim stated and accepted.
           (ar.basis IN ('stated', 'observed') AND EXISTS (
             SELECT 1 FROM change_items ci
              WHERE ci.object_id = a.id AND ci.kind = 'assertion-revision'
                AND ci.payload->>'note' = 'Merged a stronger statement into the existing relation'
           )) AS owner_too
      FROM assertions a
      JOIN assertion_revisions ar
        ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN propositions p ON p.id = ar.proposition_id
      LEFT JOIN v_object_label who ON who.id = ar.asserted_by_id
      LEFT JOIN v_object_label what ON what.id = p.definition_id
      LEFT JOIN LATERAL (
        SELECT e.excerpt FROM evidence e
         WHERE e.assertion_revision_id = ar.id
         ORDER BY e.created_at LIMIT 1
      ) ev ON true
     WHERE ar.status = 'accepted'
       AND ar.asserted_by_id IS NOT NULL AND ar.asserted_by_id <> ${context.ownerEntityId}
     ORDER BY a.created_at
  `.execute(context.db)
  return rows.rows.map((row) => ({
    id: `attributed:${row.assertion_id}`,
    kind: 'attributed' as const,
    repairable: false,
    summary: `${row.asserter ?? 'Someone'} says (${row.claim ?? 'a claim'}): ${
      row.excerpt ? `“${row.excerpt.slice(0, 160)}”` : 'no quote'
    }${row.owner_too ? '; a later note of yours says it too, so agree with it to keep it in your view' : ''}`,
    details: { assertionId: row.assertion_id, ...(row.owner_too ? { ownerToo: true } : {}) },
  }))
}

/** Promises, debts and payments that carry two different actions or amounts from different notes. */
async function joinedOccurrences(context: ServiceContext): Promise<IntegrityItem[]> {
  const rows = await sql<{
    relation_id: string
    type: string
    label: string | null
    quotes: string[]
  }>`
    SELECT r.id AS relation_id, d.key AS type, vol.label,
           array_agg(DISTINCT ev.excerpt) FILTER (WHERE ev.excerpt IS NOT NULL) AS quotes
      FROM relations r
      JOIN definitions d ON d.id = r.definition_id
      JOIN propositions p ON p.subject_id = r.id AND p.kind = 'property'
      JOIN definitions pd ON pd.id = p.definition_id
      JOIN assertion_revisions ar ON ar.proposition_id = p.id
      JOIN assertions a ON a.id = ar.assertion_id AND a.current_revision = ar.revision
      JOIN evidence ev ON ev.assertion_revision_id = ar.id
      LEFT JOIN v_object_label vol ON vol.id = r.id
     WHERE ar.status <> 'retracted'
       AND (d.key, pd.key) IN (
         ('core.commitment', 'core.action'),
         ('core.obligation', 'core.amount'),
         ('core.payment', 'core.amount')
       )
     GROUP BY r.id, d.key, vol.label
    HAVING count(DISTINCT p.value_id) > 1 AND count(DISTINCT ev.source_revision_id) > 1
     ORDER BY min(ar.created_at)
  `.execute(context.db)
  const what: Record<string, string> = {
    'core.commitment': 'promises',
    'core.obligation': 'debts',
    'core.payment': 'payments',
  }
  return rows.rows.map((row) => ({
    id: `joined:${row.relation_id}`,
    kind: 'joined' as const,
    repairable: false,
    summary: `${row.label ?? 'A connection'} may hold several ${what[row.type] ?? 'things'} as one: ${(
      row.quotes ?? []
    )
      .map((quote) => `“${quote.slice(0, 120)}”`)
      .join(', ')}`,
    details: { relationId: row.relation_id },
  }))
}
