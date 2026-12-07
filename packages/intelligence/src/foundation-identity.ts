import { hashObject, loadCatalog, type ServiceContext, valueContent } from '@datum/application'
import {
  canonicalJson,
  type ExtractionResult,
  normalizeValidity,
  type Value,
  valueSchema,
} from '@datum/contracts'
import { foldLabel, isSubtypeOf, labelTokens, locateQuote } from '@datum/kernel'
import { sql } from 'kysely'

export interface IdentityProfile {
  id: string
  label: string
  aliases: string[]
  typeKeys: string[]
  firstOrdinal: number
  lastOrdinal: number
  mentions: number
  associations: Map<string, Set<string>>
}

export interface IdentityScore {
  score: number
  associationMatches: number
  continuity: boolean
  aliasMatch: boolean
  quoteValid: boolean
  reasons: string[]
}

export function foldedSet(values: Iterable<string>): Set<string> {
  return new Set([...values].map((value) => foldLabel(value)).filter((value) => value.length >= 2))
}

export function intersectionSize(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let count = 0
  for (const value of a) if (b.has(value)) count += 1
  return count
}

/**
 * Associations visible in the current section, keyed by relation role (or a
 * reference-valued property). They are candidate evidence, never proof on
 * their own: the same person can change employer, and two people can share one.
 */
export function extractionAssociations(
  tempId: string,
  extraction: ExtractionResult,
  labelsById: ReadonlyMap<string, string>,
): Map<string, Set<string>> {
  const output = new Map<string, Set<string>>()
  const add = (key: string, label: string | undefined) => {
    if (!label) return
    const values = output.get(key) ?? new Set<string>()
    values.add(foldLabel(label))
    output.set(key, values)
  }
  const labelOf = (
    term: ExtractionResult['relations'][number]['roles'][string],
  ): string | undefined => {
    if ('value' in term) return undefined
    if (term.kind === 'me') return 'owner'
    return labelsById.get(term.id)
  }
  for (const relation of extraction.relations) {
    const entries = Object.entries(relation.roles)
    const participating = entries.filter(
      ([, term]) => !('value' in term) && term.kind === 'temp' && term.id === tempId,
    )
    if (!participating.length) continue
    for (const [roleKey] of participating) {
      for (const [otherRole, term] of entries) {
        if (otherRole === roleKey) continue
        const label = labelOf(term)
        if (label) add(`${relation.type}:${roleKey}`, label)
      }
    }
  }
  for (const claim of extraction.claims) {
    if (claim.subject.kind !== 'temp' || claim.subject.id !== tempId) continue
    const value = claim.value
    if (value.kind === 'tempReference') add(`${claim.property}:value`, labelsById.get(value.id))
    else if (value.kind === 'reference') add(`${claim.property}:value`, labelsById.get(value.id))
  }
  return output
}

export function identityScore(
  profile: IdentityProfile,
  entity: ExtractionResult['entities'][number],
  extraction: ExtractionResult,
  labelsById: ReadonlyMap<string, string>,
  ordinal: number,
  segmentText: string,
  compatible: boolean,
): IdentityScore {
  const reasons: string[] = []
  if (!compatible) {
    return {
      score: -1,
      associationMatches: 0,
      continuity: false,
      aliasMatch: false,
      quoteValid: false,
      reasons: ['incompatible type'],
    }
  }
  let score = 0
  const entityTypes = new Set(entity.types)
  const profileTypes = new Set(profile.typeKeys)
  if (entityTypes.size && profileTypes.size) {
    score += 1
    reasons.push('compatible type')
  }
  const nameKeys = foldedSet([entity.label, ...(entity.aliases ?? [])])
  const aliasMatch = profile.aliases.some((alias) => nameKeys.has(foldLabel(alias)))
  if (aliasMatch) {
    score += 1
    reasons.push('established alias')
  }
  const continuity = profile.lastOrdinal === ordinal - 1 && profile.firstOrdinal < ordinal
  if (continuity) {
    score += 1
    reasons.push('mentioned in the previous section')
  }
  const extractionKeys = extractionAssociations(entity.tempId, extraction, labelsById)
  let associationMatches = 0
  const identifying = /^core\.(family|friendship|employment|education|residence):/
  for (const [key, labels] of extractionKeys) {
    const established = profile.associations.get(key)
    if (!established) continue
    const shared = [...labels].filter((label) => established.has(label))
    if (!shared.length) {
      if (identifying.test(key) && established.size > 0 && labels.size > 0) {
        return {
          score: -1,
          associationMatches,
          continuity,
          aliasMatch,
          quoteValid: false,
          reasons: [
            `conflicting ${key.replaceAll('_', ' ')}: established ${[...established].join(', ')} but this section says ${[...labels].join(', ')}`,
          ],
        }
      }
      continue
    }
    associationMatches += 1
    score += 2
    reasons.push(`shares ${key.replaceAll('_', ' ')} (${shared.join(', ')})`)
  }
  const quote = entity.identityEvidence?.trim()
  const quoteValid = !!(
    quote &&
    segmentText &&
    (locateQuote(segmentText, quote) || foldLabel(segmentText).includes(foldLabel(quote))) &&
    [...nameKeys].some((name) => foldLabel(quote).includes(name))
  )
  if (quoteValid) {
    score += 1
    reasons.push('quoted reference')
    const quoteFolded = foldLabel(quote)
    const mentionsAssociation = [...profile.associations.values()].some((labels) =>
      [...labels].some((label) => label.length >= 3 && quoteFolded.includes(label)),
    )
    if (mentionsAssociation) {
      score += 1
      reasons.push('quote names a distinguishing association')
    }
  }
  return {
    score,
    associationMatches,
    continuity,
    aliasMatch,
    quoteValid,
    reasons,
  }
}

