import { type OwnerDossier, type OwnerDossierCounts, valueSchema } from '@datum/contracts'
import { loadCatalog } from '@datum/database'
import { formatValue } from '@datum/kernel'
import { sql } from 'kysely'
import type { ServiceContext } from './context'
import { currentRelationExistence } from './queries'

const DOSSIER_CHARACTER_LIMIT = 80_000
const ENTITY_LIMIT = 500
const CLAIM_LIMIT = 2_000
const RELATION_LIMIT = 800
const SOURCE_LIMIT = 40
const FOUNDATION_LIMIT = 3

interface DossierEntity {
  id: string
  label: string
  aliases: string[]
  typeKeys: string[]
}

interface DossierClaim {
  subjectLabel: string
  propertyKey: string
  propertyLabel: string
  value: unknown
  basis: string
  modality: string
  polarity: string
  validityKind: string
  validFrom: unknown
  validTo: unknown
}

interface DossierRelation {
  definitionKey: string
  definitionLabel: string
  roles: Array<{ role: string; label: string }>
  basis: string
  modality: string
  polarity: string
  validityKind: string
  validFrom: unknown
  validTo: unknown
}

function parsePayload(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value) as unknown
  } catch {
    return value
  }
}

function textValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function displayValue(value: unknown, locale: string): string {
  const parsed = valueSchema.safeParse(value)
  return parsed.success ? formatValue(parsed.data, { locale }) : textValue(value)
}

function dateRange(row: { validFrom: unknown; validTo: unknown; validityKind: string }): string {
  if (row.validityKind === 'atemporal') return 'atemporal'
  const from = row.validFrom ? String(row.validFrom).slice(0, 10) : null
  const to = row.validTo ? String(row.validTo).slice(0, 10) : null
  if (!from && !to) return 'unknown time'
  return [from ?? 'unknown', to ?? 'open'].join(' to ')
}

function typeGroup(typeKeys: readonly string[]): string {
  if (typeKeys.some((key) => key.includes('person'))) return 'People'
  if (typeKeys.some((key) => key.includes('organization'))) return 'Organizations'
  if (typeKeys.some((key) => key.includes('project'))) return 'Projects'
  if (typeKeys.some((key) => key.includes('place'))) return 'Places'
  if (typeKeys.some((key) => key.includes('event') || key.includes('meeting'))) return 'Events'
  if (typeKeys.some((key) => key.includes('task') || key.includes('idea'))) return 'Work and ideas'
  return 'Other'
}

function truncateAtLine(text: string, limit: number): string {
  if (text.length <= limit) return text
  const cut = text.lastIndexOf('\n', limit)
  return `${text.slice(0, cut > 0 ? cut : limit).trimEnd()}\n\n_Context truncated at ${limit.toLocaleString()} characters._`
}

