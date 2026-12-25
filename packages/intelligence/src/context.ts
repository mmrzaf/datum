import { objectLabels, openItems, type ServiceContext } from '@datum/application'
import { todayIsoDate } from '@datum/contracts'
import { type CatalogDefinition, type CatalogSnapshot, loadCatalog } from '@datum/database'
import { foldLabel } from '@datum/kernel'
import { sql } from 'kysely'
import type { AiProvider } from './provider'
import { findCandidates } from './resolve/candidates'
import { type EntityProfile, formatProfile, loadProfiles } from './resolve/profiles'

/** Open items shown to the reader, the soonest due first. */
const OPEN_ITEMS = 60

export interface ExtractionContext {
  catalogText: string
  candidateText: string
  operationalText: string
  now: string
  today: string
  timezone: string
  locale: string
  baseCurrency: string
  /** What is known about the identities the note may be about, by id. */
  profiles: Map<string, EntityProfile>
  catalog: CatalogSnapshot
  ownerLabel: string
  ownerId: string
}

function relevantCustom(entry: CatalogDefinition, text: string): number {
  const haystack = foldLabel(text)
  const parts = [entry.label, entry.description, entry.key, ...entry.aliases].map(foldLabel)
  let score = 0
  for (const part of parts) {
    if (part.length < 3) continue
    if (haystack.includes(part)) score += Math.min(part.length, 20)
    else {
      for (const token of part.split(/\s+/)) {
        if (token.length >= 4 && haystack.includes(token)) score += 2
      }
    }
  }
  return score
}

/**
 * A reader names people and things. A type that needs a statement or another connection as a
 * participant, such as an assessment of a claim, cannot be filled in from a text.
 */
function fillableFromText(entry: CatalogDefinition, connections: ReadonlySet<string>): boolean {
  const { roles = {} } = entry.body as {
    roles?: Record<string, { accepts?: string[]; acceptsKinds?: string[]; cardinality: string }>
  }
  return Object.values(roles).every(
    (role) =>
      !['one', 'many'].includes(role.cardinality) ||
      ((!role.acceptsKinds?.length || role.acceptsKinds.includes('entity')) &&
        !(role.accepts?.length && role.accepts.every((key) => connections.has(key)))),
  )
}

function requiredOf(properties: Record<string, { optional?: boolean }> = {}): string {
  const keys = Object.keys(properties).filter((key) => properties[key]?.optional === false)
  return keys.length ? ` needs=[${keys.join(', ')}]` : ''
}

