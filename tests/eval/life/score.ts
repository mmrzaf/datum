import type { Database } from '@datum/database'
import { nameCorrespondence, sameNormalizedLabel } from '@datum/kernel'
import type { Kysely } from 'kysely'
import { sql } from 'kysely'
import {
  type Capture,
  captures,
  entities,
  forbidden,
  type GoldEntity,
  type GoldRelation,
  type HiddenConnection,
  hidden,
  type Key,
  relations,
} from './corpus'

interface SystemEntity {
  id: string
  names: string[]
  types: string[]
  captures: Set<string>
}

interface SystemRelation {
  relationId: string
  type: string
  participants: string[]
  status: string
  modality: string
  polarity: string
  basis: string
  assertedById: string | null
  from: string | null
  to: string | null
  /** How it entered: interpretation_auto (applied without review), interpretation (approved). */
  origin: string
}

export interface IdentityScore {
  precision: number
  recall: number
  f1: number
  /** Gold entities represented by more than one system identity. */
  duplicates: Array<{ gold: Key; systemNames: string[][] }>
  /** System identities that absorbed mentions of more than one gold entity. */
  conflations: Array<{ systemNames: string[]; gold: Key[] }>
  /** Gold mentions with no system identity in that note. */
  missed: Array<{ capture: string; gold: Key }>
  /** System identities that correspond to no gold entity (often fine: places, concepts). */
  unaligned: string[]
  /** Notes that leave a reference open that Datum resolved to one candidate anyway. */
  ambiguousGuessed: Array<{ capture: string; chose: Key }>
}

export interface RelationScore {
  gold: number
  matched: number
  recall: number
  byStanding: Record<string, { gold: number; matched: number }>
  /** Matched relations whose epistemic standing is right (fact in the default view, etc.). */
  standingCorrect: number
  standingErrors: string[]
  /** Matched relations with dates in gold whose dates agree at gold precision. */
  temporal: { checked: number; correct: number; errors: string[] }
  forbiddenHits: Array<{ id: string; relation: string; why: string }>
  misses: string[]
  /** Relations that neither match gold nor are forbidden; read them to judge precision. */
  unjudged: string[]
}

export interface HiddenScore {
  gold: number
  found: number
  /** Everything offered to the owner, found or not. */
  surfaced: number
  details: Array<{ id: string; found: boolean; as: string | null }>
  /** Offered but not in the gold standard: read them, the gold cannot list every true inference. */
  unmatched: string[]
}

export interface LifeScore {
  entities: number
  relations: number
  pendingProposals: number
  identity: IdentityScore
  relationQuality: RelationScore
  hiddenConnections: HiddenScore
}

export async function scoreLife(
  db: Kysely<Database>,
  options: { ownerId: string; sourceRevisionByCapture: Map<string, string> },
): Promise<LifeScore> {
  const captureBySourceRevision = new Map(
    [...options.sourceRevisionByCapture].map(([capture, revision]) => [revision, capture]),
  )
  const replayed = new Set(options.sourceRevisionByCapture.keys())
  const scope: Scope = {
    captures: captures.filter((capture) => replayed.has(capture.id)),
    relations: relations.filter((relation) => replayed.has(relation.knownFrom)),
    hidden: hidden.filter((item) => item.revealedBy.every((id) => replayed.has(id))),
  }
  const systemEntities = await loadEntities(db, captureBySourceRevision, options.ownerId)
  const alignment = align(systemEntities)
  alignment.set(options.ownerId, 'owner')
  const systemRelations = await loadRelations(db)
  const pending = await sql<{ count: string }>`
    SELECT count(*)::text AS count FROM proposals WHERE status = 'pending'
  `.execute(db)
  return {
    entities: systemEntities.length,
    relations: systemRelations.length,
    pendingProposals: Number(pending.rows[0]?.count ?? 0),
    identity: scoreIdentity(systemEntities, alignment, scope),
    relationQuality: scoreRelations(systemRelations, alignment, systemEntities, scope),
    hiddenConnections: await scoreHidden(db, alignment, scope),
  }
}

/** The part of the gold standard the replayed notes could reveal. */
interface Scope {
  captures: Capture[]
  relations: GoldRelation[]
  hidden: HiddenConnection[]
}

