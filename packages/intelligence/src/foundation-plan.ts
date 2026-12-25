import { createHash } from 'node:crypto'
import {
  canonicalJson,
  type ExtractedClaim,
  type ExtractedEntity,
  type ExtractedRelation,
  type ExtractedUpdate,
  type ExtractionRef,
  type ExtractionResult,
  type ExtractionValue,
} from '@datum/contracts'
import { z } from 'zod'

export interface FoundationSettings {
  segmentCharacters: number
  maxSegments: number
  reviewOnly: boolean
  /** The run was bootstrapped from an owner-supplied canonical entity roster. */
  roster: boolean
}

export const DEFAULT_FOUNDATION_SETTINGS: FoundationSettings = {
  segmentCharacters: 6_500,
  maxSegments: 240,
  reviewOnly: false,
  roster: false,
}

export interface FoundationSegmentPlan {
  ordinal: number
  start: number
  end: number
  heading: string | null
  characters: number
  contentHash: string
}

export interface FoundationPlan {
  characters: number
  segments: FoundationSegmentPlan[]
  outline: string
}

interface Paragraph {
  start: number
  end: number
  heading: boolean
}

function segmentError(message: string): Error {
  const error = new Error(message)
  Object.assign(error, { code: 'FOUNDATION_INPUT_TOO_LARGE' })
  return error
}

