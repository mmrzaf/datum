import type { ServiceContext } from '@datum/application'
import { runCommands } from '@datum/application'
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

interface RelationRow {
  relationId: string
  typeKey: string
  assertionId: string
  assertionRevision: number
  status: string
  basis: string
  validityKind: string
  validFrom: unknown
  validTo: unknown
  createdAt: Date
  roles: Array<{ role: string; objectId: string }>
  evidence: Array<{
    sourceRevisionId: string
    excerpt: string | null
    relation: string
    start: number | null
    end: number | null
  }>
  propertyClaims: number
}

function signature(relation: RelationRow): string {
  const pairs = relation.roles
    .map((role) => [role.role, role.objectId] as const)
    .sort((a, b) => a[0].localeCompare(b[0]))
  const normalized = SYMMETRIC.has(relation.typeKey)
    ? pairs.map(([, objectId]) => objectId).sort((a, b) => a.localeCompare(b))
    : pairs
  return JSON.stringify([
    relation.typeKey,
    normalized,
    relation.validityKind,
    relation.validFrom ?? null,
    relation.validTo ?? null,
  ])
}

function evidenceKey(item: RelationRow['evidence'][number]): string {
  return `${item.sourceRevisionId}|${item.excerpt ?? ''}|${item.relation}`
}

/**
 * Retract duplicate relation existence assertions while keeping one survivor per
 * type, participant set and validity. Evidence is merged into the survivor, and
 * no history is deleted. Relations with accepted property claims are left alone
 * because merging those properties needs an owner decision.
 */
export async function dedupeRelations(context: ServiceContext): Promise<RelationDedupeResult> {
  const rows = await sql<{
    relation_id: string
    type_key: string
    assertion_id: string
    assertion_revision: number
    status: string
    basis: string
    validity_kind: string
    valid_from: unknown
    valid_to: unknown
    created_at: Date
  }>`
    SELECT r.id AS relation_id, d.key AS type_key, a.id AS assertion_id,
           a.current_revision AS assertion_revision, ar.status, ar.basis,
           ar.validity_kind, ar.valid_from, ar.valid_to, r.created_at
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
     WHERE e.assertion_revision_id IN (
       SELECT ar.id
         FROM assertions a
         JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
         JOIN propositions p ON p.id = ar.proposition_id
         JOIN relation_revisions rr ON rr.id = p.relation_revision_id
        WHERE rr.relation_id IN (${sql.join(
          revisionIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
     )
  `.execute(context.db)
  const propertyCounts = await sql<{ subject_id: string; count: string }>`
    SELECT p.subject_id, count(*)::text AS count
      FROM propositions p
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
     WHERE p.kind = 'property'
       AND p.subject_id IN (${sql.join(
         revisionIds.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
       AND ar.status = 'accepted'
     GROUP BY p.subject_id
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
  const propertyByRelation = new Map(
    propertyCounts.rows.map((row) => [row.subject_id, Number(row.count)] as const),
  )

  const relations: RelationRow[] = rows.rows.map((row) => ({
    relationId: row.relation_id,
    typeKey: row.type_key,
    assertionId: row.assertion_id,
    assertionRevision: row.assertion_revision,
    status: row.status,
    basis: row.basis,
    validityKind: row.validity_kind,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    createdAt: row.created_at,
    roles: rolesByRelation.get(row.relation_id) ?? [],
    evidence: evidenceByAssertion.get(row.assertion_id) ?? [],
    propertyClaims: propertyByRelation.get(row.relation_id) ?? 0,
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
  let skippedGroups = 0
  const warnings: string[] = []
  for (const group of groups.values()) {
    if (group.length < 2) continue
    group.sort((a, b) => {
      if (a.status !== b.status) return a.status === 'accepted' ? -1 : 1
      const basis = (BASIS_RANK[b.basis] ?? 0) - (BASIS_RANK[a.basis] ?? 0)
      if (basis !== 0) return basis
      return a.createdAt.getTime() - b.createdAt.getTime()
    })
    const survivor = group[0]
    if (!survivor) continue
    const duplicates = group.slice(1)
    if (duplicates.some((relation) => relation.propertyClaims > 0)) {
      skippedGroups += 1
      warnings.push(
        `Left a duplicate ${survivor.typeKey} group alone because one copy has property claims that need an owner decision.`,
      )
      continue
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
    if (combined.length !== survivor.evidence.length) {
      commands.push({
        kind: 'reviseAssertion',
        assertionId: survivor.assertionId,
        expectedRevision: survivor.assertionRevision,
        evidence: combined.map((item) => ({
          sourceRevisionId: item.sourceRevisionId,
          ...(item.excerpt ? { excerpt: item.excerpt } : {}),
          ...(item.start !== null && item.end !== null ? { start: item.start, end: item.end } : {}),
          relation: item.relation as 'supports' | 'contradicts' | 'qualifies',
        })),
        note: 'Merged evidence from duplicate relations',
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
    groups: [...groups.values()].filter((group) => group.length > 1).length,
    mergedRelations,
    skippedGroups,
    warnings,
  }
}