const KIND_TYPES: Record<GoldEntity['kind'], string[]> = {
  person: ['core.person'],
  // A venue such as a climbing gym is fairly typed as either.
  organization: ['core.organization', 'core.group', 'core.place'],
  place: ['core.place'],
  event: ['core.event', 'core.meeting', 'core.conversation'],
  project: ['core.project', 'core.idea', 'core.work'],
  concept: ['core.concept', 'core.skill'],
  regulation: ['core.regulation', 'core.concept', 'core.work'],
}

async function loadEntities(
  db: Kysely<Database>,
  captureBySourceRevision: Map<string, string>,
  ownerId: string,
): Promise<SystemEntity[]> {
  const rows = await sql<{ id: string; names: string[]; types: string[] | null }>`
    SELECT e.id,
           ARRAY(SELECT label FROM identity_aliases WHERE entity_id = e.id ORDER BY created_at)
             AS names,
           ARRAY(
             SELECT d.key FROM propositions p
               JOIN assertions a ON a.current_proposition_id = p.id
               JOIN assertion_revisions ar
                 ON ar.assertion_id = a.id AND ar.revision = a.current_revision
               JOIN definitions d ON d.id = p.definition_id
              WHERE p.kind = 'classification' AND p.subject_id = e.id
                AND ar.status <> 'retracted'
           ) AS types
      FROM entities e
     WHERE e.id <> ${ownerId}
       AND NOT EXISTS (
         SELECT 1 FROM identity_mappings m
          WHERE m.from_entity_id = e.id AND m.reverted_at IS NULL
       )
  `.execute(db)
  const uses = await sql<{ entity_id: string; source_revision_id: string }>`
    WITH current AS (
      SELECT ar.id AS revision_id, ar.proposition_id, ar.asserted_by_id, ar.reported_by_id
        FROM assertions a
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
       WHERE ar.status <> 'retracted'
    ), touches AS (
      SELECT c.revision_id, p.subject_id AS entity_id
        FROM current c JOIN propositions p ON p.id = c.proposition_id
       WHERE p.subject_id IS NOT NULL
      UNION
      SELECT c.revision_id, rp.object_id
        FROM current c
        JOIN propositions p ON p.id = c.proposition_id
        JOIN relation_participants rp ON rp.relation_revision_id = p.relation_revision_id
       WHERE rp.object_id IS NOT NULL
      UNION
      SELECT c.revision_id, c.asserted_by_id FROM current c WHERE c.asserted_by_id IS NOT NULL
      UNION
      SELECT c.revision_id, c.reported_by_id FROM current c WHERE c.reported_by_id IS NOT NULL
    )
    SELECT DISTINCT t.entity_id, ev.source_revision_id
      FROM touches t
      JOIN evidence ev ON ev.assertion_revision_id = t.revision_id
  `.execute(db)
  const byEntity = new Map<string, Set<string>>()
  for (const use of uses.rows) {
    const capture = captureBySourceRevision.get(use.source_revision_id)
    if (!capture) continue
    const set = byEntity.get(use.entity_id) ?? new Set<string>()
    set.add(capture)
    byEntity.set(use.entity_id, set)
  }
  return rows.rows.map((row) => ({
    id: row.id,
    names: row.names,
    types: row.types ?? [],
    captures: byEntity.get(row.id) ?? new Set(),
  }))
}

/**
 * A system name fits a gold entity when it is one of the gold names or, for a proper name, a
 * whole-word part of one ("Sam" for Sam Okafor). Only that direction: "Tomas's sister" contains
 * Tomas but is not him. A concept or a rule is named by a description, and a part of a
 * description is another topic: "harbour monitoring data" is what the EU rule is about, not the
 * rule. A trailing qualifier is not part of the name: "Daniel (neighbour)" is a Daniel.
 */
function namesCompatible(entity: SystemEntity, gold: GoldEntity): boolean {
  if (!kindCompatible(entity, gold)) return false
  const partsCount = !DESCRIBED.has(gold.kind)
  return entity.names.some((label) => {
    const name = label.replace(/\s*\([^)]*\)$/, '')
    return gold.aliases.some(
      (alias) =>
        sameNormalizedLabel(name, alias) ||
        (partsCount && nameCorrespondence(name, alias) !== null),
    )
  })
}

const DESCRIBED: ReadonlySet<GoldEntity['kind']> = new Set(['concept', 'regulation'])

function kindCompatible(entity: SystemEntity, gold: GoldEntity): boolean {
  const accepted = KIND_TYPES[gold.kind]
  return !entity.types.length || entity.types.some((type) => accepted.includes(type))
}

