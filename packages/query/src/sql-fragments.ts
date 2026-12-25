import { canonicalizeValue, partialDateRange, type Term, type Value } from '@datum/contracts'
import type { CatalogSnapshot } from '@datum/database'
import { typeDescendants } from '@datum/kernel'
import { type RawBuilder, sql } from 'kysely'

export type Fragment = RawBuilder<unknown>

export function queryError(message: string, code = 'QUERY_INVALID'): Error {
  const error = new Error(message)
  Object.assign(error, { code })
  return error
}

export function idList(ids: readonly string[]): Fragment {
  return sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  )
}

export function alias(name: string): Fragment {
  return sql.raw(name)
}

export function objectTermExpression(
  term: Term,
  entityAliases: ReadonlyMap<string, string>,
  relationAliases: ReadonlyMap<string, string>,
  ownerId: string,
): Fragment {
  switch (term.kind) {
    case 'var': {
      const entity = entityAliases.get(term.name)
      if (entity) return sql`${alias(entity)}.id`
      const relation = relationAliases.get(term.name)
      if (relation) return sql`${alias(relation)}.id`
      throw queryError(`Unbound variable ${term.name}`)
    }
    case 'object':
      return sql`${term.id}::uuid`
    case 'me':
      return sql`${ownerId}::uuid`
    case 'value':
      return sql`${term.value.kind === 'reference' ? term.value.id : null}::uuid`
  }
}

export function requireVariableKind(
  term: Term,
  entityAliases: ReadonlyMap<string, string>,
  relationAliases: ReadonlyMap<string, string>,
  expected: 'entity' | 'relation',
): void {
  if (term.kind !== 'var') return
  const isEntity = entityAliases.has(term.name)
  const isRelation = relationAliases.has(term.name)
  if (expected === 'entity' && !isEntity) {
    throw queryError(`Variable ${term.name} is not bound to an entity pattern`)
  }
  if (expected === 'relation' && !isRelation) {
    throw queryError(`Variable ${term.name} is not bound to a relation pattern`)
  }
}

const KIND_USE = {
  entity_type: 'a type of thing (an entity pattern)',
  relation_type: 'a type of connection (a relation pattern)',
  property: 'a property (a property pattern, filter or projection)',
} as const

export function definitionIdsFor(
  catalog: CatalogSnapshot,
  key: string,
  includeSubtypes: boolean | undefined,
  expectedKind: 'entity_type' | 'relation_type' | 'property',
): string[] {
  const entry = catalog.requireKey(key)
  if (entry.kind !== expectedKind) {
    throw queryError(`${key} is ${KIND_USE[entry.kind]}, not ${KIND_USE[expectedKind]}`)
  }
  if (!includeSubtypes) return [entry.id]
  const closure = new Set(typeDescendants(key, catalog.kernel))
  return catalog.entries
    .filter((candidate) => candidate.kind === entry.kind && closure.has(candidate.key))
    .map((candidate) => candidate.id)
}

export function classificationExists(
  subject: Fragment,
  definitionIds: readonly string[],
): Fragment {
  return sql`EXISTS (
    SELECT 1 FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
     WHERE p.kind = 'classification' AND p.definition_id IN (${idList(definitionIds)}) AND p.subject_id = ${subject}
       AND va.polarity = 'positive'
  )`
}

export function classificationProvenance(
  subject: Fragment,
  definitionIds?: readonly string[],
): Fragment {
  return sql`ARRAY(
    SELECT DISTINCT va.assertion_id
      FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
     WHERE p.kind = 'classification' AND p.subject_id = ${subject}
       AND va.polarity = 'positive'
       ${definitionIds?.length ? sql`AND p.definition_id IN (${idList(definitionIds)})` : sql``}
  )`
}

export function propertyProvenance(subject: Fragment, definitionId: string): Fragment {
  return sql`ARRAY(
    SELECT DISTINCT va.assertion_id
      FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
     WHERE p.kind = 'property' AND p.subject_id = ${subject}
       AND p.definition_id = ${definitionId}::uuid
       AND va.polarity = 'positive'
  )`
}

export function relationProvenance(relation: Fragment, revision: Fragment): Fragment {
  return sql`ARRAY(
    SELECT DISTINCT va.assertion_id
      FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
     WHERE p.kind = 'relation' AND p.relation_id = ${relation}
       AND p.relation_revision_id = ${revision}
       AND va.polarity = 'positive'
  )`
}

export function anyClassificationExists(subject: Fragment): Fragment {
  return sql`EXISTS (
    SELECT 1 FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
     WHERE p.kind = 'classification' AND p.subject_id = ${subject}
       AND va.polarity = 'positive'
  )`
}

export function labelExpression(objectExpression: Fragment): Fragment {
  return sql`(SELECT label FROM v_object_label vol WHERE vol.id = ${objectExpression})`
}

export function typesExpression(objectExpression: Fragment): Fragment {
  return sql`COALESCE((
    SELECT array_agg(d.key ORDER BY d.key)
      FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
      JOIN definitions d ON d.id = p.definition_id
     WHERE p.kind = 'classification' AND p.subject_id = ${objectExpression}
       AND va.polarity = 'positive'
  ), ARRAY[]::text[])`
}