/**
 * Map extracted entities to identities already established by this narrative or
 * an earlier reading of the same source. A name and compatible type only
 * discover candidates. Reuse requires corroborating context (a shared role,
 * relationship, alias or explicit reference) and unique support; otherwise the
 * entity stays separate and reconciliation can ask the owner.
 */
export async function prepareFoundationProposal(
  context: ServiceContext,
  extraction: ExtractionResult,
  options: {
    runId?: string
    sourceRevisionId?: string
    segmentText?: string
    ordinal?: number
    /** The owner supplied a closed roster; an exact roster name is sufficient. */
    authoritativeRoster?: boolean
  } = {},
): Promise<ExtractionResult> {
  const catalog = await loadCatalog(context.db)
  const mapped = new Map<string, string>()
  const allowedIds = new Set<string>()
  if (options.runId) {
    const rows = await context.db
      .selectFrom('ingestion_run_entities')
      .select('entity_id')
      .where('run_id', '=', options.runId)
      .execute()
    for (const row of rows) allowedIds.add(row.entity_id)
  }
  if (options.sourceRevisionId) {
    const rows = await sql<{ entity_id: string }>`
      SELECT DISTINCT ire.entity_id
        FROM ingestion_run_entities ire
        JOIN ingestion_runs ir ON ir.id = ire.run_id
       WHERE ir.source_revision_id = ${options.sourceRevisionId}
    `.execute(context.db)
    for (const row of rows.rows) allowedIds.add(row.entity_id)
  }
  const candidates = allowedIds.size
    ? await sql<{
        id: string
        label: string
        aliases: string[]
        type_keys: string[]
      }>`
        SELECT e.id, vol.label,
               ARRAY(
                 SELECT DISTINCT a.label FROM identity_aliases a
                  WHERE a.entity_id = e.id ORDER BY a.label
               ) AS aliases,
               ARRAY(
                 SELECT DISTINCT d.key
                   FROM propositions p
                   JOIN assertions ass ON ass.current_proposition_id = p.id
                   JOIN assertion_revisions ar ON ar.assertion_id = ass.id AND ar.revision = ass.current_revision
                   JOIN definitions d ON d.id = p.definition_id
                  WHERE p.kind = 'classification' AND p.subject_id = e.id
                    AND ar.status = 'accepted' AND ar.polarity = 'positive'
                  ORDER BY d.key
               ) AS type_keys
          FROM entities e
          JOIN v_object_label vol ON vol.id = e.id
         WHERE e.id IN (${sql.join(
           [...allowedIds].map((id) => sql`${id}::uuid`),
           sql`, `,
         )})
           AND NOT EXISTS (
             SELECT 1 FROM identity_mappings m
              WHERE m.from_entity_id = e.id AND m.reverted_at IS NULL
           )
      `.execute(context.db)
    : { rows: [] }

  const profiles = new Map<string, IdentityProfile>()
  for (const candidate of candidates.rows) {
    profiles.set(candidate.id, {
      id: candidate.id,
      label: candidate.label,
      aliases: candidate.aliases,
      typeKeys: candidate.type_keys,
      firstOrdinal: 0,
      lastOrdinal: -1,
      mentions: 0,
      associations: new Map(),
    })
  }
  if (options.runId && profiles.size) {
    const ordinals = await context.db
      .selectFrom('ingestion_run_entities')
      .select(['entity_id', 'first_segment_ordinal', 'last_segment_ordinal', 'mentions'])
      .where('run_id', '=', options.runId)
      .execute()
    for (const row of ordinals) {
      const profile = profiles.get(row.entity_id)
      if (!profile) continue
      profile.firstOrdinal = row.first_segment_ordinal
      profile.lastOrdinal = row.last_segment_ordinal
      profile.mentions = row.mentions
    }
  }
  if (profiles.size) {
    const ids = [...profiles.keys()]
    const associationRows = await sql<{
      entity_id: string
      association: string
      other_label: string
    }>`
      SELECT rp.object_id AS entity_id,
             d.key || ':' || rp.role_key AS association,
             ov.label AS other_label
        FROM relation_participants rp
        JOIN relation_revisions rr ON rr.id = rp.relation_revision_id
        JOIN relations r ON r.id = rr.relation_id AND rr.revision = r.current_revision
        JOIN definitions d ON d.id = rr.definition_id
        JOIN relation_participants op
          ON op.relation_revision_id = rr.id AND op.id <> rp.id AND op.object_id IS NOT NULL
        JOIN v_object_label ov ON ov.id = op.object_id
       WHERE rp.object_id IN (${sql.join(
         ids.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
    `.execute(context.db)
    const referenceRows = await sql<{
      entity_id: string
      association: string
      other_label: string
    }>`
      SELECT p.subject_id AS entity_id,
             d.key || ':value' AS association,
             ov.label AS other_label
        FROM propositions p
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
        JOIN definitions d ON d.id = p.definition_id
        JOIN values v ON v.id = p.value_id AND v.kind = 'reference'
        JOIN v_object_label ov ON ov.id = v.reference_id
       WHERE p.kind = 'property' AND p.subject_id IN (${sql.join(
         ids.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
         AND ar.status = 'accepted' AND ar.polarity = 'positive'
    `.execute(context.db)
    for (const row of [...associationRows.rows, ...referenceRows.rows]) {
      const profile = profiles.get(row.entity_id)
      if (!profile) continue
      const folded = foldLabel(row.other_label)
      if (!folded || folded === foldLabel(profile.label)) continue
      const values = profile.associations.get(row.association) ?? new Set<string>()
      values.add(folded)
      profile.associations.set(row.association, values)
    }
  }

  const labelsById = new Map<string, string>()
  for (const profile of profiles.values()) labelsById.set(profile.id, profile.label)
  for (const entity of extraction.entities) labelsById.set(entity.tempId, entity.label)
  labelsById.set(context.ownerEntityId, 'owner')

  const compatibleTypes = (entityTypes: string[], candidateTypes: string[]): boolean => {
    if (!entityTypes.length || !candidateTypes.length) return true
    return entityTypes.some((type) =>
      candidateTypes.some(
        (existing) =>
          existing === type ||
          isSubtypeOf(type, existing, catalog.kernel) ||
          isSubtypeOf(existing, type, catalog.kernel),
      ),
    )
  }

  const decide = (
    entity: ExtractionResult['entities'][number],
  ): { id: string; reasons: string[] } | null => {
    const nameKeys = foldedSet([entity.label, ...(entity.aliases ?? [])])
    const candidatesForName = [...profiles.values()].filter((profile) => {
      const keys = foldedSet([profile.label, ...profile.aliases])
      return intersectionSize(nameKeys, keys) > 0
    })
    if (options.authoritativeRoster && !entity.existingId) {
      const rosterMatches = candidatesForName.filter((profile) => profile.firstOrdinal === 0)
      if (rosterMatches.length) {
        const compatible = rosterMatches.filter((profile) =>
          compatibleTypes(entity.types, profile.typeKeys),
        )
        const match = compatible[0]
        if (compatible.length === 1 && match) {
          return { id: match.id, reasons: ['canonical roster'] }
        }
        return null
      }
    }
    const pool = entity.existingId
      ? candidatesForName.filter((profile) => profile.id === entity.existingId)
      : candidatesForName
    if (!pool.length) return null
    const score = (profile: IdentityProfile) => ({
      profile,
      score: identityScore(
        profile,
        entity,
        extraction,
        labelsById,
        options.ordinal ?? 0,
        options.segmentText ?? '',
        compatibleTypes(entity.types, profile.typeKeys),
      ),
    })
    const allScored = candidatesForName
      .map(score)
      .filter((entry) => entry.score.score >= 0)
      .sort((a, b) => b.score.score - a.score.score)
    const scored = entity.existingId
      ? allScored.filter((entry) => entry.profile.id === entity.existingId)
      : allScored
    if (!scored.length) return null
    const best = scored[0]
    if (!best || best.score.score < 2) return null
    const competitor = allScored.find((entry) => entry.profile.id !== best.profile.id)
    if (competitor && competitor.score.score > best.score.score) return null
    const second = scored[1]
    if (second && second.score.score >= best.score.score) return null
    if (second && second.score.score >= 2 && best.score.score - second.score.score < 2) {
      return null
    }
    return { id: best.profile.id, reasons: best.score.reasons }
  }

  const entities = extraction.entities.map((entity) => {
    const decision = options.segmentText ? decide(entity) : null
    const scoped = Boolean(options.runId || options.sourceRevisionId)
    const allowed =
      entity.existingId && (!scoped || allowedIds.has(entity.existingId))
        ? entity.existingId
        : undefined
    const existingId = options.segmentText ? decision?.id : allowed
    if (!existingId) {
      if (entity.existingId || entity.identityEvidence || entity.identityReason) {
        const {
          existingId: _existing,
          identityEvidence: _evidence,
          identityReason: _reason,
          ...rest
        } = entity
        return rest
      }
      return entity
    }
    mapped.set(entity.tempId, existingId)
    const profile = profiles.get(existingId)
    return {
      ...entity,
      existingId,
      ...(entity.identityEvidence && decision
        ? {}
        : {
            identityReason:
              decision?.reasons.length && profile
                ? `Linked to ${profile.label}: ${decision.reasons.join('; ')}`
                : entity.identityReason,
          }),
    }
  })
  const subjectOf = (ref: ExtractionResult['claims'][number]['subject']): string | null => {
    if (ref.kind === 'me') return context.ownerEntityId
    if (ref.kind === 'existing') return ref.id
    return mapped.get(ref.id) ?? null
  }
  const resolvedValue = (value: ExtractionResult['claims'][number]['value']): Value | null => {
    if (value.kind !== 'tempReference') return value
    return mapped.has(value.id) ? { kind: 'reference', id: mapped.get(value.id) as string } : null
  }
  const claims: ExtractionResult['claims'] = []
  for (const claim of extraction.claims) {
    const subjectId = subjectOf(claim.subject)
    const value = resolvedValue(claim.value)
    const definition = catalog.byKey.get(claim.property)
    if (!subjectId || !value || definition?.kind !== 'property') {
      claims.push(claim)
      continue
    }
    const contentHash = hashObject({
      kind: 'property',
      subject: subjectId,
      definitionRevisionId: definition.revisionId,
      value: valueContent(value),
    })
    const proposition = await context.db
      .selectFrom('propositions')
      .select('id')
      .where('content_hash', '=', contentHash)
      .executeTakeFirst()
    if (!proposition) {
      claims.push(claim)
      continue
    }
    const desired = normalizeValidity(claim.validity ?? { kind: 'unknown' })
    const existing = await sql<{
      basis: string
      modality: string
      polarity: string
      validity_kind: string
      valid_from_date: string | null
      valid_to_date: string | null
      approximate: boolean
    }>`
      SELECT ar.basis, ar.modality, ar.polarity, ar.validity_kind,
             ar.valid_from_date, ar.valid_to_date, ar.approximate
        FROM assertions a
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
       WHERE a.current_proposition_id = ${proposition.id}
    `.execute(context.db)
    const duplicate = existing.rows.some(
      (row) =>
        row.basis === claim.basis &&
        row.modality === claim.modality &&
        row.polarity === claim.polarity &&
        row.validity_kind === desired.kind &&
        row.valid_from_date === desired.fromDate &&
        row.valid_to_date === desired.toDate &&
        row.approximate === desired.approximate,
    )
    if (!duplicate) claims.push(claim)
  }
  const relations = extraction.relations.map((relation) => ({
    ...relation,
    roles: Object.fromEntries(
      Object.entries(relation.roles).map(([role, target]) => {
        if ('value' in target) {
          const value = resolvedValue(target.value)
          return [role, value ? { value } : target]
        }
        if (target.kind === 'temp' && mapped.has(target.id)) {
          return [role, { kind: 'existing', id: mapped.get(target.id) as string }]
        }
        return [role, target]
      }),
    ),
    properties: relation.properties.map((property) => {
      const value = resolvedValue(property.value)
      return value ? { ...property, value } : property
    }),
    ...(relation.assertedBy?.kind === 'temp' && mapped.has(relation.assertedBy.id)
      ? {
          assertedBy: {
            kind: 'existing' as const,
            id: mapped.get(relation.assertedBy.id) as string,
          },
        }
      : {}),
    ...(relation.context?.kind === 'temp' && mapped.has(relation.context.id)
      ? { context: { kind: 'existing' as const, id: mapped.get(relation.context.id) as string } }
      : {}),
  }))

  const relationSignature = (relation: ExtractionResult['relations'][number]): string | null => {
    const roleParts: string[] = []
    for (const [role, target] of Object.entries(relation.roles)) {
      if ('value' in target) {
        const value = resolvedValue(target.value)
        if (!value) return null
        roleParts.push(`${role}=value:${valueContent(value)}`)
        continue
      }
      const id =
        target.kind === 'me'
          ? context.ownerEntityId
          : target.kind === 'existing'
            ? target.id
            : mapped.get(target.id)
      if (!id) return null
      roleParts.push(`${role}=object:${id}`)
    }
    const propertyParts: string[] = []
    for (const property of relation.properties) {
      const value = resolvedValue(property.value)
      if (!value) return null
      propertyParts.push(`${property.property}=${valueContent(value)}`)
    }
    const validity = normalizeValidity(relation.validity ?? { kind: 'unknown' })
    return canonicalJson({
      type: relation.type,
      basis: relation.basis,
      modality: relation.modality,
      polarity: relation.polarity,
      validity,
      roles: roleParts.sort(),
      properties: propertyParts.sort(),
    })
  }

  const relationTypes = [...new Set(relations.map((relation) => relation.type))]
  const existingSignatures = new Set<string>()
  if (relationTypes.length) {
    const rows = await sql<{
      relation_id: string
      type_key: string
      role_key: string
      object_id: string | null
      value_id: string | null
      payload: unknown
      basis: string
      modality: string
      polarity: string
      validity_kind: string
      valid_from_date: string | null
      valid_to_date: string | null
      approximate: boolean
    }>`
      SELECT r.id AS relation_id, d.key AS type_key, rp.role_key, rp.object_id, rp.value_id,
             v.payload, ar.basis, ar.modality, ar.polarity, ar.validity_kind,
             ar.valid_from_date, ar.valid_to_date, ar.approximate
        FROM relations r
        JOIN definitions d ON d.id = r.definition_id
        JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
        JOIN relation_participants rp ON rp.relation_revision_id = rr.id
        JOIN propositions p ON p.kind = 'relation' AND p.relation_id = r.id
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
        LEFT JOIN values v ON v.id = rp.value_id
       WHERE d.key IN (${sql.join(
         relationTypes.map((type) => sql`${type}`),
         sql`, `,
       )})
         AND ar.status = 'accepted'
         ${
           options.sourceRevisionId
             ? sql`AND EXISTS (
                 SELECT 1 FROM evidence e
                  WHERE e.assertion_revision_id = ar.id
                    AND e.source_revision_id = ${options.sourceRevisionId}
               )`
             : sql``
         }
    `.execute(context.db)
    const grouped = new Map<
      string,
      {
        typeKey: string
        roles: string[]
        basis: string
        modality: string
        polarity: string
        validity: {
          kind: string
          fromDate: string | null
          toDate: string | null
          approximate: boolean
        }
      }
    >()
    for (const row of rows.rows) {
      let role: string
      if (row.object_id) {
        role = `${row.role_key}=object:${row.object_id}`
      } else {
        const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload
        const parsed = valueSchema.safeParse(payload)
        role = parsed.success
          ? `${row.role_key}=value:${valueContent(parsed.data)}`
          : `${row.role_key}=value:${row.value_id}`
      }
      const group = grouped.get(row.relation_id)
      if (group) {
        group.roles.push(role)
        continue
      }
      grouped.set(row.relation_id, {
        typeKey: row.type_key,
        roles: [role],
        basis: row.basis,
        modality: row.modality,
        polarity: row.polarity,
        validity: {
          kind: row.validity_kind,
          fromDate: row.valid_from_date,
          toDate: row.valid_to_date,
          approximate: row.approximate,
        },
      })
    }
    const propertyRows = grouped.size
      ? await sql<{
          subject_id: string
          key: string
          payload: unknown
        }>`
          SELECT p.subject_id, d.key, v.payload
            FROM propositions p
            JOIN assertions a ON a.current_proposition_id = p.id
            JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
            JOIN definitions d ON d.id = p.definition_id
            JOIN values v ON v.id = p.value_id
           WHERE p.kind = 'property'
             AND p.subject_id IN (${sql.join(
               [...grouped.keys()].map((id) => sql`${id}::uuid`),
               sql`, `,
             )})
             AND ar.status = 'accepted'
             AND ar.polarity = 'positive'
        `.execute(context.db)
      : { rows: [] }
    const propertiesByRelation = new Map<string, string[]>()
    for (const row of propertyRows.rows) {
      const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload
      const parsed = valueSchema.safeParse(payload)
      if (!parsed.success) continue
      const list = propertiesByRelation.get(row.subject_id) ?? []
      list.push(`${row.key}=${valueContent(parsed.data)}`)
      propertiesByRelation.set(row.subject_id, list)
    }
    for (const [relationId, group] of grouped) {
      existingSignatures.add(
        canonicalJson({
          type: group.typeKey,
          basis: group.basis,
          modality: group.modality,
          polarity: group.polarity,
          validity: group.validity,
          roles: group.roles.sort(),
          properties: (propertiesByRelation.get(relationId) ?? []).sort(),
        }),
      )
    }
  }
  const newRelations = relations.filter((relation) => {
    const signature = relationSignature(relation)
    return !signature || !existingSignatures.has(signature)
  })
  return {
    ...extraction,
    entities,
    claims,
    relations: newRelations,
  }
}

