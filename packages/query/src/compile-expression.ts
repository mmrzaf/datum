import {
  type Aggregate,
  canonicalizeValue,
  type Operand,
  type ParsedSemanticQuery,
  type Projection,
  partialDateRange,
  type Term,
  type Value,
} from '@datum/contracts'
import type { CatalogSnapshot } from '@datum/database'
import { sql } from 'kysely'
import {
  alias,
  type Fragment,
  idList,
  labelExpression,
  objectTermExpression,
  periodExpression,
  propertyCollectExpression,
  propertyExists,
  queryError,
  requireVariableKind,
  roleExpressionForRelation,
  roleExpressionForRevision,
  typesExpression,
} from './sql-fragments'

export function compileProjection(
  projection: Projection,
  catalog: CatalogSnapshot,
  entityAliases: Map<string, string>,
  relationAliases: Map<string, string>,
  relationRevisionAliases: Map<string, string>,
  ownerId: string,
): Fragment {
  switch (projection.kind) {
    case 'object':
      return objectTermExpression(projection.term, entityAliases, relationAliases, ownerId)
    case 'label':
      return labelExpression(
        objectTermExpression(projection.term, entityAliases, relationAliases, ownerId),
      )
    case 'types':
      return typesExpression(
        objectTermExpression(projection.term, entityAliases, relationAliases, ownerId),
      )
    case 'property': {
      const definition = catalog.requireKey(projection.property)
      if (definition.kind !== 'property')
        throw queryError(`${projection.property} is not a property`)
      return propertyCollectExpression(
        objectTermExpression(projection.subject, entityAliases, relationAliases, ownerId),
        definition.id,
        projection.aggregate,
      )
    }
    case 'role': {
      requireVariableKind(projection.relation, entityAliases, relationAliases, 'relation')
      if (projection.relation.kind === 'var') {
        const revision = relationRevisionAliases.get(projection.relation.name)
        if (!revision)
          throw queryError(`Variable ${projection.relation.name} has no relation revision`)
        return roleExpressionForRevision(alias(revision), projection.role)
      }
      const relation = objectTermExpression(
        projection.relation,
        entityAliases,
        relationAliases,
        ownerId,
      )
      return roleExpressionForRelation(relation, projection.role)
    }
    case 'period':
      requireVariableKind(projection.relation, entityAliases, relationAliases, 'relation')
      return periodExpression(
        objectTermExpression(projection.relation, entityAliases, relationAliases, ownerId),
      )
  }
}

export function compileAggregate(
  aggregate: Aggregate,
  catalog: CatalogSnapshot,
  entityAliases: Map<string, string>,
  relationAliases: Map<string, string>,
  ownerId: string,
): Fragment {
  if (aggregate.fn === 'count') {
    if (aggregate.operand.kind === 'property') {
      const definition = catalog.requireKey(aggregate.operand.property)
      if (definition.kind !== 'property') {
        throw queryError(`${aggregate.operand.property} is not a property`)
      }
      return sql`count(*) FILTER (WHERE ${propertyExists(
        objectTermExpression(aggregate.operand.subject, entityAliases, relationAliases, ownerId),
        definition.id,
        undefined,
        ownerId,
      )})`
    }
    return sql`count(*)`
  }
  if (aggregate.fn === 'countDistinct') {
    if (aggregate.operand.kind === 'property') {
      throw queryError(
        'countDistinct over a property is ambiguous because a subject may have several values. Count objects, or group by the property and count rows.',
      )
    }
    return sql`count(DISTINCT ${objectTermExpression(aggregate.operand as Term, entityAliases, relationAliases, ownerId)})`
  }
  if (aggregate.operand.kind !== 'property')
    throw queryError(`${aggregate.fn} needs a numeric property`)
  const definition = catalog.requireKey(aggregate.operand.property)
  if (definition.kind !== 'property')
    throw queryError(`${aggregate.operand.property} is not a property`)
  const subject = objectTermExpression(
    aggregate.operand.subject,
    entityAliases,
    relationAliases,
    ownerId,
  )
  const fn = aggregate.fn === 'avg' ? sql`avg` : aggregate.fn === 'min' ? sql`min` : sql`max`
  return sql`(${fn}((
    SELECT v.numeric_value FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
      JOIN values v ON v.id = p.value_id
     WHERE p.kind='property' AND p.subject_id=${subject} AND p.definition_id=${definition.id}::uuid
       AND va.polarity = 'positive'
  )))`
}