function hash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function headingOf(text: string): boolean {
  const firstLine = text.trim().split(/\r?\n/, 1)[0]?.trim() ?? ''
  if (!firstLine) return false
  if (/^#{1,6}\s+\S/.test(firstLine)) return true
  if (firstLine.length <= 90 && /[:：]$/.test(firstLine)) return true
  const words = firstLine.split(/\s+/)
  return (
    words.length <= 9 &&
    firstLine.length <= 90 &&
    /^[A-Z0-9][A-Z0-9 '’&/+.-]*$/.test(firstLine) &&
    /[A-Z]/.test(firstLine)
  )
}

function headingLevel(text: string): number | null {
  const firstLine = text.trim().split(/\r?\n/, 1)[0]?.trim() ?? ''
  const match = /^(#{1,6})\s+\S/.exec(firstLine)
  return match?.[1] ? match[1].length : null
}

function headingLabel(text: string): string {
  return (
    text
      .trim()
      .split(/\r?\n/, 1)[0]
      ?.replace(/^#{1,6}\s+/, '')
      .trim()
      .slice(0, 120) ?? ''
  )
}

function paragraphsOf(points: readonly string[]): Paragraph[] {
  const paragraphs: Paragraph[] = []
  let start = 0
  let index = 0
  const push = (end: number) => {
    if (end <= start) return
    const text = points.slice(start, end).join('')
    if (text.trim()) paragraphs.push({ start, end, heading: headingOf(text) })
    start = end
  }
  while (index < points.length) {
    if (points[index] === '\n') {
      let probe = index + 1
      while (probe < points.length && /[ \t\r]/.test(points[probe] ?? '')) probe += 1
      if (points[probe] === '\n') {
        push(index)
        probe += 1
        while (probe < points.length && /[\n \t\r]/.test(points[probe] ?? '')) probe += 1
        start = probe
        index = probe
        continue
      }
    }
    index += 1
  }
  push(points.length)
  return paragraphs
}

/** Split a very long paragraph at whitespace, never in the middle of a word. */
function splitLongRange(
  points: readonly string[],
  start: number,
  end: number,
  target: number,
): Array<{ start: number; end: number }> {
  const chunks: Array<{ start: number; end: number }> = []
  let cursor = start
  while (cursor < end) {
    if (end - cursor <= target) {
      chunks.push({ start: cursor, end })
      break
    }
    const tentative = cursor + target
    let cut = tentative
    const floor = cursor + Math.floor(target * 0.55)
    while (cut > floor && !/\s/.test(points[cut] ?? '')) cut -= 1
    if (cut <= floor) cut = tentative
    while (cut < end && !/\s/.test(points[cut] ?? '')) cut += 1
    if (cut <= cursor) cut = Math.min(end, cursor + target)
    chunks.push({ start: cursor, end: cut })
    cursor = cut
    while (cursor < end && /\s/.test(points[cursor] ?? '')) cursor += 1
  }
  return chunks
}

/**
 * Structural, sentence-safe segmentation. A repeated Markdown heading level
 * defines a section, and every section starts a new reading unit. Within a
 * section, paragraphs are packed to the configured target and long paragraphs
 * are split at whitespace. Documents without repeated headings split by size.
 */
export function planFoundationSegments(
  text: string,
  options: Partial<Pick<FoundationSettings, 'segmentCharacters' | 'maxSegments'>> = {},
): FoundationPlan {
  const target = Math.max(
    1_500,
    Math.min(
      12_000,
      Math.round(options.segmentCharacters ?? DEFAULT_FOUNDATION_SETTINGS.segmentCharacters),
    ),
  )
  const maxSegments = Math.max(8, options.maxSegments ?? DEFAULT_FOUNDATION_SETTINGS.maxSegments)
  const points = Array.from(text)
  if (!text.trim()) throw segmentError('The narrative is empty')
  const paragraphs = paragraphsOf(points)
  if (!paragraphs.length) throw segmentError('The narrative has no readable text')

  const headingLevels = new Map<number, number>()
  for (const paragraph of paragraphs) {
    if (!paragraph.heading) continue
    const level = headingLevel(points.slice(paragraph.start, paragraph.end).join(''))
    if (level === null) continue
    headingLevels.set(level, (headingLevels.get(level) ?? 0) + 1)
  }
  const sectionLevel =
    [...headingLevels.entries()]
      .filter(([, count]) => count > 1)
      .sort(([left], [right]) => left - right)[0]?.[0] ?? null

  const segments: FoundationSegmentPlan[] = []
  let pending: Paragraph[] = []
  let pendingLength = 0
  let sectionHeading: string | null = null
  let hasSection = false

  const flush = () => {
    if (!pending.length) return
    const first = pending[0]
    const last = pending[pending.length - 1]
    if (!first || !last) return
    const start = first.start
    const end = last.end
    const body = points.slice(start, end).join('')
    segments.push({
      ordinal: segments.length + 1,
      start,
      end,
      heading: sectionHeading,
      characters: end - start,
      contentHash: hash(body),
    })
    pending = []
    pendingLength = 0
  }

  for (const paragraph of paragraphs) {
    const length = paragraph.end - paragraph.start
    const level = paragraph.heading
      ? headingLevel(points.slice(paragraph.start, paragraph.end).join(''))
      : null
    if (sectionLevel !== null && level === sectionLevel) {
      if (hasSection) flush()
      sectionHeading = headingLabel(points.slice(paragraph.start, paragraph.end).join(''))
      hasSection = true
    }
    if (length > target) {
      flush()
      for (const range of splitLongRange(points, paragraph.start, paragraph.end, target)) {
        pending = [{ start: range.start, end: range.end, heading: false }]
        pendingLength = range.end - range.start
        flush()
      }
      continue
    }
    if (pendingLength > 0 && pendingLength + length > target) flush()
    pending.push(paragraph)
    pendingLength += length
  }
  flush()

  if (segments.length > maxSegments) {
    throw segmentError(
      `This narrative needs ${segments.length} readings, above the current limit of ${maxSegments}. Split it into two related narratives so each can be checked carefully.`,
    )
  }

  return {
    characters: points.length,
    segments,
    outline: narrativeOutline(text, segments),
  }
}

function slice(points: readonly string[], start: number, end: number): string {
  return points.slice(start, end).join('')
}

/**
 * A bounded document-level view. It carries the shape of the whole narrative
 * without sending the complete text to every segment.
 */
export function narrativeOutline(
  text: string,
  segments: readonly FoundationSegmentPlan[],
  maxCharacters = 12_000,
): string {
  const points = Array.from(text)
  const lines: string[] = []
  lines.push(`Characters: ${points.length.toLocaleString('en')}`)
  lines.push(`Reading units: ${segments.length}`)
  const headings: string[] = []
  for (const segment of segments) {
    if (segment.heading && headings[headings.length - 1] !== segment.heading) {
      headings.push(segment.heading)
    }
  }
  if (headings.length) lines.push(`Sections: ${headings.slice(0, 60).join(' · ')}`)
  const sampleEvery = Math.max(1, Math.ceil(segments.length / 18))
  for (let index = 0; index < segments.length; index += sampleEvery) {
    const segment = segments[index]
    if (!segment) continue
    const body = slice(points, segment.start, segment.end).replace(/\s+/g, ' ').trim()
    const opening = body.slice(0, 260)
    const closing = body.length > 320 ? body.slice(-120) : ''
    lines.push(
      `[${segment.ordinal}/${segments.length}]${segment.heading ? ` ${segment.heading}` : ''}\n  ${opening}${closing ? ` … ${closing}` : ''}`,
    )
  }
  if (segments.length > 24) {
    const final = segments[segments.length - 1]
    if (final) {
      lines.push(
        `[${final.ordinal}/${segments.length}] ending: ${slice(points, final.start, final.end)
          .replace(/\s+/g, ' ')
          .slice(-320)}`,
      )
    }
  }
  return lines.join('\n').slice(0, maxCharacters)
}

export const foundationBriefSchema = z.object({
  overview: z.string().trim().max(6_000).default(''),
  eras: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(160),
        from: z.string().max(20).nullable().optional(),
        to: z.string().max(20).nullable().optional(),
        summary: z.string().trim().max(1_500).default(''),
      }),
    )
    .max(16)
    .default([]),
  recurringPeople: z.array(z.string().trim().min(1).max(200)).max(60).default([]),
  themes: z.array(z.string().trim().min(1).max(200)).max(40).default([]),
  cautions: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
})

export type FoundationBriefModel = z.infer<typeof foundationBriefSchema>

export interface FoundationBriefView {
  overview: string
  eras: Array<{ label: string; from: string | null; to: string | null; summary: string }>
  recurringPeople: string[]
  themes: string[]
  cautions: string[]
  source: 'model' | 'structure'
  sections: Array<{ ordinal: number; heading: string | null; characters: number }>
}

export function structureBrief(
  title: string,
  plan: FoundationPlan,
  overview = '',
): FoundationBriefView {
  const headings = [
    ...new Set(
      plan.segments.map((segment) => segment.heading).filter((item): item is string => !!item),
    ),
  ]
  return {
    overview:
      overview ||
      (headings.length
        ? `${title} is organised around ${headings.slice(0, 6).join(', ')}.`
        : `${title} is one continuous narrative.`),
    eras: [],
    recurringPeople: [],
    themes: headings.slice(0, 8),
    cautions:
      plan.segments.length > 20
        ? [
            'This is a long narrative; read the section ledger rather than assuming uniform certainty.',
          ]
        : [],
    source: 'structure',
    sections: plan.segments.map((segment) => ({
      ordinal: segment.ordinal,
      heading: segment.heading,
      characters: segment.characters,
    })),
  }
}

export function foundationBriefPrompt(
  title: string,
  outline: string,
): {
  system: string
  user: string
} {
  return {
    system: `You are preparing a reading brief for Datum, a private personal information system.
The owner has supplied one long narrative about their life or an area of it. The brief will be shown
to every later segment reader as background, so it must be compact, factual and honest about gaps.

Return exactly one JSON object:
{"overview": string, "eras": [{"label": string, "from": string|null, "to": string|null, "summary": string}],
 "recurringPeople": [string], "themes": [string], "cautions": [string]}

Rules:
- Use only the supplied outline. Do not invent events, dates, relationships or certainty.
- An era may be approximate. Keep a year as a year; never turn it into an exact day.
- recurringPeople are names or descriptions that visibly recur; do not guess identities.
- cautions note contradictions, missing chronology, ambiguous names or information that should not
  be treated as current.`,
    user: `NARRATIVE TITLE
${title}

BOUNDED OUTLINE
${outline}`,
  }
}

function claimIdentityKey(claim: ExtractedClaim): string {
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

function relationIdentityKey(relation: ExtractedRelation): string {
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

export function mergeFoundationExtractions(
  input: ReadonlyArray<{ ordinal: number; extraction: ExtractionResult }>,
): {
  extraction: ExtractionResult
  duplicateEntities: number
  duplicateClaims: number
  duplicateRelations: number
} {
  const entities = new Map<string, ExtractedEntity>()
  const entityByExistingId = new Map<string, string>()
  const entityAliases = new Map<string, string>()
  const claims: ExtractedClaim[] = []
  const relations: ExtractedRelation[] = []
  const claimKeys = new Set<string>()
  const relationKeys = new Set<string>()
  const unresolved = new Map<string, ExtractionResult['unresolved'][number]>()
  const definitions = new Map<string, ExtractionResult['suggestedDefinitions'][number]>()
  const warnings = new Set<string>()
  const updates = new Map<string, ExtractedUpdate>()
  const summaries: string[] = []
  let duplicateEntities = 0
  let duplicateClaims = 0
  let duplicateRelations = 0

  for (const item of input) {
    const prefixed = prefixExtraction(item.extraction, item.ordinal)
    if (prefixed.summary) summaries.push(prefixed.summary)
    for (const entity of prefixed.entities) {
      if (entity.existingId) {
        const previous = entityByExistingId.get(entity.existingId)
        if (previous) {
          const target = entities.get(previous)
          if (target) {
            target.types = [...new Set([...target.types, ...entity.types])]
            target.aliases = [...new Set([...(target.aliases ?? []), ...(entity.aliases ?? [])])]
            target.description = target.description ?? entity.description
          }
          entityAliases.set(entity.tempId, previous)
          duplicateEntities += 1
          continue
        }
        entityByExistingId.set(entity.existingId, entity.tempId)
      }
      entities.set(entity.tempId, entity)
    }
    const remapRef = (value: ExtractionRef): ExtractionRef =>
      value.kind === 'temp' && entityAliases.has(value.id)
        ? { kind: 'temp', id: entityAliases.get(value.id) as string }
        : value
    const remapValue = (value: ExtractionValue): ExtractionValue =>
      value.kind === 'tempReference' && entityAliases.has(value.id)
        ? { kind: 'tempReference', id: entityAliases.get(value.id) as string }
        : value
    for (const original of prefixed.claims) {
      const claim: ExtractedClaim = {
        ...original,
        subject: remapRef(original.subject),
        value: remapValue(original.value),
        ...(original.assertedBy ? { assertedBy: remapRef(original.assertedBy) } : {}),
        ...(original.context ? { context: remapRef(original.context) } : {}),
      }
      const key = canonicalJson({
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
      if (claimKeys.has(key)) {
        duplicateClaims += 1
        continue
      }
      claimKeys.add(key)
      claims.push(claim)
    }
    for (const original of prefixed.relations) {
      const relation: ExtractedRelation = {
        ...original,
        roles: Object.fromEntries(
          Object.entries(original.roles).map(([role, target]) => [
            role,
            'value' in target ? { value: remapValue(target.value) } : remapRef(target),
          ]),
        ),
        properties: original.properties.map((property) => ({
          ...property,
          value: remapValue(property.value),
        })),
        ...(original.assertedBy ? { assertedBy: remapRef(original.assertedBy) } : {}),
        ...(original.context ? { context: remapRef(original.context) } : {}),
      }
      const key = canonicalJson({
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
      if (relationKeys.has(key)) {
        duplicateRelations += 1
        continue
      }
      relationKeys.add(key)
      relations.push(relation)
    }
    for (const update of prefixed.updates) updates.set(updateKey(update), update)
    for (const mention of prefixed.unresolved) {
      unresolved.set(`${mention.mention}\u0000${mention.reason}`, mention)
    }
    for (const definition of prefixed.suggestedDefinitions)
      definitions.set(definition.key, definition)
    for (const warning of prefixed.warnings) warnings.add(warning)
  }

  return {
    extraction: {
      summary: summaries.join(' ').slice(0, 2_000),
      entities: [...entities.values()],
      relations,
      claims,
      updates: [...updates.values()],
      unresolved: [...unresolved.values()],
      suggestedDefinitions: [...definitions.values()],
      clarifications: [],
      warnings: [...warnings],
    },
    duplicateEntities,
    duplicateClaims,
    duplicateRelations,
  }
}

/**
 * Fold a whole-document synthesis into the merged section reading. The synthesis
 * may reference section temp IDs directly. Only genuinely new entities get a
 * `syn_` prefix, so the consolidated proposal stays one coherent graph.
 */
export function mergeSynthesisIntoExtraction(
  base: ExtractionResult,
  synthesis: ExtractionResult,
): { extraction: ExtractionResult; duplicateClaims: number; duplicateRelations: number } {
  const entities = [...base.entities]
  const byTempId = new Map(entities.map((entity) => [entity.tempId, entity]))
  const remap = new Map<string, string>()
  for (const entity of synthesis.entities) {
    const existing = byTempId.get(entity.tempId)
    if (existing) {
      existing.aliases = [...new Set([...(existing.aliases ?? []), ...(entity.aliases ?? [])])]
      existing.types = [...new Set([...existing.types, ...entity.types])]
      if (!existing.description && entity.description) existing.description = entity.description
      continue
    }
    let id = `syn_${entity.tempId}`
    while (byTempId.has(id)) id = `syn_${id}`
    const copy = { ...entity, tempId: id }
    remap.set(entity.tempId, id)
    entities.push(copy)
    byTempId.set(id, copy)
  }
  const ref = (value: ExtractionRef): ExtractionRef =>
    value.kind === 'temp' && remap.has(value.id)
      ? { kind: 'temp', id: remap.get(value.id) as string }
      : value
  const mappedValue = (value: ExtractionValue): ExtractionValue =>
    value.kind === 'tempReference' && remap.has(value.id)
      ? { kind: 'tempReference', id: remap.get(value.id) as string }
      : value

  const relations = [...base.relations]
  const relationKeys = new Set(relations.map(relationIdentityKey))
  let duplicateRelations = 0
  for (const relation of synthesis.relations) {
    const mapped: ExtractedRelation = {
      ...relation,
      roles: Object.fromEntries(
        Object.entries(relation.roles).map(([role, target]) => [
          role,
          'value' in target ? { value: mappedValue(target.value) } : ref(target),
        ]),
      ),
      properties: relation.properties.map((property) => ({
        ...property,
        value: mappedValue(property.value),
      })),
      ...(relation.assertedBy ? { assertedBy: ref(relation.assertedBy) } : {}),
      ...(relation.context ? { context: ref(relation.context) } : {}),
    }
    const key = relationIdentityKey(mapped)
    if (relationKeys.has(key)) {
      duplicateRelations += 1
      continue
    }
    relationKeys.add(key)
    relations.push(mapped)
  }

  const claims = [...base.claims]
  const claimKeys = new Set(claims.map(claimIdentityKey))
  let duplicateClaims = 0
  for (const claim of synthesis.claims) {
    const mapped: ExtractedClaim = {
      ...claim,
      subject: ref(claim.subject),
      value: mappedValue(claim.value),
      ...(claim.assertedBy ? { assertedBy: ref(claim.assertedBy) } : {}),
      ...(claim.context ? { context: ref(claim.context) } : {}),
    }
    const key = claimIdentityKey(mapped)
    if (claimKeys.has(key)) {
      duplicateClaims += 1
      continue
    }
    claimKeys.add(key)
    claims.push(mapped)
  }

  const unresolved = [...base.unresolved]
  for (const mention of synthesis.unresolved) {
    if (
      !unresolved.some(
        (existing) => existing.mention === mention.mention && existing.reason === mention.reason,
      )
    ) {
      unresolved.push(mention)
    }
  }
  const suggested = new Map(base.suggestedDefinitions.map((item) => [item.key, item]))
  for (const definition of synthesis.suggestedDefinitions) {
    if (!suggested.has(definition.key)) suggested.set(definition.key, definition)
  }

  return {
    extraction: {
      summary: [base.summary, synthesis.summary].filter(Boolean).join(' ').slice(0, 2_000),
      entities,
      relations,
      claims,
      updates: [
        ...new Map(
          [
            ...base.updates,
            ...synthesis.updates.map((update) => ({
              ...update,
              ...(update.assertedBy ? { assertedBy: ref(update.assertedBy) } : {}),
            })),
          ].map((update) => [updateKey(update), update]),
        ).values(),
      ],
      unresolved,
      suggestedDefinitions: [...suggested.values()],
      clarifications: [...base.clarifications, ...synthesis.clarifications].slice(0, 3),
      warnings: [...new Set([...base.warnings, ...synthesis.warnings])].slice(0, 60),
    },
    duplicateClaims,
    duplicateRelations,
  }
}

/** Two readings asking for the same change to the same connection ask once. */
function updateKey(update: ExtractedUpdate): string {
  return [
    update.relation,
    update.change,
    update.from?.value ?? '',
    update.to?.value ?? '',
    update.amount ? `${update.amount.amount} ${update.amount.currency}` : '',
  ].join('|')
}

function prefixExtraction(extraction: ExtractionResult, ordinal: number): ExtractionResult {
  const prefix = `s${ordinal}_`
  const ref = (value: ExtractionRef): ExtractionRef =>
    value.kind === 'temp' ? { kind: 'temp', id: `${prefix}${value.id}` } : value
  const value = (input: ExtractionValue): ExtractionValue =>
    input.kind === 'tempReference' ? { kind: 'tempReference', id: `${prefix}${input.id}` } : input
  const entities = extraction.entities.map((entity) => ({
    ...entity,
    tempId: `${prefix}${entity.tempId}`,
    ...(entity.aliases ? { aliases: [...entity.aliases] } : {}),
    ...(entity.types ? { types: [...entity.types] } : {}),
  }))
  const claims = extraction.claims.map((claim) => ({
    ...claim,
    subject: ref(claim.subject),
    value: value(claim.value),
    ...(claim.assertedBy ? { assertedBy: ref(claim.assertedBy) } : {}),
    ...(claim.context ? { context: ref(claim.context) } : {}),
    evidence: claim.evidence.map((entry) => ({ ...entry })),
  }))
  const relations = extraction.relations.map((relation) => ({
    ...relation,
    roles: Object.fromEntries(
      Object.entries(relation.roles).map(([role, target]) => [
        role,
        'value' in target ? { value: value(target.value) } : ref(target),
      ]),
    ),
    properties: relation.properties.map((property) => ({
      ...property,
      value: value(property.value),
    })),
    ...(relation.assertedBy ? { assertedBy: ref(relation.assertedBy) } : {}),
    ...(relation.context ? { context: ref(relation.context) } : {}),
    evidence: relation.evidence.map((entry) => ({ ...entry })),
  }))
  return {
    summary: extraction.summary,
    entities,
    relations,
    claims,
    updates: extraction.updates.map((update) => ({
      ...update,
      ...(update.assertedBy ? { assertedBy: ref(update.assertedBy) } : {}),
      evidence: update.evidence.map((entry) => ({ ...entry })),
    })),
    unresolved: extraction.unresolved.map((mention) => ({
      ...mention,
      ...(mention.candidateIds ? { candidateIds: [...mention.candidateIds] } : {}),
    })),
    suggestedDefinitions: extraction.suggestedDefinitions.map((definition) => ({ ...definition })),
    clarifications: [],
    warnings: [...extraction.warnings],
  }
}

const BATCH_LIMITS = {
  entities: 180,
  relations: 180,
  claims: 450,
}

function refsOf(item: ExtractedClaim | ExtractedRelation): ExtractionRef[] {
  const refs: ExtractionRef[] = []
  if ('subject' in item) refs.push(item.subject)
  if (item.assertedBy) refs.push(item.assertedBy)
  if (item.context) refs.push(item.context)
  if ('roles' in item) {
    for (const target of Object.values(item.roles)) {
      if (!('value' in target)) refs.push(target)
    }
  }
  return refs
}

function tempIdsOf(item: ExtractedClaim | ExtractedRelation): string[] {
  const ids: string[] = []
  for (const ref of refsOf(item)) if (ref.kind === 'temp') ids.push(ref.id)
  if ('value' in item && item.value.kind === 'tempReference') ids.push(item.value.id)
  if ('properties' in item) {
    for (const property of item.properties) {
      if (property.value.kind === 'tempReference') ids.push(property.value.id)
    }
  }
  return ids
}

/**
 * Keep proposals within the stored contract limits without dropping material.
 * Referenced entities travel with every claim or relation that needs them.
 */
export function batchFoundationExtraction(extraction: ExtractionResult): ExtractionResult[] {
  if (
    extraction.entities.length <= BATCH_LIMITS.entities &&
    extraction.relations.length <= BATCH_LIMITS.relations &&
    extraction.claims.length <= BATCH_LIMITS.claims
  ) {
    return [extraction]
  }
  const entityMap = new Map(extraction.entities.map((entity) => [entity.tempId, entity]))
  const batches: ExtractionResult[] = []
  let current: ExtractionResult = {
    summary: extraction.summary,
    entities: [],
    relations: [],
    claims: [],
    updates: [],
    unresolved: [],
    suggestedDefinitions: [],
    clarifications: [],
    warnings: [],
  }
  const currentEntities = new Set<string>()
  const addEntities = (ids: string[]): boolean => {
    const missing = ids
      .map((id) => entityMap.get(id))
      .filter(
        (entity): entity is ExtractedEntity => !!entity && !currentEntities.has(entity.tempId),
      )
    if (
      current.entities.length + missing.length > BATCH_LIMITS.entities &&
      current.entities.length
    ) {
      return false
    }
    for (const entity of missing) {
      current.entities.push(entity)
      currentEntities.add(entity.tempId)
    }
    return true
  }
  const flush = () => {
    if (!current.entities.length && !current.relations.length && !current.claims.length) {
      return
    }
    batches.push(current)
    current = {
      summary: extraction.summary,
      entities: [],
      relations: [],
      claims: [],
      updates: [],
      unresolved: [],
      suggestedDefinitions: [],
      clarifications: [],
      warnings: [],
    }
    currentEntities.clear()
  }

  for (const relation of extraction.relations) {
    if (current.relations.length >= BATCH_LIMITS.relations || !addEntities(tempIdsOf(relation))) {
      flush()
      addEntities(tempIdsOf(relation))
    }
    current.relations.push(relation)
  }
  for (const claim of extraction.claims) {
    if (current.claims.length >= BATCH_LIMITS.claims || !addEntities(tempIdsOf(claim))) {
      flush()
      addEntities(tempIdsOf(claim))
    }
    current.claims.push(claim)
  }
  if (!current.entities.length && !current.relations.length && !current.claims.length) {
    for (const entity of extraction.entities) {
      if (current.entities.length >= BATCH_LIMITS.entities) flush()
      current.entities.push(entity)
      currentEntities.add(entity.tempId)
    }
  }
  flush()
  const first = batches[0]
  if (first) {
    first.updates = extraction.updates
    first.unresolved = extraction.unresolved
    first.suggestedDefinitions = extraction.suggestedDefinitions
    first.clarifications = extraction.clarifications
    first.warnings = extraction.warnings
  }
  return batches
}