const IDENTIFYING_ASSOCIATION = /^core\.(family|friendship|employment|education|residence):/
const FAMILY_ROLE =
  /^(?:younger|older|elder|big|little)?\s*(?:mother|father|sister|brother|parent|sibling|son|daughter|child|spouse|partner|wife|husband)$/

type ExtractedEntity = ExtractionResult['entities'][number]
type ExtractedClaim = ExtractionResult['claims'][number]
type ExtractedRelation = ExtractionResult['relations'][number]

export interface MergeDuplicateIdentitiesOptions {
  /** Folded name or alias to an identity already established by this run. */
  existingByKey?: ReadonlyMap<string, string>
  existingLabels?: ReadonlyMap<string, string>
  existingTypes?: ReadonlyMap<string, readonly string[]>
}

export interface RunIdentityOptions {
  existingByKey: Map<string, string>
  existingLabels: Map<string, string>
  existingTypes: Map<string, string[]>
}

export async function loadRunIdentityOptions(
  context: ServiceContext,
  runId: string,
): Promise<RunIdentityOptions> {
  const rows = await context.db
    .selectFrom('ingestion_run_entities')
    .select(['entity_id', 'label', 'aliases', 'type_keys'])
    .where('run_id', '=', runId)
    .execute()
  const existingByKey = new Map<string, string>()
  const existingLabels = new Map<string, string>()
  const existingTypes = new Map<string, string[]>()
  const ambiguousKeys = new Set<string>()
  for (const row of rows) {
    existingLabels.set(row.entity_id, row.label)
    existingTypes.set(row.entity_id, row.type_keys)
    for (const name of [row.label, ...row.aliases]) {
      const key = foldLabel(name)
      if (key.length < 2 || ambiguousKeys.has(key)) continue
      const current = existingByKey.get(key)
      if (current && current !== row.entity_id) {
        ambiguousKeys.add(key)
        existingByKey.delete(key)
        continue
      }
      existingByKey.set(key, row.entity_id)
    }
  }
  return { existingByKey, existingLabels, existingTypes }
}