export function propertyCollectExpression(
  subject: Fragment,
  definitionId: string,
  aggregate: 'collect' | 'first' | 'min' | 'max',
): Fragment {
  if (aggregate === 'first') {
    return sql`(SELECT v.payload FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
      JOIN values v ON v.id = p.value_id
      WHERE p.kind='property' AND p.subject_id=${subject} AND p.definition_id=${definitionId}::uuid
        AND va.polarity = 'positive'
      ORDER BY va.created_at DESC, va.assertion_id DESC LIMIT 1)`
  }
  if (aggregate === 'min' || aggregate === 'max') {
    const direction = aggregate === 'min' ? sql`ASC` : sql`DESC`
    return sql`(SELECT v.payload FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
      JOIN values v ON v.id = p.value_id
      WHERE p.kind='property' AND p.subject_id=${subject} AND p.definition_id=${definitionId}::uuid
        AND va.polarity = 'positive'
      ORDER BY v.numeric_value ${direction} NULLS LAST, va.created_at DESC, va.assertion_id
      LIMIT 1)`
  }
  return sql`COALESCE((
    SELECT jsonb_agg(v.payload ORDER BY va.created_at DESC, va.assertion_id DESC)
      FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
      JOIN values v ON v.id = p.value_id
     WHERE p.kind = 'property' AND p.subject_id = ${subject} AND p.definition_id = ${definitionId}::uuid
       AND va.polarity = 'positive'
  ), '[]'::jsonb)`
}

export function roleExpressionForRevision(revisionAlias: Fragment, roleKey: string): Fragment {
  return sql`COALESCE((
    SELECT jsonb_agg(jsonb_build_object('objectId', rp.object_id, 'value', v.payload)
                     ORDER BY rp.ordinal)
      FROM relation_participants rp
      LEFT JOIN values v ON v.id = rp.value_id
     WHERE rp.relation_revision_id = ${revisionAlias}.id AND rp.role_key = ${roleKey}
  ), '[]'::jsonb)`
}

export function roleExpressionForRelation(relation: Fragment, roleKey: string): Fragment {
  return sql`COALESCE((
    SELECT jsonb_agg(jsonb_build_object('objectId', rp.object_id, 'value', v.payload)
                     ORDER BY rp.ordinal)
      FROM visible_relation_revisions vrr
      JOIN relation_participants rp ON rp.relation_revision_id = vrr.relation_revision_id
      LEFT JOIN values v ON v.id = rp.value_id
     WHERE vrr.relation_id = ${relation} AND rp.role_key = ${roleKey}
  ), '[]'::jsonb)`
}

/** When a connection held, as its evidence dates it. Several accounts of it: the dated one first. */
export function periodExpression(relation: Fragment): Fragment {
  return sql`COALESCE((
    SELECT jsonb_strip_nulls(jsonb_build_object(
             'from', ar.valid_from->>'value', 'to', ar.valid_to->>'value'))
      FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
      JOIN assertion_revisions ar ON ar.id = va.revision_id
     WHERE p.kind = 'relation' AND p.relation_id = ${relation} AND va.polarity = 'positive'
     ORDER BY (va.validity_kind = 'interval') DESC, va.created_at DESC, va.assertion_id
     LIMIT 1
  ), '{}'::jsonb)`
}

export function quoteIdentifier(name: string): string {
  if (!/^[a-z_][a-zA-Z0-9_]*$/.test(name)) throw queryError(`Unsafe projection alias ${name}`)
  return `"${name}"`
}

export function provenanceColumn(alias: string): string {
  return `__prov_${alias.replaceAll(':', '_')}`
}

export function valueEquality(valueAlias: Fragment, value: Value): Fragment {
  const normalized = canonicalizeValue(value)
  const payload = sql`${JSON.stringify(normalized)}::jsonb`
  switch (normalized.kind) {
    case 'reference':
      return sql`${valueAlias}.reference_id = ${normalized.id}::uuid`
    case 'money':
      return sql`${valueAlias}.numeric_value = ${normalized.amount}::numeric AND ${valueAlias}.currency = ${normalized.currency}`
    case 'rate':
      return sql`${valueAlias}.numeric_value = ${normalized.amount}::numeric AND ${valueAlias}.currency = ${normalized.currency} AND ${valueAlias}.unit = ${normalized.per}`
    case 'quantity':
      return sql`${valueAlias}.numeric_value = ${normalized.amount}::numeric AND ${valueAlias}.unit = ${normalized.unit}`
    case 'date':
      return sql`${valueAlias}.date_value = ${partialDateRange(normalized.value).start}::date`
    case 'instant':
      return sql`${valueAlias}.instant_value = ${normalized.value}::timestamptz`
    case 'boolean':
      return sql`${valueAlias}.boolean_value = ${normalized.value}`
    case 'text':
      return sql`${valueAlias}.payload = ${payload}`
    case 'integer':
    case 'decimal':
      return sql`${valueAlias}.numeric_value = ${normalized.value}::numeric`
    default:
      return sql`${valueAlias}.payload = ${payload}`
  }
}

export function propertyExists(
  subject: Fragment,
  definitionId: string,
  valueTerm: Term | undefined,
  ownerId: string,
): Fragment {
  let valueFragment = sql``
  let joinValues = sql``
  if (valueTerm) {
    const valuesAlias = sql.raw('pv')
    joinValues = sql`JOIN values ${valuesAlias} ON ${valuesAlias}.id = p.value_id`
    if (valueTerm.kind === 'value') {
      valueFragment = sql`AND ${valueEquality(valuesAlias, valueTerm.value)}`
    } else if (valueTerm.kind === 'object') {
      valueFragment = sql`AND ${valuesAlias}.reference_id = ${valueTerm.id}::uuid`
    } else if (valueTerm.kind === 'me') {
      valueFragment = sql`AND ${valuesAlias}.reference_id = ${ownerId}::uuid`
    } else {
      throw queryError('A property filter value must be a literal, object or me')
    }
  }
  return sql`EXISTS (
    SELECT 1 FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
      ${joinValues}
     WHERE p.kind = 'property' AND p.subject_id = ${subject} AND p.definition_id = ${definitionId}::uuid
       AND va.polarity = 'positive'
       ${valueFragment}
  )`
}

export interface ProvenanceBinding {
  alias: string
  expression: Fragment
}
