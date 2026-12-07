import {
  commitmentsSummary,
  financialSummary,
  objectLabels,
  type ServiceContext,
  tasksSummary,
} from '@datum/application'
import { todayIsoDate } from '@datum/contracts'
import { type CatalogDefinition, type CatalogSnapshot, loadCatalog } from '@datum/database'
import { foldLabel } from '@datum/kernel'
import { sql } from 'kysely'

export interface ExtractionContext {
  catalogText: string
  candidateText: string
  operationalText: string
  now: string
  today: string
  timezone: string
  locale: string
  baseCurrency: string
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
  const relationTypes = selected.filter((entry) => entry.kind === 'relation_type')
  const properties = selected.filter((entry) => entry.kind === 'property')

  const aliases = (entry: CatalogDefinition): string =>
    entry.aliases.length ? ` aliases=[${entry.aliases.join('|')}]` : ''

  lines.push('ENTITY TYPES')
  for (const entry of entityTypes) {
    const body = entry.body as { parents?: string[]; abstract?: boolean }
    const suffix = body.abstract ? ' [abstract]' : ''
    const parents = body.parents?.length ? ` parents=${body.parents.join(',')}` : ''
    lines.push(
      `- ${entry.key} | ${entry.label}${suffix}: ${entry.description}${parents}${aliases(entry)}`,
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
      properties?: Record<string, unknown>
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
      }${body.symmetric ? ' symmetric' : ''}${aliases(entry)}`,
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

async function candidateText(context: ServiceContext, text: string): Promise<string> {
  const folded = foldLabel(text)
  const rows = await sql<{
    entity_id: string
    label: string
    type_keys: string[] | null
  }>`
    SELECT a.entity_id, a.label,
           (SELECT array_agg(d.key ORDER BY d.key)
              FROM propositions p
              JOIN assertions ass ON ass.current_proposition_id = p.id
              JOIN assertion_revisions ar ON ar.assertion_id = ass.id AND ar.revision = ass.current_revision
              JOIN definitions d ON d.id = p.definition_id
             WHERE p.kind='classification' AND p.subject_id = a.entity_id
               AND ar.status='accepted' AND ar.polarity='positive') AS type_keys
      FROM identity_aliases a
     WHERE NOT EXISTS (
       SELECT 1 FROM identity_mappings m
        WHERE m.from_entity_id = a.entity_id AND m.reverted_at IS NULL
     )
  `.execute(context.db)
  const seen = new Map<string, { label: string; types: string[]; score: number }>()
  for (const row of rows.rows) {
    const label = foldLabel(row.label)
    if (label.length < 2) continue
    let score = 0
    if (folded.includes(label)) score = label.length + 20
    else {
      for (const token of label.split(/\s+/)) {
        if (token.length >= 3 && folded.includes(token)) score += token.length
      }
    }
    if (score === 0) continue
    const existing = seen.get(row.entity_id)
    if (!existing || score > existing.score) {
      seen.set(row.entity_id, {
        label: row.label,
        types: row.type_keys ?? [],
        score,
      })
    }
  }
  const candidates = [...seen.entries()]
    .sort((a, b) => b[1].score - a[1].score || a[1].label.localeCompare(b[1].label))
    .slice(0, 30)
  if (!candidates.length) return 'No existing identities were mentioned.'
  return candidates
    .map(
      ([id, candidate]) =>
        `- existing ${id} | ${candidate.label} | types=${candidate.types.join(',') || 'unclassified'}`,
    )
    .join('\n')
}

async function operationalText(context: ServiceContext): Promise<string> {
  const [finance, commitments, tasks, ownerLabel] = await Promise.all([
    financialSummary(context),
    commitmentsSummary(context),
    tasksSummary(context),
    objectLabels(context.db, [context.ownerEntityId]),
  ])
  const lines: string[] = []
  lines.push(
    `Owner identity: ${context.ownerEntityId} | ${ownerLabel.get(context.ownerEntityId) ?? 'Owner'}`,
  )
  const openObligations = finance.rows.filter((row) => row.status !== 'paid').slice(0, 10)
  lines.push('Open financial obligations:')
  if (openObligations.length === 0) lines.push('- none recorded')
  for (const row of openObligations) {
    lines.push(
      `- existing ${row.obligationId} | ${row.creditor.label} | ${row.principal ?? 'unknown'} ${row.currency} | due ${row.dueDate ?? 'unknown'} | ${row.status}`,
    )
  }
  const openCommitments = commitments.rows.filter((row) => row.status === 'open').slice(0, 10)
  lines.push('Open commitments:')
  if (openCommitments.length === 0) lines.push('- none recorded')
  for (const row of openCommitments) {
    lines.push(
      `- existing ${row.commitmentId} | ${row.action ?? 'unknown action'} | to ${row.beneficiary.label} | due ${row.dueDate ?? 'unknown'}`,
    )
  }
  const openTasks = tasks.rows.filter((row) => row.status === 'open').slice(0, 10)
  lines.push('Open tasks:')
  if (openTasks.length === 0) lines.push('- none recorded')
  for (const row of openTasks) {
    lines.push(
      `- existing ${row.taskId} | ${row.action ?? row.label} | due ${row.dueDate ?? 'unknown'}`,
    )
  }
  return lines.join('\n')
}

export async function buildExtractionContext(
  context: ServiceContext,
  text: string,
): Promise<ExtractionContext> {
  const catalog = await loadCatalog(context.db)
  const now = new Date()
  return {
    catalogText: formatCatalog(catalog, text),
    candidateText: await candidateText(context, text),
    operationalText: await operationalText(context),
    now: now.toISOString(),
    today: todayIsoDate(context.timezone, now),
    timezone: context.timezone,
    locale: context.locale,
    baseCurrency: context.baseCurrency,
    ownerId: context.ownerEntityId,
    ownerLabel:
      (await objectLabels(context.db, [context.ownerEntityId])).get(context.ownerEntityId) ??
      'Owner',
  }
}