const mentionsOf = new Map<Key, Set<string>>(
  entities.map((entity) => [
    entity.key,
    new Set(captures.filter((capture) => capture.mentions.includes(entity.key)).map((c) => c.id)),
  ]),
)

/**
 * Maps each system identity to the gold entity it represents: a name-compatible gold entity
 * mentioned in the most of the notes the identity was used in. An identity with no fitting name
 * that is used only in notes where the gold marks one entity as unnamed is that entity (the
 * robotics guy before he had a name).
 */
function align(systemEntities: SystemEntity[]): Map<string, Key> {
  const alignment = new Map<string, Key>()
  for (const entity of systemEntities) {
    if (!entity.captures.size) continue
    const overlap = (gold: GoldEntity) =>
      [...entity.captures].filter((capture) => mentionsOf.get(gold.key)?.has(capture)).length
    const named = entities
      .filter((gold) => gold.key !== 'owner' && namesCompatible(entity, gold))
      .map((gold) => ({ gold, overlap: overlap(gold) }))
      .filter((candidate) => candidate.overlap > 0)
      .sort((a, b) => b.overlap - a.overlap)
    const best = named[0]
    if (best && best.overlap !== named[1]?.overlap) {
      alignment.set(entity.id, best.gold.key)
      continue
    }
    const unnamed = new Set(
      [...entity.captures].flatMap(
        (id) => captures.find((capture) => capture.id === id)?.unnamed ?? ['-'],
      ),
    )
    const only = entities.find((gold) => gold.key === [...unnamed][0])
    if (unnamed.size === 1 && only && kindCompatible(entity, only)) {
      alignment.set(entity.id, only.key)
    }
  }
  return alignment
}

function scoreIdentity(
  systemEntities: SystemEntity[],
  alignment: Map<string, Key>,
  scope: Scope,
): IdentityScore {
  // Items are gold mentions: (note, gold entity). Each is assigned the system identity used for it
  // in that note: the aligned one, or else an identity of the same kind that represents someone
  // this note does not mention (a wrong link: the neighbour Daniel read as Daniel Kaya).
  type Item = { capture: string; gold: Key; cluster: string }
  const items: Item[] = []
  const missed: IdentityScore['missed'] = []
  for (const capture of scope.captures) {
    for (const key of capture.mentions) {
      if (key === 'owner') continue
      const gold = entities.find((entity) => entity.key === key)
      if (!gold) continue
      const own = systemEntities.find(
        (entity) => alignment.get(entity.id) === key && entity.captures.has(capture.id),
      )
      const other = systemEntities.find(
        (entity) =>
          entity.captures.has(capture.id) &&
          alignment.has(entity.id) &&
          kindCompatible(entity, gold) &&
          !captureMentionsAligned(capture, entity, alignment),
      )
      const cluster = own?.id ?? other?.id
      if (!cluster) missed.push({ capture: capture.id, gold: key })
      items.push({
        capture: capture.id,
        gold: key,
        cluster: cluster ?? `missed:${capture.id}:${key}`,
      })
    }
  }
  let precision = 0
  let recall = 0
  for (const item of items) {
    const sameCluster = items.filter((other) => other.cluster === item.cluster)
    const sameGold = items.filter((other) => other.gold === item.gold)
    const both = sameCluster.filter((other) => other.gold === item.gold).length
    precision += both / sameCluster.length
    recall += both / sameGold.length
  }
  precision /= items.length || 1
  recall /= items.length || 1

  const duplicates: IdentityScore['duplicates'] = []
  for (const gold of entities) {
    const aligned = systemEntities.filter((entity) => alignment.get(entity.id) === gold.key)
    if (aligned.length > 1) {
      duplicates.push({ gold: gold.key, systemNames: aligned.map((entity) => entity.names) })
    }
  }
  const conflations: IdentityScore['conflations'] = []
  for (const entity of systemEntities) {
    const golds = [
      ...new Set(items.filter((item) => item.cluster === entity.id).map((i) => i.gold)),
    ]
    if (golds.length > 1) conflations.push({ systemNames: entity.names, gold: golds })
  }
  const ambiguousGuessed: IdentityScore['ambiguousGuessed'] = []
  for (const capture of scope.captures) {
    for (const entity of systemEntities) {
      const key = alignment.get(entity.id)
      if (key && capture.ambiguous?.includes(key) && entity.captures.has(capture.id)) {
        ambiguousGuessed.push({ capture: capture.id, chose: key })
      }
    }
  }
  return {
    precision: round(precision),
    recall: round(recall),
    f1: round((2 * precision * recall) / (precision + recall || 1)),
    ambiguousGuessed,
    duplicates,
    conflations,
    missed,
    unaligned: systemEntities
      .filter((entity) => !alignment.has(entity.id) && entity.captures.size > 0)
      .map((entity) => entity.names[0] ?? entity.id),
  }
}

