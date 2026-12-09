import type {
  ConnectionHolding,
  EntityNature,
  GraphEdge,
  GraphNode,
  GraphRequest,
  GraphResponse,
} from '@datum/contracts'
import { type RelationTypeBody, relationTypeBodySchema } from '@datum/contracts'
import { type CatalogSnapshot, type Database, loadCatalog } from '@datum/database'
import type { Kysely } from 'kysely'
import { sql } from 'kysely'
import { type ResolvedScope, resolveScope } from './scope'
import { withReadSnapshot } from './snapshot'
import { idList } from './sql-fragments'
import { queryScopeCtes } from './visibility'

/** Firmest first; the graph query numbers them from 1 in this order. */
const HOLDINGS: readonly ConnectionHolding[] = ['own', 'told', 'inferred', 'theirs']

/** The core type each nature descends from, most telling first: a person who is also a project is a person. */
const NATURE_ROOTS: ReadonlyArray<[EntityNature, readonly string[]]> = [
  ['person', ['core.person']],
  ['organization', ['core.organization', 'core.group']],
  ['event', ['core.event']],
  ['project', ['core.project']],
  ['place', ['core.place']],
  ['idea', ['core.concept', 'core.idea']],
  ['task', ['core.task', 'core.goal']],
]

/**
 * A relation between people as people (family, a manager, someone known): at least two of its
 * roles accept nothing but people. A payment or a membership, whose roles accept any agent, is not.
 */
function interpersonal(roles: RelationTypeBody['roles'], catalog: CatalogSnapshot): boolean {
  const personal = Object.values(roles).filter(
    (role) =>
      !!role.accepts?.length &&
      role.accepts.every(
        (key) => catalog.byKey.has(key) && catalog.typeKeysIncluding(key).includes('core.person'),
      ),
  )
  return personal.length >= 2
}

/** What an item is at root, through the type hierarchy, so a custom subtype of person is a person. */
export function natureOf(typeKeys: readonly string[], catalog: CatalogSnapshot): EntityNature {
  const ancestry = new Set(
    typeKeys.flatMap((key) => (catalog.byKey.has(key) ? catalog.typeKeysIncluding(key) : [key])),
  )
  for (const [nature, roots] of NATURE_ROOTS) {
    if (roots.some((root) => ancestry.has(root))) return nature
  }
  return 'thing'
}

export interface GraphContext {
  db: Kysely<Database>
  ownerEntityId: string
  timezone: string
  locale: string
  baseCurrency: string
}

interface RelationInfo {
  relationId: string
  revisionId: string
  typeKey: string
  typeLabel: string
  requiredRoles: string[]
}

interface ParticipantRow {
  relation_revision_id: string
  relation_id: string
  object_id: string | null
  role_key: string
  ordinal: number
}

export async function traverseGraph(
  context: GraphContext,
  request: GraphRequest,
): Promise<GraphResponse> {
  return withReadSnapshot(context.db, { statementTimeoutMs: 15_000 }, async (tx) => {
    const scope = await resolveScope(tx, request.scope, context)
    return traverseGraphInSnapshot(tx, request, scope)
  })
}