export function compileExpression(
  expression: NonNullable<ParsedSemanticQuery['where']>,
  catalog: CatalogSnapshot,
  entityAliases: Map<string, string>,
  relationAliases: Map<string, string>,
  relationRevisionAliases: Map<string, string>,
  ownerId: string,
): Fragment {
  switch (expression.kind) {
    case 'and':
      return sql`(${sql.join(
        expression.args.map((arg) =>
          compileExpression(
            arg,
            catalog,
            entityAliases,
            relationAliases,
            relationRevisionAliases,
            ownerId,
          ),
        ),
        sql` AND `,
      )})`
    case 'or':
      return sql`(${sql.join(
        expression.args.map((arg) =>
          compileExpression(
            arg,
            catalog,
            entityAliases,
            relationAliases,
            relationRevisionAliases,
            ownerId,
          ),
        ),
        sql` OR `,
      )})`
    case 'not':
      return sql`NOT (${compileExpression(
        expression.arg,
        catalog,
        entityAliases,
        relationAliases,
        relationRevisionAliases,
        ownerId,
      )})`
    case 'text': {
      const object = objectTermExpression(expression.term, entityAliases, relationAliases, ownerId)
      return sql`EXISTS (SELECT 1 FROM v_object_label vol WHERE vol.id = ${object} AND vol.label ILIKE ${`%${expression.query}%`})`
    }
    case 'compare': {
      if (expression.left.kind === 'property' || expression.right.kind === 'property') {
        if (expression.left.kind === 'property' && expression.right.kind === 'property') {
          throw queryError('Comparing two property values is not supported')
        }
        const propertyOperand = (
          expression.left.kind === 'property' ? expression.left : expression.right
        ) as { kind: 'property'; subject: Term; property: string }
        const other = (
          expression.left.kind === 'property' ? expression.right : expression.left
        ) as Operand
        return compilePropertyComparison(
          propertyOperand,
          other,
          expression.op,
          catalog,
          entityAliases,
          relationAliases,
          ownerId,
          expression.left.kind === 'property',
        )
      }
      return compileScalarComparison(
        expression.left,
        expression.right,
        expression.op,
        entityAliases,
        relationAliases,
        ownerId,
      )
    }
    case 'exists': {
      const definition = catalog.requireKey(expression.pattern.property)
      return propertyExists(
        objectTermExpression(expression.pattern.subject, entityAliases, relationAliases, ownerId),
        definition.id,
        expression.pattern.value,
        ownerId,
      )
    }
  }
}

export function compilePropertyComparison(
  propertyOperand: { kind: 'property'; subject: Term; property: string },
  other: Operand,
  op: string,
  catalog: CatalogSnapshot,
  entityAliases: Map<string, string>,
  relationAliases: Map<string, string>,
  ownerId: string,
  propertyOnLeft: boolean,
): Fragment {
  const definition = catalog.requireKey(propertyOperand.property)
  if (definition.kind !== 'property') {
    throw queryError(`${propertyOperand.property} is not a property`)
  }
  const subject = objectTermExpression(
    propertyOperand.subject,
    entityAliases,
    relationAliases,
    ownerId,
  )
  const valuesAlias = sql.raw('cv')
  const predicate = comparisonPredicate(
    valuesAlias,
    other,
    op,
    propertyOnLeft,
    entityAliases,
    relationAliases,
    ownerId,
  )
  if (!predicate) throw queryError('This comparison is not supported', 'UNSUPPORTED')
  return sql`EXISTS (
    SELECT 1 FROM propositions p
      JOIN visible_assertions va ON va.proposition_id = p.id
      JOIN values ${valuesAlias} ON ${valuesAlias}.id = p.value_id
     WHERE p.kind='property' AND p.subject_id=${subject} AND p.definition_id=${definition.id}::uuid
       AND va.polarity = 'positive'
       AND ${predicate}
  )`
}

export function labelsAreText(operand: Operand): boolean {
  return operand.kind === 'label' || (operand.kind === 'value' && operand.value.kind === 'text')
}

