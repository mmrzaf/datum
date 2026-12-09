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
import type { AiProvider } from './provider'
import { findCandidates } from './resolve/candidates'
import { formatProfile, loadProfiles } from './resolve/profiles'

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

/**
 * What Datum already knows about the identities a note may be about: those it names, and those
 * it describes without naming. Each comes with its current connections, so the reader can link a
 * mention to the right one and say when a connection has ended or was wrong.
 */
async function candidateText(
  context: ServiceContext,
  provider: AiProvider | null,
  text: string,
): Promise<string> {
  const candidates = await findCandidates(context, provider, text)
  if (!candidates.length) return 'No existing identities were found for this note.'
  const profiles = await loadProfiles(
    context.db,
    candidates.map((candidate) => candidate.id),
  )
  return candidates
    .flatMap((candidate) => {
      const profile = profiles.get(candidate.id)
      return profile ? [formatProfile(profile, context.ownerEntityId)] : []
    })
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
  provider: AiProvider | null,
  text: string,
  /**
   * When and where the note was written, if it was not just now: a relative date in it is read
   * against that moment.
   */
  written: { recordedAt?: unknown; timezone?: unknown } = {},
): Promise<ExtractionContext> {
  const catalog = await loadCatalog(context.db)
  const recorded =
    typeof written.recordedAt === 'string' ? new Date(written.recordedAt) : new Date(Number.NaN)
  const now = Number.isNaN(recorded.getTime()) ? new Date() : recorded
  const timezone =
    typeof written.timezone === 'string' && !Number.isNaN(recorded.getTime())
      ? written.timezone
      : context.timezone
  return {
    catalogText: formatCatalog(catalog, text),
    candidateText: await candidateText(context, provider, text),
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