function sectionOrdinal(tempId: string): number | null {
  const match = /^s(\d+)_/.exec(tempId)
  return match?.[1] ? Number(match[1]) : null
}

function ownerRoleKey(label: string): string | null {
  const folded = foldLabel(label).replace(/^the\s+/, '')
  const stripped = folded.startsWith("owner's ") ? folded.slice("owner's ".length) : folded
  return FAMILY_ROLE.test(stripped) ? stripped : null
}

function identityKeys(entity: ExtractedEntity): Set<string> {
  const keys = new Set<string>()
  const add = (value: string) => {
    const key = foldLabel(value)
    if (key.length >= 2) keys.add(key)
  }
  add(entity.label)
  const role = ownerRoleKey(entity.label)
  if (role) keys.add(`relation:${role}`)
  for (const alias of entity.aliases ?? []) {
    add(alias)
    const aliasRole = ownerRoleKey(alias)
    if (aliasRole) keys.add(`relation:${aliasRole}`)
  }
  return keys
}

function typesConflict(left: ExtractedEntity, right: ExtractedEntity): boolean {
  if (!left.types.length || !right.types.length) return false
  return !left.types.some((type) => right.types.includes(type))
}

function typeMatchesExisting(
  entity: ExtractedEntity,
  existingTypes: readonly string[] | undefined,
): boolean {
  if (!entity.types.length || !existingTypes?.length) return true
  return entity.types.some((type) => existingTypes.includes(type))
}

