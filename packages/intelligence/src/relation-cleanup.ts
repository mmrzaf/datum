import type { ServiceContext } from '@datum/application'
import { runCommands } from '@datum/application'
import { valueSchema } from '@datum/contracts'
import { sql } from 'kysely'

export interface RelationDedupeResult {
  groups: number
  mergedRelations: number
  skippedGroups: number
  warnings: string[]
}

const SYMMETRIC = new Set([
  'core.friendship',
  'core.classmate',
  'core.colleague',
  'core.partnership',
  'core.related_to',
])

const BASIS_RANK: Record<string, number> = {
  observed: 6,
  stated: 5,
  imported: 4,
  reported: 3,
  inferred: 2,
  assumed: 1,
}

interface RelationProperty {
  assertionId: string
  assertionRevision: number
  propertyKey: string
  payload: unknown
  status: string
  basis: string
  modality: string
  polarity: string
  validityKind: string
  validFrom: unknown
  validTo: unknown
  assertedById: string | null
  evidence: Array<{
    sourceRevisionId: string
    excerpt: string | null
    relation: string
    start: number | null
    end: number | null
  }>
}

interface RelationRow {
  relationId: string
  typeKey: string
  assertionId: string
  assertionRevision: number
  assertionRevisionId: string
  status: string
  basis: string
  validityKind: string
  validFrom: unknown
  validTo: unknown
  /** Whose word it is; the owner's when no one else is named. */
  assertedBy: string
  createdAt: Date
  roles: Array<{ role: string; objectId: string }>
  evidence: Array<{
    sourceRevisionId: string
    excerpt: string | null
    relation: string
    start: number | null
    end: number | null
  }>
  properties: RelationProperty[]
}

function signature(relation: RelationRow): string {
  const pairs = relation.roles
    .map((role) => [role.role, role.objectId] as const)
    .sort((a, b) => a[0].localeCompare(b[0]))
  const normalized = SYMMETRIC.has(relation.typeKey)
    ? pairs.map(([, objectId]) => objectId).sort((a, b) => a.localeCompare(b))
    : pairs
  // One person's claim and another's on the same connection stay apart: each is that person's word.
  return JSON.stringify([relation.typeKey, normalized, relation.assertedBy])
}

const GENERIC_PROGRAMME_QUALIFIERS = new Set([
  'student',
  'studies',
  'study',
  'program',
  'programme',
  'degree',
])

/**
 * Properties that identify a distinct role or programme; descriptions are
 * mergeable. Education programme titles ignore generic qualifiers such as
 * "student", so "Industrial Engineering" and "Industrial Engineering student"
 * describe the same programme. Employment titles are never normalized because
 * "Engineer" and "Senior Engineer" are different roles.
 */
function identityValue(typeKey: string, propertyKey: string, payload: unknown): string {
  if (typeKey !== 'core.education' || propertyKey !== 'core.role_title') {
    return JSON.stringify(payload)
  }
  const parsed = valueSchema.safeParse(payload)
  if (!parsed.success || parsed.data.kind !== 'text') return JSON.stringify(payload)
  const normalized = parsed.data.value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter((word) => word && !GENERIC_PROGRAMME_QUALIFIERS.has(word))
    .join(' ')
  return normalized || JSON.stringify(payload)
}

function identityProperties(relation: RelationRow): Map<string, string> {
  const map = new Map<string, string>()
  for (const property of relation.properties) {
    if (property.propertyKey === 'core.description' || property.propertyKey === 'core.note') {
      continue
    }
    map.set(
      property.propertyKey,
      identityValue(relation.typeKey, property.propertyKey, property.payload),
    )
  }
  return map
}

function compatibleProperties(left: RelationRow, right: RelationRow): boolean {
  const a = identityProperties(left)
  const b = identityProperties(right)
  // Paying twenty euros twice is two payments; only the same day makes it the same one.
  if (left.typeKey === 'core.payment') {
    const day = a.get('core.occurred_at')
    if (!day || day !== b.get('core.occurred_at')) return false
  }
  for (const [key, value] of a) {
    if (b.has(key) && b.get(key) !== value) return false
  }
  return true
}