/** True when the identity is the aligned representative of another entity this note mentions. */
function captureMentionsAligned(
  capture: Capture,
  entity: SystemEntity,
  alignment: Map<string, Key>,
): boolean {
  const key = alignment.get(entity.id)
  return key !== undefined && capture.mentions.includes(key)
}

async function loadRelations(db: Kysely<Database>): Promise<SystemRelation[]> {
  const rows = await sql<{
    relation_id: string
    type: string
    participants: string[]
    status: string
    modality: string
    polarity: string
    basis: string
    asserted_by_id: string | null
    valid_from: { value?: string } | null
    valid_to: { value?: string } | null
    origin: string | null
  }>`
    SELECT r.id AS relation_id, d.key AS type,
           ARRAY(
             SELECT rp.object_id::text FROM relation_participants rp
              WHERE rp.relation_revision_id = rr.id AND rp.object_id IS NOT NULL
              ORDER BY rp.role_key, rp.ordinal
           ) AS participants,
           ar.status, ar.modality, ar.polarity, ar.basis, ar.asserted_by_id,
           ar.valid_from, ar.valid_to, cs.kind AS origin
      FROM relations r
      JOIN definitions d ON d.id = r.definition_id
      JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
      JOIN propositions p ON p.relation_revision_id = rr.id AND p.kind = 'relation'
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      LEFT JOIN changesets cs ON cs.id = ar.changeset_id
     WHERE ar.status <> 'retracted'
  `.execute(db)
  return rows.rows.map((row) => ({
    relationId: row.relation_id,
    type: row.type,
    participants: row.participants,
    status: row.status,
    modality: row.modality,
    polarity: row.polarity,
    basis: row.basis,
    assertedById: row.asserted_by_id,
    from: row.valid_from?.value ?? null,
    to: row.valid_to?.value ?? null,
    origin:
      row.origin === 'interpretation_auto'
        ? 'auto'
        : row.origin === 'interpretation'
          ? 'approved'
          : (row.origin ?? '?'),
  }))
}

function typeMatches(type: string, accepted: readonly string[]): boolean {
  return accepted.some((key) => key === type || (key === 'custom.*' && type.startsWith('custom.')))
}

/** What the owner holds: their own accepted, actual, positive claims (no asserter is the owner). */
function inDefaultView(relation: SystemRelation, alignment: Map<string, Key>): boolean {
  return (
    (relation.assertedById === null || alignment.get(relation.assertedById) === 'owner') &&
    relation.status === 'accepted' &&
    relation.modality === 'actual' &&
    relation.polarity === 'positive'
  )
}

function standingCorrect(
  relation: SystemRelation,
  gold: GoldRelation,
  alignment: Map<string, Key>,
): boolean {
  if (gold.standing === 'fact') return inDefaultView(relation, alignment)
  if (gold.standing === 'intended') {
    return relation.modality === 'intended' || relation.modality === 'desired'
  }
  if (gold.standing === 'possible') return relation.modality === 'possible'
  return (
    !inDefaultView(relation, alignment) &&
    (relation.basis === 'reported' || relation.assertedById !== null)
  )
}