export async function buildOwnerDossier(context: ServiceContext): Promise<OwnerDossier> {
  const catalog = await loadCatalog(context.db)
  const ownerRows = await sql<{ label: string }>`
    SELECT label FROM v_object_label WHERE id = ${context.ownerEntityId}
  `.execute(context.db)
  const ownerLabel = ownerRows.rows[0]?.label ?? 'Owner'

  const entityRows = await sql<{
    id: string
    label: string
    aliases: string[]
    type_keys: string[]
  }>`
    SELECT e.id, vol.label,
           ARRAY(SELECT DISTINCT a.label FROM identity_aliases a WHERE a.entity_id = e.id ORDER BY a.label) AS aliases,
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
     ORDER BY lower(vol.label)
     LIMIT ${ENTITY_LIMIT}
  `.execute(context.db)
  const entities: DossierEntity[] = entityRows.rows.map((row) => ({
    id: row.id,
    label: row.label,
    aliases: row.aliases,
    typeKeys: row.type_keys,
  }))

  const claimRows = await sql<{
    subject_label: string
    property_key: string
    property_label: string
    payload: unknown
    basis: string
    modality: string
    polarity: string
    validity_kind: string
    valid_from: unknown
    valid_to: unknown
  }>`
    SELECT vol.label AS subject_label, d.key AS property_key, dr.label AS property_label,
           v.payload, ar.basis, ar.modality, ar.polarity,
           ar.validity_kind, ar.valid_from, ar.valid_to
      FROM propositions p
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN definitions d ON d.id = p.definition_id
      JOIN definition_revisions dr ON dr.definition_id = d.id AND dr.revision = d.current_revision
      JOIN values v ON v.id = p.value_id
      JOIN v_object_label vol ON vol.id = p.subject_id
     WHERE p.kind = 'property'
       AND ar.status = 'accepted' AND ar.polarity = 'positive'
     ORDER BY lower(vol.label), d.key
     LIMIT ${CLAIM_LIMIT}
  `.execute(context.db)
  const claims: DossierClaim[] = claimRows.rows.map((row) => ({
    subjectLabel: row.subject_label,
    propertyKey: row.property_key,
    propertyLabel: row.property_label,
    value: parsePayload(row.payload),
    basis: row.basis,
    modality: row.modality,
    polarity: row.polarity,
    validityKind: row.validity_kind,
    validFrom: row.valid_from,
    validTo: row.valid_to,
  }))

  const existence = await currentRelationExistence(context.db, {
    statuses: ['accepted'],
    modalities: ['actual', 'possible', 'intended', 'desired', 'hypothetical', 'normative'],
  })
  const relationMap = new Map<string, (typeof existence)[number]>()
  for (const relation of existence) {
    if (!relationMap.has(relation.relationId)) relationMap.set(relation.relationId, relation)
  }
  const relationIds = [...relationMap.values()].slice(0, RELATION_LIMIT)
  const participantRows = relationIds.length
    ? await sql<{ revision_id: string; role_key: string; label: string }>`
        SELECT rp.relation_revision_id AS revision_id, rp.role_key, vol.label
          FROM relation_participants rp
          JOIN v_object_label vol ON vol.id = rp.object_id
         WHERE rp.relation_revision_id IN (${sql.join(
           relationIds.map((relation) => sql`${relation.revisionId}::uuid`),
           sql`, `,
         )})
         ORDER BY rp.role_key
      `.execute(context.db)
    : { rows: [] }
  const participants = new Map<string, Array<{ role: string; label: string }>>()
  for (const row of participantRows.rows) {
    const list = participants.get(row.revision_id) ?? []
    list.push({ role: row.role_key, label: row.label })
    participants.set(row.revision_id, list)
  }
  const relations: DossierRelation[] = relationIds.map((relation) => ({
    definitionKey: relation.definitionKey,
    definitionLabel: catalog.byKey.get(relation.definitionKey)?.label ?? relation.definitionKey,
    roles: participants.get(relation.revisionId) ?? [],
    basis: relation.basis,
    modality: relation.modality,
    polarity: relation.polarity,
    validityKind: relation.validity.kind,
    validFrom: relation.validity.from?.value ?? null,
    validTo: relation.validity.to?.value ?? null,
  }))

  const sourceRows = await sql<{
    id: string
    title: string
    created_at: Date
    content_text: string | null
  }>`
    SELECT s.id, s.title, s.created_at, sr.content_text
      FROM sources s
      JOIN source_revisions sr ON sr.source_id = s.id AND sr.revision = s.current_revision
     ORDER BY s.created_at DESC
     LIMIT ${SOURCE_LIMIT}
  `.execute(context.db)

  const foundationRows = await sql<{
    id: string
    title: string
    brief: unknown
    reconciliation: unknown
    completed_at: Date | null
  }>`
    SELECT id, title, brief, reconciliation, completed_at
      FROM ingestion_runs
     WHERE status = 'completed'
     ORDER BY completed_at DESC NULLS LAST
     LIMIT ${FOUNDATION_LIMIT}
  `.execute(context.db)
  const foundationSegments: Array<{ runId: string; lines: string[] }> = []
  for (const run of foundationRows.rows) {
    const segments = await context.db
      .selectFrom('ingestion_segments')
      .select(['ordinal', 'heading', 'summary'])
      .where('run_id', '=', run.id)
      .orderBy('ordinal')
      .execute()
    foundationSegments.push({
      runId: run.id,
      lines: segments
        .filter((segment) => !!segment.summary)
        .map(
          (segment) => `- ${segment.ordinal}. ${segment.heading ?? 'Untitled'}: ${segment.summary}`,
        ),
    })
  }

  const lines: string[] = ['# Owner context for writing', '']
  lines.push(`Generated from accepted Datum knowledge on ${new Date().toISOString()}.`)
  lines.push('')
  lines.push('## Identity')
  lines.push(`- Owner: ${ownerLabel}`)
  const ownerEntity = entities.find((entity) => entity.id === context.ownerEntityId)
  if (ownerEntity?.typeKeys.length) lines.push(`- Types: ${ownerEntity.typeKeys.join(', ')}`)
  if (ownerEntity?.aliases.length) lines.push(`- Names: ${ownerEntity.aliases.join(', ')}`)
  const ownerDescriptions = claims.filter(
    (claim) => claim.subjectLabel === ownerLabel && claim.propertyKey === 'core.description',
  )
  for (const claim of ownerDescriptions) {
    lines.push(`- ${displayValue(claim.value, context.locale)}`)
  }
  lines.push('')

  const grouped = new Map<string, DossierEntity[]>()
  for (const entity of entities) {
    if (entity.id === context.ownerEntityId) continue
    const group = typeGroup(entity.typeKeys)
    const list = grouped.get(group) ?? []
    list.push(entity)
    grouped.set(group, list)
  }
  for (const group of [
    'People',
    'Organizations',
    'Projects',
    'Places',
    'Events',
    'Work and ideas',
    'Other',
  ]) {
    const list = grouped.get(group)
    if (!list?.length) continue
    lines.push(`## ${group}`)
    for (const entity of list.slice(0, 120)) {
      const aliases = entity.aliases.length ? ` (also ${entity.aliases.join(', ')})` : ''
      const types = entity.typeKeys.length ? ` [${entity.typeKeys.join(', ')}]` : ''
      lines.push(`- ${entity.label}${aliases}${types}`)
    }
    lines.push('')
  }

  lines.push('## Relations')
  for (const relation of relations.slice(0, 300)) {
    const roles = relation.roles.map((role) => `${role.role}: ${role.label}`).join('; ')
    lines.push(
      `- ${relation.definitionLabel}${roles ? ` — ${roles}` : ''} (${relation.basis}, ${relation.modality}, ${dateRange(relation)})`,
    )
  }
  lines.push('')

  lines.push('## Facts')
  for (const claim of claims.slice(0, 500)) {
    lines.push(
      `- ${claim.subjectLabel} · ${claim.propertyLabel}: ${displayValue(claim.value, context.locale)} (${claim.basis}, ${claim.modality}, ${dateRange(claim)})`,
    )
  }
  lines.push('')

  lines.push('## Recent sources')
  for (const source of sourceRows.rows) {
    const excerpt = (source.content_text ?? '').replace(/\s+/g, ' ').trim().slice(0, 500)
    lines.push(
      `- ${source.title} (${source.created_at.toISOString().slice(0, 10)})${excerpt ? `: ${excerpt}` : ''}`,
    )
  }
  lines.push('')

  if (foundationRows.rows.length) {
    lines.push('## Foundation narratives')
    for (const [index, run] of foundationRows.rows.entries()) {
      const brief = parsePayload(run.brief) as {
        overview?: string
        themes?: string[]
        recurringPeople?: string[]
        cautions?: string[]
      } | null
      lines.push(`### ${run.title}`)
      if (brief?.overview) lines.push(brief.overview)
      if (brief?.themes?.length) lines.push(`Themes: ${brief.themes.join(', ')}`)
      if (brief?.recurringPeople?.length) lines.push(`People: ${brief.recurringPeople.join(', ')}`)
      if (brief?.cautions?.length) lines.push(`Cautions: ${brief.cautions.join('; ')}`)
      const reconciliation = parsePayload(run.reconciliation) as {
        synthesis?: { summary?: string } | null
      } | null
      if (reconciliation?.synthesis?.summary) {
        lines.push(`Whole-document synthesis: ${reconciliation.synthesis.summary}`)
      }
      const segments = foundationSegments[index]?.lines ?? []
      if (segments.length) lines.push('Reading sections:', ...segments.slice(0, 40))
      lines.push('')
    }
  }

  const counts: OwnerDossierCounts = {
    entities: entities.length,
    relations: relations.length,
    claims: claims.length,
    sources: sourceRows.rows.length,
    foundations: foundationRows.rows.length,
  }
  return {
    generatedAt: new Date().toISOString(),
    markdown: truncateAtLine(lines.join('\n').trim(), DOSSIER_CHARACTER_LIMIT),
    counts,
  }
}