function evidenceKey(item: RelationRow['evidence'][number]): string {
  return `${item.sourceRevisionId}|${item.excerpt ?? ''}|${item.relation}`
}

function parseJsonish(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value) as unknown
  } catch {
    return value
  }
}

function mergedValidity(relations: RelationRow[]): import('@datum/contracts').Validity | undefined {
  const intervals = relations.filter((relation) => relation.validityKind === 'interval')
  if (!intervals.length) return undefined
  const from = intervals
    .map((relation) => parseJsonish(relation.validFrom))
    .filter(
      (value): value is { value: string } =>
        !!value && typeof value === 'object' && 'value' in value,
    )
    .sort((a, b) => a.value.localeCompare(b.value))[0]
  const openTo = intervals.some((relation) => !relation.validTo)
  const to = openTo
    ? undefined
    : intervals
        .map((relation) => parseJsonish(relation.validTo))
        .filter(
          (value): value is { value: string } =>
            !!value && typeof value === 'object' && 'value' in value,
        )
        .sort((a, b) => a.value.localeCompare(b.value))
        .at(-1)
  return {
    kind: 'interval',
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  } as import('@datum/contracts').Validity
}

/** The widest period, in UTC milliseconds, that a validity can cover. */
export interface Span {
  start: number
  end: number
}

const DAY = 86_400_000

/** The earliest day a partial date can mean: "2019" starts on 1 January 2019. */
function earliestDay(value: unknown): number | null {
  const date = dateValue(value)
  if (!date) return null
  const [year, month = '01', day = '01'] = date.split('-')
  return Date.UTC(Number(year), Number(month) - 1, Number(day))
}

/** The latest day a partial date can mean: "2019-02" ends on 28 February 2019. */
function latestDay(value: unknown): number | null {
  const date = dateValue(value)
  if (!date) return null
  const [year, month, day] = date.split('-')
  if (day) return Date.UTC(Number(year), Number(month) - 1, Number(day))
  if (month) return Date.UTC(Number(year), Number(month), 1) - DAY
  return Date.UTC(Number(year) + 1, 0, 1) - DAY
}

function dateValue(value: unknown): string | null {
  const parsed = parseJsonish(value)
  if (!parsed || typeof parsed !== 'object' || !('value' in parsed)) return null
  const date = (parsed as { value: unknown }).value
  return typeof date === 'string' && /^\d{4}(-\d{2}){0,2}/.test(date) ? date.slice(0, 10) : null
}

/** The widest period a validity can cover, or null when it states no dates at all. */
export function validitySpan(validity: { kind: string; from: unknown; to: unknown }): Span | null {
  if (validity.kind !== 'interval') return null
  const start = earliestDay(validity.from)
  const end = latestDay(validity.to)
  if (start === null && end === null) return null
  return { start: start ?? -Infinity, end: end ?? Infinity }
}

function spanOf(relation: RelationRow): Span | null {
  return validitySpan({
    kind: relation.validityKind,
    from: relation.validFrom,
    to: relation.validTo,
  })
}

/** Overlapping or back-to-back periods can be one stint; a gap between them means two. */
export function spansTouch(a: Span, b: Span): boolean {
  return a.start <= b.end + DAY && b.start <= a.end + DAY
}

/**
 * Splits relations with the same type and participants into stints. Dated relations join a stint
 * when their periods overlap or touch and their identifying properties agree; a gap means a
 * separate stint (Martin left Siemens and returned five years later). An undated copy can only be
 * attributed when exactly one dated stint could be meant; otherwise it is left alone and the group
 * is reported as ambiguous.
 */