export function comparisonPredicate(
  valuesAlias: Fragment,
  other: Operand,
  op: string,
  propertyOnLeft: boolean,
  entityAliases: Map<string, string>,
  relationAliases: Map<string, string>,
  ownerId: string,
): Fragment | null {
  const flip = !propertyOnLeft
  const mappedOp =
    op === 'before' ? (flip ? 'gt' : 'lt') : op === 'after' ? (flip ? 'lt' : 'gt') : op
  if (other.kind === 'value') {
    const value = canonicalizeValue(other.value)
    const scalar = (column: Fragment, parameter: Fragment) => {
      switch (mappedOp) {
        case 'eq':
          return sql`${column} = ${parameter}`
        case 'ne':
          return sql`${column} <> ${parameter}`
        case 'lt':
          return sql`${column} < ${parameter}`
        case 'lte':
          return sql`${column} <= ${parameter}`
        case 'gt':
          return sql`${column} > ${parameter}`
        case 'gte':
          return sql`${column} >= ${parameter}`
        default:
          return null
      }
    }
    switch (value.kind) {
      case 'text':
        if (mappedOp === 'contains') {
          return sql`${valuesAlias}.text_value ILIKE ${`%${value.value}%`}`
        }
        if (mappedOp === 'startsWith') {
          return sql`${valuesAlias}.text_value ILIKE ${`${value.value}%`}`
        }
        return scalar(sql`${valuesAlias}.text_value`, sql`${value.value}`)
      case 'boolean':
        return mappedOp === 'eq'
          ? sql`${valuesAlias}.boolean_value = ${value.value}`
          : mappedOp === 'ne'
            ? sql`${valuesAlias}.boolean_value <> ${value.value}`
            : null
      case 'integer':
      case 'decimal':
        return scalar(sql`${valuesAlias}.numeric_value`, sql`${value.value}::numeric`)
      case 'money':
        return sql`${valuesAlias}.currency = ${value.currency} AND ${scalar(
          sql`${valuesAlias}.numeric_value`,
          sql`${value.amount}::numeric`,
        )}`
      case 'quantity':
        return sql`${valuesAlias}.unit = ${value.unit} AND ${scalar(
          sql`${valuesAlias}.numeric_value`,
          sql`${value.amount}::numeric`,
        )}`
      case 'date':
        return scalar(
          sql`${valuesAlias}.date_value`,
          sql`${partialDateRange(value.value).start}::date`,
        )
      case 'instant':
        return scalar(sql`${valuesAlias}.instant_value`, sql`${value.value}::timestamptz`)
      case 'reference':
        return scalar(sql`${valuesAlias}.reference_id`, sql`${value.id}::uuid`)
      default:
        return null
    }
  }
  if (other.kind === 'object' || other.kind === 'me') {
    const id = other.kind === 'object' ? other.id : ownerId
    return mappedOp === 'eq'
      ? sql`${valuesAlias}.reference_id = ${id}::uuid`
      : mappedOp === 'ne'
        ? sql`${valuesAlias}.reference_id <> ${id}::uuid`
        : null
  }
  if (other.kind === 'list') {
    if (mappedOp !== 'in') return null
    const values: Value[] = other.values.map((value) => canonicalizeValue(value))
    if (values.every((value) => value.kind === 'text')) {
      return sql`${valuesAlias}.text_value IN (${sql.join(
        values.map((value) => sql`${value.kind === 'text' ? value.value : ''}`),
        sql`, `,
      )})`
    }
    if (values.every((value) => value.kind === 'reference')) {
      return sql`${valuesAlias}.reference_id IN (${idList(
        values.map((value) => (value.kind === 'reference' ? value.id : '')),
      )})`
    }
    return null
  }
  if (other.kind === 'label') {
    const label = labelExpression(
      objectTermExpression(other.term, entityAliases, relationAliases, ownerId),
    )
    if (mappedOp === 'eq') return sql`${valuesAlias}.text_value = ${label}`
    if (mappedOp === 'ne') return sql`${valuesAlias}.text_value <> ${label}`
    if (mappedOp === 'contains') {
      return propertyOnLeft
        ? sql`${valuesAlias}.text_value ILIKE ('%' || ${label} || '%')`
        : sql`${label} ILIKE ('%' || ${valuesAlias}.text_value || '%')`
    }
    if (mappedOp === 'startsWith') {
      return propertyOnLeft
        ? sql`${valuesAlias}.text_value ILIKE (${label} || '%')`
        : sql`${label} ILIKE (${valuesAlias}.text_value || '%')`
    }
    return null
  }
  return null
}

