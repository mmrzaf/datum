import type { EvidenceInput } from '@datum/contracts'
import {
  type AssertionStatus,
  type EpistemicBasis,
  type Modality,
  normalizeUnit,
  normalizeValidity,
  type Polarity,
  type Validity,
  type Value,
  valueSchema,
} from '@datum/contracts'
import type { CatalogSnapshot } from '@datum/database'
import { isSubtypeOf, unitsCompatible } from '@datum/kernel'
import { sql } from 'kysely'
import {
  entityTypeKeys,
  prepareEvidence,
  type ResolvedEvidence,
  recordAssertion,
  recordProposition,
} from './assertions'
import type { ChangeRecorder, Executor } from './changeset'
import type { ServiceContext } from './context'

export interface ClaimQualifiers {
  basis?: EpistemicBasis
  status?: AssertionStatus
  modality?: Modality
  polarity?: Polarity
  validity?: Validity
  assertedById?: string | null
  reportedById?: string | null
  contextIds?: string[]
  evidence?: EvidenceInput[]
}

function resolveQualifiers(
  context: ServiceContext,
  qualifiers: ClaimQualifiers,
  defaults: { validity?: Validity; basis?: EpistemicBasis } = {},
) {
  return {
    basis: qualifiers.basis ?? defaults.basis ?? 'stated',
    status: qualifiers.status ?? 'accepted',
    modality: qualifiers.modality ?? 'actual',
    polarity: qualifiers.polarity ?? 'positive',
    validity: qualifiers.validity ?? defaults.validity ?? { kind: 'unknown' as const },
    assertedById:
      qualifiers.assertedById === null ? null : (qualifiers.assertedById ?? context.ownerEntityId),
    reportedById:
      qualifiers.reportedById === null ? null : (qualifiers.reportedById ?? context.ownerEntityId),
    contextIds: qualifiers.contextIds ?? [],
  }
}

async function subjectTypeKeys(db: Executor, subjectId: string): Promise<string[]> {
  const object = await db
    .selectFrom('objects')
    .select('kind')
    .where('id', '=', subjectId)
    .executeTakeFirst()
  if (!object) return []
  if (object.kind === 'entity') return entityTypeKeys(db, subjectId)
  if (object.kind === 'relation') {
    const relation = await db
      .selectFrom('relations')
      .innerJoin('definitions', 'definitions.id', 'relations.definition_id')
      .select('definitions.key')
      .where('relations.id', '=', subjectId)
      .executeTakeFirst()
    return relation ? [relation.key] : []
  }
  return []
}

export async function recordClassificationClaim(
  db: Executor,
  context: ServiceContext,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  options: {
    changesetId: string
    subjectId: string
    typeKey: string
    qualifiers: ClaimQualifiers
    defaultSourceRevisionId?: string
  },
): Promise<{ assertionId: string; revisionId: string }> {
  const definition = catalog.requireKey(options.typeKey)
  if (definition.kind !== 'entity_type') {
    const error = new Error(`${options.typeKey} is not an entity type`)
    Object.assign(error, { code: 'DEFINITION_INVALID' })
    throw error
  }
  if (definition.status === 'retired') {
    const error = new Error(`${options.typeKey} is retired and cannot classify new claims`)
    Object.assign(error, { code: 'DEFINITION_INVALID' })
    throw error
  }
  if (definition.status === 'deprecated') {
    recorder.warn(
      'DEPRECATED_DEFINITION',
      `${options.typeKey} is deprecated; the claim is still recorded with that meaning.`,
    )
  }
  const proposition = await recordProposition(db, catalog, {
    kind: 'classification',
    subjectId: options.subjectId,
    definitionKey: options.typeKey,
  })
  const evidence = await prepareEvidence(
    db,
    options.qualifiers.evidence ?? [],
    options.defaultSourceRevisionId,
  )
  const qualifiers = resolveQualifiers(context, options.qualifiers, {
    validity: { kind: 'atemporal' },
  })
  return recordAssertion(db, {
    propositionId: proposition.propositionId,
    qualifiers,
    evidence,
    changesetId: options.changesetId,
    recorder,
    label: definition.label,
    payload: { typeKey: options.typeKey, subjectId: options.subjectId },
  })
}