function formatCatalog(catalog: CatalogSnapshot, text: string): string {
  const active = catalog.entries.filter(
    (entry) => entry.status === 'active' || entry.status === 'provisional',
  )
  const core = active.filter((entry) => entry.key.startsWith('core.'))
  const custom = active
    .filter((entry) => !entry.key.startsWith('core.'))
    .map((entry) => ({ entry, score: relevantCustom(entry, text) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 30)
    .map((item) => item.entry)
  const selected = [...core, ...custom]
  const lines: string[] = []
  const entityTypes = selected.filter((entry) => entry.kind === 'entity_type')
  const connections = selected.filter((entry) => entry.kind === 'relation_type')
  const connectionKeys = new Set(connections.map((entry) => entry.key))
  const relationTypes = connections.filter((entry) => fillableFromText(entry, connectionKeys))
  const properties = selected.filter((entry) => entry.kind === 'property')

  const aliases = (entry: CatalogDefinition): string =>
    entry.aliases.length ? ` aliases=[${entry.aliases.join('|')}]` : ''

  lines.push('ENTITY TYPES')
  for (const entry of entityTypes) {
    const body = entry.body as {
      parents?: string[]
      abstract?: boolean
      properties?: Record<string, { optional?: boolean }>
    }
    const suffix = body.abstract ? ' [abstract]' : ''
    const parents = body.parents?.length ? ` parents=${body.parents.join(',')}` : ''
    const needs = requiredOf(body.properties)
    lines.push(
      `- ${entry.key} | ${entry.label}${suffix}: ${entry.description}${parents}${needs}${aliases(entry)}`,
    )
  }
  lines.push('')
  lines.push('RELATION TYPES')
  for (const entry of relationTypes) {
    const body = entry.body as {
      roles?: Record<
        string,
        { label: string; accepts?: string[]; acceptsKinds?: string[]; cardinality: string }
      >
      properties?: Record<string, { optional?: boolean }>
      symmetric?: boolean
      temporal?: boolean
    }
    const roles = Object.entries(body.roles ?? {})
      .map(([roleKey, role]) => {
        const target = role.accepts?.length
          ? role.accepts.join('|')
          : role.acceptsKinds?.length
            ? role.acceptsKinds.join('|')
            : 'any'
        return `${roleKey}:${role.label}→${target}(${role.cardinality})`
      })
      .join('; ')
    const propertyKeys = Object.keys(body.properties ?? {})
    lines.push(
      `- ${entry.key} | ${entry.label}: ${entry.description} roles=[${roles}]${
        propertyKeys.length ? ` properties=[${propertyKeys.join(', ')}]` : ''
      }${requiredOf(body.properties)}${body.symmetric ? ' symmetric' : ''}${aliases(entry)}`,
    )
  }
  lines.push('')
  lines.push('PROPERTIES')
  for (const entry of properties) {
    const body = entry.body as {
      valueKinds?: string[]
      cardinality?: string
      appliesTo?: string[]
      allowedValues?: string[]
    }
    lines.push(
      `- ${entry.key} | ${entry.label}: kinds=${(body.valueKinds ?? []).join('|')} cardinality=${body.cardinality ?? 'one'}${
        body.appliesTo?.length ? ` appliesTo=${body.appliesTo.join('|')}` : ''
      }${body.allowedValues?.length ? ` allowed=${body.allowedValues.join('|')}` : ''}${aliases(entry)}`,
    )
  }
  return lines.join('\n')
}

/**
 * What Datum already knows about the identities a note may be about: those it names, and those
 * it describes without naming. Each comes with its current connections, so the reader can link a
 * mention to the right one and say when a connection has ended or was wrong.
 */
/** Events shown because someone the note is about took part in them. */
const EVENTS_WITH = 4

/**
 * What happened lately with those the note is about. "It was Monday that she fell" speaks of a
 * fall in no word the fall is known by.
 */
async function latelyWith(context: ServiceContext, ids: readonly string[]): Promise<string[]> {
  if (!ids.length) return []
  const rows = await sql<{ id: string }>`
    SELECT event.object_id AS id
      FROM relation_participants event
      JOIN relation_participants someone ON someone.relation_revision_id = event.relation_revision_id
      JOIN relation_revisions rr ON rr.id = event.relation_revision_id
      JOIN relations r ON r.id = rr.relation_id AND r.current_revision = rr.revision
      JOIN definitions d ON d.id = r.definition_id
     WHERE d.key = 'core.participation' AND event.role_key = 'event'
       AND event.object_id IS NOT NULL
       AND someone.object_id = ANY(${sql`${[...ids]}::uuid[]`})
       AND NOT (event.object_id = ANY(${sql`${[...ids]}::uuid[]`}))
     GROUP BY event.object_id
     ORDER BY max(r.created_at) DESC, event.object_id
     LIMIT ${EVENTS_WITH}
  `.execute(context.db)
  return rows.rows.map((row) => row.id)
}

async function candidatesFor(
  context: ServiceContext,
  provider: AiProvider | null,
  text: string,
): Promise<{ text: string; profiles: Map<string, EntityProfile> }> {
  const candidates = (await findCandidates(context, provider, text)).map(({ id }) => id)
  const ids = [...candidates, ...(await latelyWith(context, candidates))]
  const profiles = await loadProfiles(context.db, ids)
  const lines = ids.flatMap((id) => {
    const profile = profiles.get(id)
    return profile ? [formatProfile(profile, context.ownerEntityId)] : []
  })
  return { text: lines.join('\n') || 'No existing identities were found for this note.', profiles }
}

/** What is still to be done or paid, with the ids a note may say something has become of. */
async function operationalText(context: ServiceContext): Promise<string> {
  const items = [...(await openItems(context)).values()]
    .sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999'))
    .slice(0, OPEN_ITEMS)
  if (!items.length) return 'Nothing is open.'
  return items
    .map(
      (item) =>
        `- ${item.kind} ${item.id} | ${item.label} | ${item.dueDate ? `due ${item.dueDate}` : 'no due date'}`,
    )
    .join('\n')
}

export async function buildExtractionContext(
  context: ServiceContext,
  provider: AiProvider | null,
  text: string,
  /**
   * When and where the note was written, if it was not just now: a relative date in it is read
   * against that moment.
   */
  written: { recordedAt?: unknown; timezone?: unknown } = {},
  /** What was said just before it, which may name who the note only calls "he". */
  around = '',
): Promise<ExtractionContext> {
  const catalog = await loadCatalog(context.db)
  const recorded =
    typeof written.recordedAt === 'string' ? new Date(written.recordedAt) : new Date(Number.NaN)
  const now = Number.isNaN(recorded.getTime()) ? new Date() : recorded
  const timezone =
    typeof written.timezone === 'string' && !Number.isNaN(recorded.getTime())
      ? written.timezone
      : context.timezone
  const known = await candidatesFor(context, provider, around ? `${text}\n${around}` : text)
  return {
    catalogText: formatCatalog(catalog, text),
    candidateText: known.text,
    profiles: known.profiles,
    catalog,
    operationalText: await operationalText(context),
    now: now.toISOString(),
    today: todayIsoDate(timezone, now),
    timezone,
    locale: context.locale,
    baseCurrency: context.baseCurrency,
    ownerId: context.ownerEntityId,
    ownerLabel:
      (await objectLabels(context.db, [context.ownerEntityId])).get(context.ownerEntityId) ??
      'Owner',
  }
}