function associationsConflict(
  left: ReadonlyMap<string, ReadonlySet<string>>,
  right: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  for (const [key, labels] of left) {
    if (!IDENTIFYING_ASSOCIATION.test(key)) continue
    const other = right.get(key)
    if (!other?.size || !labels.size) continue
    if (![...labels].some((label) => other.has(label))) return true
  }
  return false
}

function sharesAssociation(
  left: ReadonlyMap<string, ReadonlySet<string>>,
  right: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  for (const [key, labels] of left) {
    const other = right.get(key)
    if (!other?.size || !labels.size) continue
    if ([...labels].some((label) => other.has(label))) return true
  }
  return false
}

function claimKey(claim: ExtractedClaim): string {
  return canonicalJson({
    subject: claim.subject,
    property: claim.property,
    value: claim.value,
    basis: claim.basis,
    modality: claim.modality,
    polarity: claim.polarity,
    validity: claim.validity ?? null,
    assertedBy: claim.assertedBy ?? null,
    context: claim.context ?? null,
  })
}

function relationKey(relation: ExtractedRelation): string {
  return canonicalJson({
    type: relation.type,
    roles: relation.roles,
    properties: relation.properties,
    basis: relation.basis,
    modality: relation.modality,
    polarity: relation.polarity,
    validity: relation.validity ?? null,
    assertedBy: relation.assertedBy ?? null,
    context: relation.context ?? null,
  })
}