function partitionStints(group: RelationRow[]): {
  partitions: RelationRow[][]
  ambiguous: boolean
} {
  const dated = group
    .map((relation) => ({ relation, span: spanOf(relation) }))
    .filter((item): item is { relation: RelationRow; span: Span } => item.span !== null)
    .sort((a, b) => a.span.start - b.span.start)
  const undated = group.filter((relation) => spanOf(relation) === null)
  const stints: Array<{ members: RelationRow[]; span: Span }> = []
  for (const item of dated) {
    const stint = stints.find(
      (candidate) =>
        spansTouch(candidate.span, item.span) &&
        candidate.members.every((member) => compatibleProperties(member, item.relation)),
    )
    if (stint) {
      stint.members.push(item.relation)
      stint.span = {
        start: Math.min(stint.span.start, item.span.start),
        end: Math.max(stint.span.end, item.span.end),
      }
    } else {
      stints.push({ members: [item.relation], span: item.span })
    }
  }
  const partitions = stints.map((stint) => stint.members)
  let ambiguous = false
  const loose: RelationRow[][] = []
  for (const relation of undated) {
    const fits = partitions.filter((partition) =>
      partition.every((member) => compatibleProperties(member, relation)),
    )
    if (fits.length === 1 && fits[0]) {
      fits[0].push(relation)
      continue
    }
    if (fits.length > 1) {
      ambiguous = true
      continue
    }
    const target = loose.find((partition) =>
      partition.every((member) => compatibleProperties(member, relation)),
    )
    if (target) target.push(relation)
    else loose.push([relation])
  }
  return { partitions: [...partitions, ...loose], ambiguous }
}

/**
 * Retract duplicate relation existence assertions while keeping one survivor per type,
 * participants and stint. Evidence and identifying properties are merged into the survivor, the
 * survivor's validity widens to the stint it represents, and no history is deleted. Separate
 * stints with the same participants stay separate relations.
 */