export async function recordPropertyClaim(
  db: Executor,
  context: ServiceContext,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  options: {
    changesetId: string
    subjectId: string
    propertyKey: string
    value: Value
    qualifiers: ClaimQualifiers
    defaultSourceRevisionId?: string
    /** Skip an exact claim that is already current, instead of asserting it twice. */
    dedupe?: boolean
  },
): Promise<{ assertionId: string; revisionId: string; warnings: string[] }> {
  const definition = catalog.requireKey(options.propertyKey)
  if (definition.kind !== 'property') {
    const error = new Error(`${options.propertyKey} is not a property`)
    Object.assign(error, { code: 'DEFINITION_INVALID' })
    throw error
  }
  if (definition.status === 'retired') {
    const error = new Error(`${options.propertyKey} is retired and cannot receive new claims`)
    Object.assign(error, { code: 'DEFINITION_INVALID' })
    throw error
  }
  if (definition.status === 'deprecated') {
    recorder.warn(
      'DEPRECATED_DEFINITION',
      `${options.propertyKey} is deprecated; the claim is still recorded with that meaning.`,
    )
  }
  const body = catalog.propertyDefinitionBody(options.propertyKey)
  const value = valueSchema.parse(options.value)
  if (!body.valueKinds.includes(value.kind)) {
    const error = new Error(
      `${options.propertyKey} accepts ${body.valueKinds.join(', ')}, not ${value.kind}`,
    )
    Object.assign(error, { code: 'INVALID_VALUE' })
    throw error
  }
  if (body.allowedValues?.length) {
    const candidate =
      value.kind === 'text'
        ? value.value
        : value.kind === 'integer'
          ? value.value
          : value.kind === 'decimal'
            ? value.value
            : null
    if (candidate !== null && !body.allowedValues.includes(candidate)) {
      const error = new Error(
        `${options.propertyKey} only accepts: ${body.allowedValues.join(', ')}`,
      )
      Object.assign(error, { code: 'INVALID_VALUE' })
      throw error
    }
  }
  if (
    body.unit &&
    value.kind === 'quantity' &&
    normalizeUnit(body.unit) !== normalizeUnit(value.unit)
  ) {
    if (unitsCompatible(body.unit, value.unit)) {
      const error = new Error(
        `${options.propertyKey} is declared in ${body.unit}; convert ${value.amount} ${value.unit} explicitly instead of storing a different compatible unit`,
      )
      Object.assign(error, { code: 'INCOMPATIBLE_UNIT' })
      throw error
    }
    const error = new Error(`${options.propertyKey} expects a unit compatible with ${body.unit}`)
    Object.assign(error, { code: 'INCOMPATIBLE_UNIT' })
    throw error
  }
  const warnings: string[] = []
  if (body.appliesTo?.length) {
    const subjectTypes = await subjectTypeKeys(db, options.subjectId)
    const applies = body.appliesTo.some((allowed) =>
      subjectTypes.some((type) => type === allowed || isSubtypeOf(type, allowed, catalog.kernel)),
    )
    if (!applies && subjectTypes.length > 0) {
      warnings.push(
        `${definition.label} is normally used on ${body.appliesTo.join(', ')}, not ${subjectTypes.join(', ')}`,
      )
    }
  }
  for (const warning of warnings) recorder.warn('PROPERTY_APPLICABILITY', warning)
  const proposition = await recordProposition(db, catalog, {
    kind: 'property',
    subjectId: options.subjectId,
    definitionKey: options.propertyKey,
    value,
  })
  const qualifiers = resolveQualifiers(context, options.qualifiers)
  if (options.dedupe) {
    const normalized = normalizeValidity(qualifiers.validity)
    const duplicate = await sql<{ assertion_id: string; revision_id: string }>`
      SELECT a.id AS assertion_id, ar.id AS revision_id
        FROM assertions a
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
       WHERE a.current_proposition_id = ${proposition.propositionId}
         AND ar.status = ${qualifiers.status}
         AND ar.modality = ${qualifiers.modality}
         AND ar.polarity = ${qualifiers.polarity}
         AND ar.asserted_by_id IS NOT DISTINCT FROM ${qualifiers.assertedById}::uuid
         AND ar.validity_kind = ${normalized.kind}
         AND ar.valid_from_date IS NOT DISTINCT FROM ${normalized.fromDate}::date
         AND ar.valid_to_date IS NOT DISTINCT FROM ${normalized.toDate}::date
         AND ar.approximate = ${normalized.approximate}
       ORDER BY ar.created_at
       LIMIT 1
    `.execute(db)
    const existing = duplicate.rows[0]
    if (existing) {
      recorder.warn(
        'DUPLICATE_CLAIM',
        `${definition.label} is already saved with the same value; no duplicate was added.`,
      )
      return {
        assertionId: existing.assertion_id,
        revisionId: existing.revision_id,
        warnings,
      }
    }
  }
  const evidence = await prepareEvidence(
    db,
    options.qualifiers.evidence ?? [],
    options.defaultSourceRevisionId,
  )
  const result = await recordAssertion(db, {
    propositionId: proposition.propositionId,
    qualifiers,
    evidence,
    changesetId: options.changesetId,
    recorder,
    label: definition.label,
    payload: { propertyKey: options.propertyKey, subjectId: options.subjectId },
  })
  return { ...result, warnings }
}

export async function recordRelationExistenceClaim(
  db: Executor,
  context: ServiceContext,
  catalog: CatalogSnapshot,
  recorder: ChangeRecorder,
  options: {
    changesetId: string
    relationId: string
    relationRevisionId: string
    typeKey: string
    qualifiers: ClaimQualifiers
    defaultSourceRevisionId?: string
  },
): Promise<{ assertionId: string; revisionId: string }> {
  const definition = catalog.requireKey(options.typeKey)
  if (definition.kind !== 'relation_type') {
    const error = new Error(`${options.typeKey} is not a relation type`)
    Object.assign(error, { code: 'DEFINITION_INVALID' })
    throw error
  }
  const proposition = await recordProposition(db, catalog, {
    kind: 'relation',
    definitionKey: options.typeKey,
    relationId: options.relationId,
    relationRevisionId: options.relationRevisionId,
  })
  const evidence = await prepareEvidence(
    db,
    options.qualifiers.evidence ?? [],
    options.defaultSourceRevisionId,
  )
  const qualifiers = resolveQualifiers(context, options.qualifiers)
  return recordAssertion(db, {
    propositionId: proposition.propositionId,
    qualifiers,
    evidence,
    changesetId: options.changesetId,
    recorder,
    label: definition.label,
    payload: {
      relationId: options.relationId,
      relationRevisionId: options.relationRevisionId,
      typeKey: options.typeKey,
    },
  })
}

export type { ResolvedEvidence }