async function traverseGraphInSnapshot(
  db: Kysely<Database>,
  request: GraphRequest,
  scope: ResolvedScope,
): Promise<GraphResponse> {
  const nodeLimit = Math.min(request.limits?.nodes ?? 120, 300)
  const relationLimit = Math.min(request.limits?.relations ?? 240, 500)
  const depth = request.depth ?? 1
  const edgeLimit = Math.max(relationLimit * 8, 1_000)
  const focus = [...new Set(request.from)]
  const nodes = new Map<string, GraphNode>()
  const edges = new Map<string, GraphEdge>()
  const relations = new Map<string, RelationInfo>()
  const missingRoles = new Map<string, Set<string>>()
  const warnings: GraphResponse['warnings'] = []
  if (scope.includeNegative) {
    warnings.push({
      code: 'GRAPH_POSITIVE_ONLY',
      message:
        'Graph traversal follows positive relation existence only. Negative assertions remain visible in object claims and query evidence, but are not turned into graph facts.',
    })
  }
  let truncated = false
  let truncationReason: string | undefined
  const catalog = await loadCatalog(db, scope.current ? {} : { knownAtSeq: scope.knownAtSeq })

  const markTruncated = (reason: string) => {
    truncated = true
    truncationReason ??= reason
  }

  const focusRows = await sql<{ id: string; kind: GraphNode['kind'] }>`
    SELECT id, kind FROM objects WHERE id IN (${idList(focus)})
  `.execute(db)
  const existingFocus = focusRows.rows.map((row) => row.id)
  for (const id of focus) {
    if (!existingFocus.includes(id)) {
      warnings.push({
        code: 'FOCUS_NOT_FOUND',
        message: `Focus object ${id} does not exist; it was omitted from the graph.`,
      })
    }
  }
  const admittedFocus = existingFocus.slice(0, nodeLimit)
  if (admittedFocus.length < existingFocus.length) {
    markTruncated('The node limit is smaller than the set of focus objects')
  }
  for (const id of admittedFocus) {
    nodes.set(id, {
      id,
      kind: focusRows.rows.find((row) => row.id === id)?.kind ?? 'entity',
      label: 'Object',
      typeKeys: [],
      typeLabels: [],
      isFocus: true,
      degree: 0,
    })
  }

  const relationFilter = request.relationTypes?.length
    ? sql`AND d.key IN (${sql.join(
        request.relationTypes.map((key) => sql`${key}`),
        sql`, `,
      )})`
    : sql``

  const loadFrontier = async (frontier: string[]): Promise<string[]> => {
    if (frontier.length === 0 || nodes.size >= nodeLimit) return []
    const remainingRelations = relationLimit - relations.size
    if (remainingRelations <= 0) {
      markTruncated('Relation limit reached')
      return []
    }
    const excluded = relations.size
      ? sql`AND r.id NOT IN (${idList([...relations.keys()])})`
      : sql``
    const rows = await sql<{
      relation_id: string
      revision_id: string
      type_key: string
      type_label: string
      body: unknown
      holding: number
    }>`
      ${queryScopeCtes(scope)}
      SELECT r.id AS relation_id, rr.id AS revision_id, d.key AS type_key,
             dr.label AS type_label, dr.body,
             -- The firmest way the owner holds it, numbered as in HOLDINGS.
             (SELECT min(CASE
                       WHEN va.asserted_by_id IS NOT NULL
                        AND va.asserted_by_id <> ${scope.ownerEntityId}::uuid THEN 4
                       WHEN va.basis = 'reported' THEN 2
                       WHEN va.basis = 'inferred' THEN 3
                       ELSE 1 END)
                FROM visible_assertions va
                JOIN propositions hp ON hp.id = va.proposition_id
               WHERE hp.relation_id = r.id AND va.polarity = 'positive') AS holding,
             -- How well connected the people and things involved are, so that when the
             -- limits cut a graph short it keeps its hubs instead of whatever came first.
             (SELECT COALESCE(SUM(links.n), 0)
                FROM relation_participants own
                CROSS JOIN LATERAL (
                  SELECT count(*) AS n FROM relation_participants other
                    JOIN visible_relation_revisions seen
                      ON seen.relation_revision_id = other.relation_revision_id
                   WHERE other.object_id = own.object_id
                ) links
               WHERE own.relation_revision_id = rr.id) AS weight
        FROM relations r
        JOIN visible_relation_revisions vrr ON vrr.relation_id = r.id
        JOIN relation_revisions rr ON rr.id = vrr.relation_revision_id
        JOIN definitions d ON d.id = rr.definition_id
        JOIN definition_revisions dr ON dr.id = rr.definition_revision_id
        JOIN relation_participants rp ON rp.relation_revision_id = rr.id
       WHERE rp.object_id IN (${idList(frontier)})
         ${relationFilter}
         ${excluded}
       GROUP BY r.id, rr.id, d.key, dr.label, dr.body
       ORDER BY weight DESC, d.key ASC, r.id ASC
       LIMIT ${remainingRelations + 1}
    `.execute(db)

    const selected: Array<{
      relationId: string
      revisionId: string
      typeKey: string
      typeLabel: string
      body: unknown
      held: ConnectionHolding
    }> = []
    for (const row of rows.rows) {
      if (selected.some((item) => item.relationId === row.relation_id)) continue
      if (selected.length >= remainingRelations) {
        markTruncated('Relation limit reached')
        break
      }
      if (nodes.size >= nodeLimit) {
        markTruncated('Node limit reached before all relations could be shown')
        break
      }
      selected.push({
        relationId: row.relation_id,
        revisionId: row.revision_id,
        typeKey: row.type_key,
        typeLabel: row.type_label,
        body: typeof row.body === 'string' ? JSON.parse(row.body) : row.body,
        held: HOLDINGS[Number(row.holding) - 1] ?? 'own',
      })
    }
    if (!selected.length) return []

    const participants = await sql<ParticipantRow & { role_label: string | null }>`
      SELECT rp.relation_revision_id, rp.object_id, rp.role_key, rp.ordinal,
             NULL::text AS role_label
        FROM relation_participants rp
       WHERE rp.relation_revision_id IN (${idList(selected.map((item) => item.revisionId))})
       ORDER BY rp.role_key ASC, rp.ordinal ASC
    `.execute(db)

    const next: string[] = []
    for (const item of selected) {
      if (nodes.size >= nodeLimit) {
        markTruncated('Node limit reached before all relation hubs could be shown')
        break
      }
      const body = relationTypeBodySchema.safeParse(item.body)
      const roles = body.success ? body.data.roles : {}
      const required = Object.entries(roles)
        .filter(([, role]) => role.cardinality === 'one' || role.cardinality === 'many')
        .map(([key]) => key)
      relations.set(item.relationId, {
        relationId: item.relationId,
        revisionId: item.revisionId,
        typeKey: item.typeKey,
        typeLabel: item.typeLabel,
        requiredRoles: required,
      })
      nodes.set(item.relationId, {
        id: item.relationId,
        kind: 'relation',
        label: item.typeLabel,
        typeKeys: [item.typeKey],
        typeLabels: [item.typeLabel],
        relationTypeKey: item.typeKey,
        held: item.held,
        ...(body.success && body.data.symmetric ? { symmetric: true } : {}),
        ...(body.success && interpersonal(body.data.roles, catalog) ? { interpersonal: true } : {}),
        isFocus: false,
        degree: 0,
      })
      const roleLabels = new Map(
        Object.entries(roles).map(([key, role]) => [key, role.label ?? key]),
      )
      const seenRoles = new Set<string>()
      for (const participant of participants.rows) {
        if (participant.relation_revision_id !== item.revisionId) continue
        if (!participant.object_id) continue
        seenRoles.add(participant.role_key)
        const target = participant.object_id
        if (!nodes.has(target)) {
          if (nodes.size >= nodeLimit) {
            markTruncated('Node limit reached while adding relation participants')
            continue
          }
          nodes.set(target, {
            id: target,
            kind: 'entity',
            label: 'Object',
            typeKeys: [],
            typeLabels: [],
            isFocus: false,
            degree: 0,
          })
          next.push(target)
        }
        const roleLabel = roleLabels.get(participant.role_key) ?? participant.role_key
        const edgeKey = `${item.relationId}:${participant.role_key}:${target}`
        if (!edges.has(edgeKey)) {
          if (edges.size >= edgeLimit) {
            markTruncated('Edge limit reached; some role bindings are not shown')
            continue
          }
          edges.set(edgeKey, {
            id: edgeKey,
            from: item.relationId,
            to: target,
            relationId: item.relationId,
            roleKey: participant.role_key,
            roleLabel,
          })
        }
      }
      const missing = required.filter((role) => !seenRoles.has(role))
      if (missing.length) missingRoles.set(item.relationId, new Set(missing))
    }
    return next
  }

  let frontier = admittedFocus
  for (let level = 0; level < depth; level += 1) {
    if (truncated || frontier.length === 0) break
    frontier = await loadFrontier(frontier)
  }

  const objectIds = [...nodes.keys()]
  if (objectIds.length) {
    const labels = await sql<{ id: string; label: string; kind: GraphNode['kind'] }>`
      SELECT id, label, kind FROM v_object_label WHERE id IN (${idList(objectIds)})
    `.execute(db)
    for (const row of labels.rows) {
      const node = nodes.get(row.id)
      if (node) {
        node.label = row.label
        node.kind = row.kind
      }
    }
    const entityIds = [...nodes.values()]
      .filter((node) => node.kind === 'entity')
      .map((node) => node.id)
    if (entityIds.length) {
      const classifications = await sql<{
        subject_id: string
        key: string
        label: string
      }>`
        ${queryScopeCtes(scope)}
        SELECT DISTINCT p.subject_id, d.key, dr.label
          FROM propositions p
          JOIN visible_assertions va ON va.proposition_id = p.id
          JOIN definitions d ON d.id = p.definition_id
          JOIN definition_revisions dr ON dr.id = p.definition_revision_id
         WHERE p.kind = 'classification'
           AND p.subject_id IN (${idList(entityIds)})
           AND va.polarity = 'positive'
         ORDER BY dr.label ASC
      `.execute(db)
      for (const row of classifications.rows) {
        const node = nodes.get(row.subject_id)
        if (!node) continue
        if (!node.typeKeys.includes(row.key)) {
          node.typeKeys.push(row.key)
          node.typeLabels.push(row.label)
        }
      }
      for (const id of entityIds) {
        const node = nodes.get(id)
        if (node) node.nature = natureOf(node.typeKeys, catalog)
      }
      // How often the owner's notes speak of each item: the sources behind the visible
      // assertions about it, or about a relation it takes part in.
      const mentions = await sql<{ object_id: string; mentions: number; last_at: Date | null }>`
        ${queryScopeCtes(scope)},
        touched AS (
          SELECT p.subject_id AS object_id, va.revision_id
            FROM visible_assertions va
            JOIN propositions p ON p.id = va.proposition_id
           WHERE p.subject_id IN (${idList(entityIds)})
          UNION ALL
          SELECT rp.object_id, va.revision_id
            FROM visible_assertions va
            JOIN propositions p ON p.id = va.proposition_id
            JOIN relation_participants rp ON rp.relation_revision_id = p.relation_revision_id
           WHERE p.kind = 'relation' AND rp.object_id IN (${idList(entityIds)})
        )
        SELECT t.object_id, count(DISTINCT sr.source_id)::int AS mentions,
               max(COALESCE((sr.metadata->>'recordedAt')::timestamptz, sr.created_at)) AS last_at
          FROM touched t
          JOIN evidence e ON e.assertion_revision_id = t.revision_id
          JOIN source_revisions sr ON sr.id = e.source_revision_id
         GROUP BY t.object_id
      `.execute(db)
      for (const row of mentions.rows) {
        const node = nodes.get(row.object_id)
        if (!node) continue
        node.mentions = Number(row.mentions)
        if (row.last_at) node.lastMentioned = new Date(row.last_at).toISOString()
      }
    }
  }

  for (const edge of edges.values()) {
    const from = nodes.get(edge.from)
    const to = nodes.get(edge.to)
    if (from) from.degree += 1
    if (to) to.degree += 1
  }

  if (!scope.current) {
    warnings.push({
      code: 'CURRENT_LABELS',
      message:
        'Node labels are current names. Assertion visibility, relation revisions, types and role bindings honour the knowledge cutoff.',
    })
  }
  if (truncated) {
    warnings.push({
      code: 'GRAPH_TRUNCATED',
      message: truncationReason ?? 'The graph was truncated',
    })
  }
  return {
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    focus: admittedFocus,
    truncated,
    ...(truncationReason ? { truncationReason } : {}),
    limits: { nodes: nodeLimit, relations: relationLimit },
    depth,
    scope: {
      validFrom: scope.validFrom,
      validTo: scope.validTo,
      knownAtSeq: scope.knownAtSeq,
      knownAt: scope.knownAt,
      current: scope.current,
      assertions: scope.assertions,
      includeRetracted: scope.includeRetracted,
      modality: scope.modalities,
      includeUnknownValidity: scope.includeUnknownValidity,
      includeNegative: scope.includeNegative,
      perspective: scope.perspective,
    },
    incompleteRelations: [...missingRoles.entries()].map(([relationId, roles]) => ({
      relationId,
      missingRoles: [...roles].sort(),
    })),
    warnings,
  }
}