export async function dedupeRelations(context: ServiceContext): Promise<RelationDedupeResult> {
  const rows = await sql<{
    relation_id: string
    type_key: string
    assertion_id: string
    assertion_revision: number
    assertion_revision_id: string
    status: string
    basis: string
    validity_kind: string
    valid_from: unknown
    valid_to: unknown
    asserted_by: string
    created_at: Date
  }>`
    SELECT r.id AS relation_id, d.key AS type_key, a.id AS assertion_id,
           a.current_revision AS assertion_revision, ar.id AS assertion_revision_id,
           ar.status, ar.basis, ar.validity_kind, ar.valid_from, ar.valid_to,
           COALESCE(ar.asserted_by_id, ${context.ownerEntityId}) AS asserted_by, r.created_at
      FROM relations r
      JOIN definitions d ON d.id = r.definition_id
      JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
      JOIN propositions p ON p.relation_revision_id = rr.id AND p.kind = 'relation'
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
     WHERE ar.status <> 'retracted' AND ar.polarity = 'positive'
     ORDER BY r.created_at
  `.execute(context.db)
  if (!rows.rows.length) {
    return { groups: 0, mergedRelations: 0, skippedGroups: 0, warnings: [] }
  }
  const revisionIds = rows.rows.map((row) => row.relation_id)
  const participants = await sql<{
    relation_id: string
    role_key: string
    object_id: string
  }>`
    SELECT rr.relation_id, rp.role_key, rp.object_id
      FROM relation_revisions rr
      JOIN relation_participants rp ON rp.relation_revision_id = rr.id
     WHERE rr.relation_id IN (${sql.join(
       revisionIds.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
       AND rr.revision = (SELECT current_revision FROM relations WHERE id = rr.relation_id)
  `.execute(context.db)
  const propertyRows = await sql<{
    subject_id: string
    assertion_id: string
    assertion_revision: number
    assertion_revision_id: string
    property_key: string
    payload: unknown
    status: string
    basis: string
    modality: string
    polarity: string
    validity_kind: string
    valid_from: unknown
    valid_to: unknown
    asserted_by_id: string | null
  }>`
    SELECT p.subject_id, a.id AS assertion_id, a.current_revision AS assertion_revision,
           ar.id AS assertion_revision_id, d.key AS property_key, v.payload,
           ar.status, ar.basis, ar.modality, ar.polarity,
           ar.validity_kind, ar.valid_from, ar.valid_to, ar.asserted_by_id
      FROM propositions p
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN definitions d ON d.id = p.definition_id
      JOIN values v ON v.id = p.value_id
     WHERE p.kind = 'property'
       AND p.subject_id IN (${sql.join(
         revisionIds.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
       AND ar.status <> 'retracted' AND ar.polarity = 'positive'
  `.execute(context.db)
  const assertionRevisionIds = [
    ...rows.rows.map((row) => row.assertion_revision_id),
    ...propertyRows.rows.map((row) => row.assertion_revision_id),
  ]
  const evidence = await sql<{
    assertion_revision_id: string
    source_revision_id: string
    excerpt: string | null
    relation: string
    start_offset: number | null
    end_offset: number | null
  }>`
    SELECT e.assertion_revision_id, e.source_revision_id, e.excerpt, e.relation,
           e.start_offset, e.end_offset
      FROM evidence e
     WHERE e.assertion_revision_id IN (${sql.join(
       assertionRevisionIds.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
  `.execute(context.db)

  const rolesByRelation = new Map<string, Array<{ role: string; objectId: string }>>()
  for (const row of participants.rows) {
    const list = rolesByRelation.get(row.relation_id) ?? []
    list.push({ role: row.role_key, objectId: row.object_id })
    rolesByRelation.set(row.relation_id, list)
  }
  const evidenceByAssertion = new Map<
    string,
    Array<{
      sourceRevisionId: string
      excerpt: string | null
      relation: string
      start: number | null
      end: number | null
    }>
  >()
  for (const row of evidence.rows) {
    const list = evidenceByAssertion.get(row.assertion_revision_id) ?? []
    list.push({
      sourceRevisionId: row.source_revision_id,
      excerpt: row.excerpt,
      relation: row.relation,
      start: row.start_offset,
      end: row.end_offset,
    })
    evidenceByAssertion.set(row.assertion_revision_id, list)
  }
  const propertiesByRelation = new Map<string, RelationProperty[]>()
  for (const row of propertyRows.rows) {
    const list = propertiesByRelation.get(row.subject_id) ?? []
    list.push({
      assertionId: row.assertion_id,
      assertionRevision: row.assertion_revision,
      propertyKey: row.property_key,
      payload: row.payload,
      status: row.status,
      basis: row.basis,
      modality: row.modality,
      polarity: row.polarity,
      validityKind: row.validity_kind,
      validFrom: row.valid_from,
      validTo: row.valid_to,
      assertedById: row.asserted_by_id,
      evidence: evidenceByAssertion.get(row.assertion_revision_id) ?? [],
    })
    propertiesByRelation.set(row.subject_id, list)
  }

  const relations: RelationRow[] = rows.rows.map((row) => ({
    relationId: row.relation_id,
    typeKey: row.type_key,
    assertionId: row.assertion_id,
    assertionRevision: row.assertion_revision,
    assertionRevisionId: row.assertion_revision_id,
    status: row.status,
    basis: row.basis,
    validityKind: row.validity_kind,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    assertedBy: row.asserted_by,
    createdAt: row.created_at,
    roles: rolesByRelation.get(row.relation_id) ?? [],
    evidence: evidenceByAssertion.get(row.assertion_revision_id) ?? [],
    properties: propertiesByRelation.get(row.relation_id) ?? [],
  }))

  const groups = new Map<string, RelationRow[]>()
  for (const relation of relations) {
    const key = signature(relation)
    const list = groups.get(key) ?? []
    list.push(relation)
    groups.set(key, list)
  }

  const commands: Parameters<typeof runCommands>[1]['commands'] = []
  let mergedRelations = 0
  let mergedGroups = 0
  let skippedGroups = 0
  const warnings: string[] = []
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const { partitions, ambiguous } = partitionStints(group)
    if (ambiguous) skippedGroups += 1
    for (const partition of partitions) {
      if (partition.length < 2) continue
      mergedGroups += 1
      partition.sort((a, b) => {
        if (a.status !== b.status) return a.status === 'accepted' ? -1 : 1
        const basis = (BASIS_RANK[b.basis] ?? 0) - (BASIS_RANK[a.basis] ?? 0)
        if (basis !== 0) return basis
        if (a.properties.length !== b.properties.length) {
          return b.properties.length - a.properties.length
        }
        return a.createdAt.getTime() - b.createdAt.getTime()
      })
      const survivor = partition[0]
      if (!survivor) continue
      const duplicates = partition.slice(1)
      const survivorPropertyKeys = new Set(
        survivor.properties.map(
          (property) =>
            `${property.propertyKey}|${identityValue(
              survivor.typeKey,
              property.propertyKey,
              property.payload,
            )}`,
        ),
      )
      for (const duplicate of duplicates) {
        for (const property of duplicate.properties) {
          const parsed = valueSchema.safeParse(property.payload)
          if (!parsed.success) {
            warnings.push(
              `Could not copy a ${property.propertyKey} claim from a duplicate ${survivor.typeKey}; its value was invalid.`,
            )
            continue
          }
          const key = `${property.propertyKey}|${identityValue(
            survivor.typeKey,
            property.propertyKey,
            parsed.data,
          )}`
          if (!survivorPropertyKeys.has(key)) {
            survivorPropertyKeys.add(key)
            commands.push({
              kind: 'recordProperty',
              subjectId: survivor.relationId,
              propertyKey: property.propertyKey,
              value: parsed.data,
              basis: property.basis as
                | 'observed'
                | 'stated'
                | 'reported'
                | 'inferred'
                | 'assumed'
                | 'imported',
              status: property.status as 'accepted' | 'unverified' | 'retracted',
              modality: property.modality as
                | 'actual'
                | 'possible'
                | 'intended'
                | 'desired'
                | 'hypothetical'
                | 'normative'
                | 'counterfactual',
              polarity: property.polarity as 'positive' | 'negative',
              ...(property.assertedById ? { assertedById: property.assertedById } : {}),
              ...(property.validityKind === 'interval'
                ? {
                    validity: {
                      kind: 'interval' as const,
                      ...(property.validFrom
                        ? { from: parseJsonish(property.validFrom) as never }
                        : {}),
                      ...(property.validTo ? { to: parseJsonish(property.validTo) as never } : {}),
                    },
                  }
                : {}),
              evidence: property.evidence.map((item) => ({
                sourceRevisionId: item.sourceRevisionId,
                ...(item.excerpt ? { excerpt: item.excerpt } : {}),
                ...(item.start !== null && item.end !== null
                  ? { start: item.start, end: item.end }
                  : {}),
                relation: item.relation as 'supports' | 'contradicts' | 'qualifies',
              })),
            })
          }
          commands.push({
            kind: 'retractAssertion',
            assertionId: property.assertionId,
            expectedRevision: property.assertionRevision,
            reason: `Duplicate property on relation ${duplicate.relationId}; copied to ${survivor.relationId}`,
          })
        }
      }
      const seen = new Set(survivor.evidence.map(evidenceKey))
      const combined = [...survivor.evidence]
      for (const duplicate of duplicates) {
        for (const item of duplicate.evidence) {
          const key = evidenceKey(item)
          if (seen.has(key)) continue
          seen.add(key)
          combined.push(item)
        }
      }
      const validity = mergedValidity(partition)
      if (combined.length !== survivor.evidence.length || validity) {
        commands.push({
          kind: 'reviseAssertion',
          assertionId: survivor.assertionId,
          expectedRevision: survivor.assertionRevision,
          ...(validity ? { validity } : {}),
          evidence: combined.map((item) => ({
            sourceRevisionId: item.sourceRevisionId,
            ...(item.excerpt ? { excerpt: item.excerpt } : {}),
            ...(item.start !== null && item.end !== null
              ? { start: item.start, end: item.end }
              : {}),
            relation: item.relation as 'supports' | 'contradicts' | 'qualifies',
          })),
          note: 'Merged evidence and validity from duplicate relations',
        })
      }
      for (const duplicate of duplicates) {
        commands.push({
          kind: 'retractAssertion',
          assertionId: duplicate.assertionId,
          expectedRevision: duplicate.assertionRevision,
          reason: `Duplicate of relation ${survivor.relationId}`,
        })
        mergedRelations += 1
      }
    }
  }

  if (commands.length) {
    // runCommands accepts at most 100 commands; the graph is small enough for one pass today.
    for (let index = 0; index < commands.length; index += 100) {
      await runCommands(context, {
        commands: commands.slice(index, index + 100),
        idempotencyKey: `relations-dedupe:${Date.now()}:${index}`,
        note: 'Retract duplicate relation assertions and merge their evidence',
      })
    }
  }
  return {
    groups: mergedGroups,
    mergedRelations,
    skippedGroups,
    warnings,
  }
}