function scoreRelations(
  systemRelations: SystemRelation[],
  alignment: Map<string, Key>,
  systemEntities: SystemEntity[],
  scope: Scope,
): RelationScore {
  const keysOf = (relation: SystemRelation) =>
    relation.participants.map((id) => alignment.get(id) ?? `?${id}`)
  const describe = (relation: SystemRelation) => {
    const names = relation.participants.map((id) => {
      const key = alignment.get(id)
      if (key) return key
      return systemEntities.find((entity) => entity.id === id)?.names[0] ?? id.slice(0, 8)
    })
    const dates =
      relation.from || relation.to ? ` ${relation.from ?? '?'}–${relation.to ?? ''}` : ''
    return `${relation.type}(${names.join(', ')})${dates} [${relation.polarity === 'negative' ? 'not, ' : ''}${relation.status}/${relation.modality}/${relation.basis}, ${relation.origin}]`
  }

  const used = new Set<string>()
  const byStanding: RelationScore['byStanding'] = {}
  const temporal: RelationScore['temporal'] = { checked: 0, correct: 0, errors: [] }
  const misses: string[] = []
  const standingErrors: string[] = []
  let matched = 0
  let correctStanding = 0
  // Dated gold first, so two stints each claim the system relation with their own period.
  const ordered = [...scope.relations].sort(
    (a, b) => Number(!a.from && !a.to) - Number(!b.from && !b.to),
  )
  for (const gold of ordered) {
    const bucket = byStanding[gold.standing] ?? { gold: 0, matched: 0 }
    bucket.gold += 1
    byStanding[gold.standing] = bucket
    const forms = [{ types: gold.types, between: gold.between }, ...(gold.alternatives ?? [])]
    const candidates = systemRelations.filter((relation) => {
      if (used.has(relation.relationId)) return false
      const keys = keysOf(relation)
      return forms.some(
        (form) =>
          typeMatches(relation.type, form.types) && form.between.every((key) => keys.includes(key)),
      )
    })
    const best =
      candidates.find((relation) => datesAgree(relation, gold)) ?? candidates[0] ?? undefined
    if (!best) {
      misses.push(`${gold.id}: ${gold.types[0]}(${gold.between.join(', ')})`)
      continue
    }
    used.add(best.relationId)
    matched += 1
    bucket.matched += 1
    if (standingCorrect(best, gold, alignment)) correctStanding += 1
    else standingErrors.push(`${gold.id}: expected ${gold.standing}, got ${describe(best)}`)
    if (gold.from || gold.to) {
      temporal.checked += 1
      if (datesAgree(best, gold)) temporal.correct += 1
      else
        temporal.errors.push(
          `${gold.id}: expected ${gold.from ?? '?'}–${gold.to ?? 'open'}, got ${best.from ?? '?'}–${best.to ?? 'open'}`,
        )
    }
  }

  const forbiddenHits: RelationScore['forbiddenHits'] = []
  const judged = new Set(used)
  for (const rule of forbidden) {
    for (const relation of systemRelations) {
      const keys = keysOf(relation)
      if (!rule.between.every((key) => keys.includes(key))) continue
      if (rule.types !== '*' && !typeMatches(relation.type, rule.types)) continue
      if (rule.asFact && !inDefaultView(relation, alignment)) continue
      judged.add(relation.relationId)
      forbiddenHits.push({ id: rule.id, relation: describe(relation), why: rule.why })
    }
  }
  return {
    gold: scope.relations.length,
    matched,
    recall: round(matched / (scope.relations.length || 1)),
    byStanding,
    standingCorrect: correctStanding,
    standingErrors,
    temporal,
    forbiddenHits,
    misses,
    unjudged: systemRelations.filter((relation) => !judged.has(relation.relationId)).map(describe),
  }
}

/** Dates agree when each gold bound is a prefix of the system's bound and no end is invented. */
function datesAgree(relation: SystemRelation, gold: GoldRelation): boolean {
  if (gold.from && !relation.from?.startsWith(gold.from)) return false
  if (gold.to && !relation.to?.startsWith(gold.to)) return false
  if (!gold.to && relation.to) return false
  return true
}

async function scoreHidden(
  db: Kysely<Database>,
  alignment: Map<string, Key>,
  scope: Scope,
): Promise<HiddenScore> {
  // What the owner would see: open derivations, judged ones only when the judge found support.
  const rows = await sql<{
    kind: string
    label: string
    participants: string[]
    explanation: string
  }>`
    SELECT kind, label, participant_ids::text[] AS participants, explanation
      FROM derivations
     WHERE state = 'current'
     ORDER BY conclusion_key
  `.execute(db)
  const matches = (row: { participants: string[] }, item: HiddenConnection) => {
    const keys = row.participants.map((id) => alignment.get(id))
    return item.between.every((key) => keys.includes(key))
  }
  const details = scope.hidden.map((item) => {
    const hit = rows.rows.find((row) => matches(row, item))
    return { id: item.id, found: Boolean(hit), as: hit ? `${hit.kind} (${hit.label})` : null }
  })
  const unmatched = rows.rows
    .filter((row) => !scope.hidden.some((item) => matches(row, item)))
    .map((row) => `${row.kind} (${row.label}): ${row.explanation}`)
  return {
    gold: scope.hidden.length,
    found: details.filter((item) => item.found).length,
    surfaced: rows.rows.length,
    details,
    unmatched,
  }
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000
}