export function compileScalarComparison(
  left: Operand,
  right: Operand,
  op: string,
  entityAliases: Map<string, string>,
  relationAliases: Map<string, string>,
  ownerId: string,
): Fragment {
  if (left.kind === 'types' || right.kind === 'types') {
    const typesOperand = left.kind === 'types' ? left : (right as { kind: 'types'; term: Term })
    const other = left.kind === 'types' ? right : left
    if (other.kind !== 'list' || !other.values.every((value) => value.kind === 'text')) {
      throw queryError('types can only be compared with a list of type keys', 'UNSUPPORTED')
    }
    const keys = other.values.map((value) => (value.kind === 'text' ? value.value : ''))
    const array = sql`ARRAY[${sql.join(
      keys.map((key) => sql`${key}`),
      sql`, `,
    )}]::text[]`
    const expression = typesExpression(
      objectTermExpression(typesOperand.term, entityAliases, relationAliases, ownerId),
    )
    const typesOnLeft = left.kind === 'types'
    if (op === 'eq') return sql`${expression} = ${array}`
    if (op === 'ne') return sql`${expression} <> ${array}`
    if (op === 'contains' || op === 'in') {
      return typesOnLeft ? sql`${expression} @> ${array}` : sql`${array} @> ${expression}`
    }
    throw queryError(`Operator ${op} is not valid for types`, 'UNSUPPORTED')
  }
  if (
    (!labelsAreText(left) || !labelsAreText(right)) &&
    !['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'before', 'after', 'in'].includes(op)
  ) {
    throw queryError(`Operator ${op} needs text or label operands`)
  }
  const leftSql = scalarOperand(left, entityAliases, relationAliases, ownerId)
  const rightSql = scalarOperand(right, entityAliases, relationAliases, ownerId)
  if (!leftSql || !rightSql) throw queryError('This comparison needs literal or object operands')
  const mapped = op === 'before' ? 'lt' : op === 'after' ? 'gt' : op
  switch (mapped) {
    case 'eq':
      return sql`${leftSql} = ${rightSql}`
    case 'ne':
      return sql`${leftSql} <> ${rightSql}`
    case 'lt':
      return sql`${leftSql} < ${rightSql}`
    case 'lte':
      return sql`${leftSql} <= ${rightSql}`
    case 'gt':
      return sql`${leftSql} > ${rightSql}`
    case 'gte':
      return sql`${leftSql} >= ${rightSql}`
    case 'contains':
      return sql`${leftSql} ILIKE ('%' || ${rightSql} || '%')`
    case 'startsWith':
      return sql`${leftSql} ILIKE (${rightSql} || '%')`
    default:
      throw queryError(`Operator ${op} is not supported for these operands`)
  }
}

export function scalarOperand(
  operand: Operand,
  entityAliases: Map<string, string>,
  relationAliases: Map<string, string>,
  ownerId: string,
): Fragment | null {
  if (operand.kind === 'var' || operand.kind === 'object' || operand.kind === 'me') {
    return objectTermExpression(operand, entityAliases, relationAliases, ownerId)
  }
  if (operand.kind === 'value') {
    const value = canonicalizeValue(operand.value)
    if (value.kind === 'text') return sql`${value.value}`
    if (value.kind === 'boolean') return sql`${value.value}`
    if (value.kind === 'integer' || value.kind === 'decimal') return sql`${value.value}::numeric`
    if (value.kind === 'date') return sql`${partialDateRange(value.value).start}::date`
    if (value.kind === 'instant') return sql`${value.value}::timestamptz`
    if (value.kind === 'reference') return sql`${value.id}::uuid`
    return null
  }
  if (operand.kind === 'label') {
    return labelExpression(
      objectTermExpression(operand.term, entityAliases, relationAliases, ownerId),
    )
  }
  return null
}