/**
 * Collapse identities that the section readers described in more than one way.
 * This runs after the sections are merged, when the whole document can see that
 * "Dr. Hassan Baniasadi" in section four and section six is the person already
 * established in section eight. It deliberately keeps same-name identities apart
 * when their types or identifying associations disagree, so a project named
 * Orion and a band named Orion do not become one thing.
 */
export function mergeDuplicateIdentities(
  extraction: ExtractionResult,
  options: MergeDuplicateIdentitiesOptions = {},
): {
  extraction: ExtractionResult
  duplicateEntities: number
  duplicateClaims: number
  duplicateRelations: number
} {
  const entities = extraction.entities.map((entity) => ({
    ...entity,
    types: [...entity.types],
    ...(entity.aliases ? { aliases: [...entity.aliases] } : {}),
  }))
  const labelsById = new Map<string, string>()
  for (const entity of entities) {
    labelsById.set(entity.tempId, entity.label)
    if (entity.existingId) labelsById.set(entity.existingId, entity.label)
  }
  for (const [id, label] of options.existingLabels ?? []) labelsById.set(id, label)
  labelsById.set('owner', 'Owner')

  for (const entity of entities) {
    if (entity.existingId) continue
    const ids = new Set<string>()
    for (const key of identityKeys(entity)) {
      const id = options.existingByKey?.get(key)
      if (id) ids.add(id)
    }
    if (ids.size !== 1) continue
    const [id] = ids
    if (!id || !typeMatchesExisting(entity, options.existingTypes?.get(id))) continue
    entity.existingId = id
  }

  const associations = new Map<string, Map<string, Set<string>>>()
  const associationsOf = (entity: ExtractedEntity): Map<string, Set<string>> => {
    const cached = associations.get(entity.tempId)
    if (cached) return cached
    const value = extractionAssociations(entity.tempId, extraction, labelsById)
    associations.set(entity.tempId, value)
    return value
  }

  const canMerge = (left: ExtractedEntity, right: ExtractedEntity): boolean => {
    if (left.existingId && right.existingId && left.existingId !== right.existingId) return false
    if (typesConflict(left, right)) return false
    const leftAssociations = associationsOf(left)
    const rightAssociations = associationsOf(right)
    if (associationsConflict(leftAssociations, rightAssociations)) return false
    const personLike = left.types.includes('core.person') || right.types.includes('core.person')
    if (!personLike || left.existingId || right.existingId) return true
    const leftRole = ownerRoleKey(left.label)
    const rightRole = ownerRoleKey(right.label)
    if (leftRole && leftRole === rightRole) return true
    if (Math.max(labelTokens(left.label).length, labelTokens(right.label).length) >= 2) return true
    if (sharesAssociation(leftAssociations, rightAssociations)) return true
    const leftOrdinal = sectionOrdinal(left.tempId)
    const rightOrdinal = sectionOrdinal(right.tempId)
    return (
      leftOrdinal !== null && rightOrdinal !== null && Math.abs(leftOrdinal - rightOrdinal) === 1
    )
  }

  const clusters: ExtractedEntity[][] = []
  const clusterByKey = new Map<string, number>()
  for (const entity of entities) {
    const keys = identityKeys(entity)
    const candidates = new Set<number>()
    for (const key of keys) {
      const index = clusterByKey.get(key)
      if (index !== undefined) candidates.add(index)
    }
    let target: number | null = null
    for (const index of candidates) {
      const cluster = clusters[index]
      if (!cluster) continue
      if (cluster.every((member) => canMerge(member, entity))) {
        target = index
        break
      }
    }
    if (target === null) {
      target = clusters.length
      clusters.push([])
    }
    clusters[target]?.push(entity)
    for (const key of keys) clusterByKey.set(key, target)
  }

  const remap = new Map<string, string>()
  const mergedEntities: ExtractedEntity[] = []
  let duplicateEntities = 0
  for (const cluster of clusters) {
    const established = cluster.filter((entity) => entity.existingId)
    const canonical =
      established.find(
        (entity) =>
          entity.existingId && options.existingLabels?.get(entity.existingId) === entity.label,
      ) ??
      established[0] ??
      cluster[0]
    if (!canonical) continue
    for (const member of cluster) {
      if (member.tempId === canonical.tempId) continue
      remap.set(member.tempId, canonical.tempId)
      duplicateEntities += 1
    }
    if (cluster.length === 1) {
      mergedEntities.push(canonical)
      continue
    }
    const aliases = new Set<string>(canonical.aliases ?? [])
    const types = new Set<string>(canonical.types)
    let description = canonical.description
    let confidence = canonical.confidence
    let existingId = canonical.existingId
    for (const member of cluster) {
      if (member === canonical) continue
      if (member.label !== canonical.label) aliases.add(member.label)
      for (const alias of member.aliases ?? []) aliases.add(alias)
      for (const type of member.types) types.add(type)
      description ??= member.description
      if (
        member.confidence !== undefined &&
        (confidence === undefined || member.confidence > confidence)
      ) {
        confidence = member.confidence
      }
      existingId ??= member.existingId
    }
    aliases.delete(canonical.label)
    mergedEntities.push({
      tempId: canonical.tempId,
      label: canonical.label,
      types: [...types],
      ...(aliases.size ? { aliases: [...aliases].sort().slice(0, 10) } : {}),
      ...(description ? { description } : {}),
      ...(confidence !== undefined ? { confidence } : {}),
      ...(existingId ? { existingId } : {}),
      ...(canonical.identityEvidence ? { identityEvidence: canonical.identityEvidence } : {}),
      ...(canonical.identityReason ? { identityReason: canonical.identityReason } : {}),
    })
  }

  const mapRef = (ref: ExtractionResult['relations'][number]['assertedBy']): typeof ref => {
    if (ref?.kind !== 'temp') return ref
    const id = remap.get(ref.id)
    return id ? { ...ref, id } : ref
  }
  const mapValue = (
    value: ExtractionResult['relations'][number]['properties'][number]['value'],
  ): typeof value => {
    if (value.kind !== 'tempReference') return value
    const id = remap.get(value.id)
    return id ? { ...value, id } : value
  }

  const claims: ExtractedClaim[] = []
  const claimKeys = new Set<string>()
  let duplicateClaims = 0
  for (const claim of extraction.claims) {
    const mapped: ExtractedClaim = {
      ...claim,
      subject: mapRef(claim.subject) ?? claim.subject,
      value: mapValue(claim.value),
      ...(claim.assertedBy ? { assertedBy: mapRef(claim.assertedBy) ?? claim.assertedBy } : {}),
      ...(claim.context ? { context: mapRef(claim.context) ?? claim.context } : {}),
    }
    const key = claimKey(mapped)
    if (claimKeys.has(key)) {
      duplicateClaims += 1
      continue
    }
    claimKeys.add(key)
    claims.push(mapped)
  }

  const relations: ExtractedRelation[] = []
  const relationKeys = new Set<string>()
  let duplicateRelations = 0
  for (const relation of extraction.relations) {
    const mapped: ExtractedRelation = {
      ...relation,
      roles: Object.fromEntries(
        Object.entries(relation.roles).map(([role, target]) => [
          role,
          'value' in target ? { value: mapValue(target.value) } : (mapRef(target) ?? target),
        ]),
      ),
      properties: relation.properties.map((property) => ({
        ...property,
        value: mapValue(property.value),
      })),
      ...(relation.assertedBy
        ? { assertedBy: mapRef(relation.assertedBy) ?? relation.assertedBy }
        : {}),
      ...(relation.context ? { context: mapRef(relation.context) ?? relation.context } : {}),
    }
    const key = relationKey(mapped)
    if (relationKeys.has(key)) {
      duplicateRelations += 1
      continue
    }
    relationKeys.add(key)
    relations.push(mapped)
  }

  return {
    extraction: { ...extraction, entities: mergedEntities, claims, relations },
    duplicateEntities,
    duplicateClaims,
    duplicateRelations,
  }
}
