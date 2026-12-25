import { z } from 'zod'
import { queryScopeSchema } from './epistemic'
import { definitionKeySchema, varNameSchema } from './ids'
import { valueSchema } from './value'

export const VAR_NAME = /^[a-z][a-zA-Z0-9_]*$/

export const termSchema: z.ZodType<Term> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('var'), name: varNameSchema }),
    z.object({ kind: z.literal('object'), id: z.uuid() }),
    z.object({ kind: z.literal('me') }),
    z.object({ kind: z.literal('value'), value: valueSchema }),
  ]),
)

export type Term =
  | { kind: 'var'; name: string }
  | { kind: 'object'; id: string }
  | { kind: 'me' }
  | { kind: 'value'; value: z.infer<typeof valueSchema> }

export const operandSchema: z.ZodType<Operand> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('var'), name: varNameSchema }),
    z.object({ kind: z.literal('object'), id: z.uuid() }),
    z.object({ kind: z.literal('me') }),
    z.object({ kind: z.literal('value'), value: valueSchema }),
    z.object({
      kind: z.literal('property'),
      subject: termSchema,
      property: definitionKeySchema,
    }),
    z.object({
      kind: z.literal('label'),
      term: termSchema,
    }),
    z.object({
      kind: z.literal('types'),
      term: termSchema,
    }),
    z.object({
      kind: z.literal('list'),
      values: z.array(valueSchema).min(1).max(200),
    }),
  ]),
)

export type Operand =
  | Term
  | { kind: 'property'; subject: Term; property: string }
  | { kind: 'label'; term: Term }
  | { kind: 'types'; term: Term }
  | { kind: 'list'; values: z.infer<typeof valueSchema>[] }

export const propertyPatternSchema = z.object({
  kind: z.literal('property'),
  subject: termSchema,
  property: definitionKeySchema,
  value: termSchema.optional(),
})

export const patternSchema: z.ZodType<Pattern> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('entity'),
        bind: varNameSchema,
        types: z.array(definitionKeySchema).max(30).optional(),
        includeSubtypes: z.boolean().optional(),
        unclassified: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal('relation'),
        bind: varNameSchema.optional(),
        type: definitionKeySchema,
        includeSubtypes: z.boolean().optional(),
        roles: z.record(z.string().regex(/^[a-z][a-zA-Z0-9_]*$/), termSchema),
      })
      .strict(),
    propertyPatternSchema,
  ]),
)

export type EntityPattern = {
  kind: 'entity'
  bind: string
  types?: string[] | undefined
  includeSubtypes?: boolean | undefined
  unclassified?: boolean | undefined
}
export type RelationPattern = {
  kind: 'relation'
  bind?: string | undefined
  type: string
  includeSubtypes?: boolean | undefined
  roles: Record<string, Term>
}
export type PropertyPattern = {
  kind: 'property'
  subject: Term
  property: string
  value?: Term | undefined
}
export type Pattern = EntityPattern | RelationPattern | PropertyPattern

export const comparisonOperatorSchema = z.enum([
  'eq',
  'ne',
  'lt',
  'lte',
  'gt',
  'gte',
  'contains',
  'startsWith',
  'in',
  'before',
  'after',
])
export type ComparisonOperator = z.infer<typeof comparisonOperatorSchema>

export const expressionSchema: z.ZodType<Expression> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('and'), args: z.array(expressionSchema).min(1).max(50) }),
    z.object({ kind: z.literal('or'), args: z.array(expressionSchema).min(1).max(50) }),
    z.object({ kind: z.literal('not'), arg: expressionSchema }),
    z.object({
      kind: z.literal('compare'),
      op: comparisonOperatorSchema,
      left: operandSchema,
      right: operandSchema,
    }),
    z.object({
      kind: z.literal('text'),
      term: termSchema,
      query: z.string().min(1).max(500),
    }),
    z.object({ kind: z.literal('exists'), pattern: propertyPatternSchema }),
  ]),
)

export type Expression =
  | { kind: 'and'; args: Expression[] }
  | { kind: 'or'; args: Expression[] }
  | { kind: 'not'; arg: Expression }
  | { kind: 'compare'; op: ComparisonOperator; left: Operand; right: Operand }
  | { kind: 'text'; term: Term; query: string }
  | { kind: 'exists'; pattern: PropertyPattern }

export const projectionSchema: z.ZodType<Projection> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('object'),
      term: termSchema,
      as: varNameSchema,
    }),
    z.object({
      kind: z.literal('label'),
      term: termSchema,
      as: varNameSchema,
    }),
    z.object({
      kind: z.literal('types'),
      term: termSchema,
      as: varNameSchema,
    }),
    z.object({
      kind: z.literal('property'),
      subject: termSchema,
      property: definitionKeySchema,
      as: varNameSchema,
      aggregate: z.enum(['collect', 'first', 'min', 'max']).default('collect'),
    }),
    z.object({
      kind: z.literal('role'),
      relation: termSchema,
      role: z.string().regex(/^[a-z][a-zA-Z0-9_]*$/),
      as: varNameSchema,
    }),
    /** When a connection held: `from` and `to` at the precision they are known, or neither. */
    z.object({
      kind: z.literal('period'),
      relation: termSchema,
      as: varNameSchema,
    }),
  ]),
)

export type Projection =
  | { kind: 'object'; term: Term; as: string }
  | { kind: 'label'; term: Term; as: string }
  | { kind: 'types'; term: Term; as: string }
  | {
      kind: 'property'
      subject: Term
      property: string
      as: string
      aggregate: 'collect' | 'first' | 'min' | 'max'
    }
  | { kind: 'role'; relation: Term; role: string; as: string }
  | { kind: 'period'; relation: Term; as: string }

export const aggregateSchema = z
  .object({
    fn: z.enum(['count', 'countDistinct', 'sum', 'avg', 'min', 'max']),
    as: varNameSchema,
    /** Object/term to count, or numeric property to aggregate. */
    operand: operandSchema,
  })
  .strict()
export type Aggregate = z.infer<typeof aggregateSchema>

export const orderBySchema = z
  .object({
    by: varNameSchema,
    direction: z.enum(['asc', 'desc']).default('asc'),
  })
  .strict()
export type OrderBy = z.infer<typeof orderBySchema>

export const searchModeSchema = z.enum(['lexical', 'semantic', 'hybrid'])
export type SearchMode = z.infer<typeof searchModeSchema>

export const semanticQuerySchema = z
  .object({
    version: z.literal(1).default(1),
    patterns: z.array(patternSchema).max(30).default([]),
    where: expressionSchema.optional(),
    select: z.array(projectionSchema).min(1).max(40),
    groupBy: z.array(varNameSchema).max(20).optional(),
    aggregates: z.array(aggregateSchema).max(20).optional(),
    distinct: z.boolean().optional(),
    orderBy: z.array(orderBySchema).max(8).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    cursor: z.string().max(2_000).optional(),
    scope: queryScopeSchema.optional(),
    search: z
      .object({
        query: z.string().min(1).max(500),
        bind: varNameSchema,
        mode: searchModeSchema.default('hybrid'),
        limit: z.number().int().min(1).max(500).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()

export type SemanticQuery = z.input<typeof semanticQuerySchema>
export type ParsedSemanticQuery = z.output<typeof semanticQuerySchema>

/**
 * One authoritative JSON Schema for the query AST. HTTP, SDK documentation and
 * AI tool definitions all derive from this so a model and a human see the same
 * operators and shape.
 */
export function semanticQueryJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(semanticQuerySchema, {
    target: 'draft-07',
    io: 'input',
    unrepresentable: 'any',
    reused: 'ref',
    cycles: 'ref',
  }) as Record<string, unknown>
  delete schema.$schema
  return schema
}

export interface QueryWarning {
  code: string
  message: string
  count?: number
}

export interface QueryMetadata {
  queryId: string
  snapshot: {
    seq: number
    knownAt: string
    catalogRevision: number
    catalogHash: string
    current: boolean
  }
  resolvedScope: {
    validFrom: string
    validTo: string
    knownAtSeq: number
    knownAt: string
    current: boolean
    assertions: string
    includeRetracted: boolean
    modalities: string[] | 'any'
    includeUnknownValidity: boolean
    includeNegative: boolean
    perspective: 'owner' | 'everyone'
  }
  returned: number
  hasMore: boolean
  nextCursor?: string
  completeness: 'complete' | 'partial' | 'unknown'
  executionMs: number
}

export interface ObjectRef {
  id: string
  kind: 'entity' | 'relation' | 'assertion' | 'definition' | 'source' | 'proposition'
  label: string
  typeKeys?: string[]
  subtitle?: string
}

export interface EvidenceSummary {
  id: string
  assertionId: string
  assertionRevisionId: string
  sourceId: string
  sourceRevisionId: string
  sourceTitle: string
  subjectId: string | null
  propositionKind: string
  definitionKey: string
  excerpt: string
  start: number | null
  end: number | null
  relation: string
}

export interface QueryRowLineage {
  /** Visible assertions that contributed to this row. */
  assertions: string[]
  /** Assertion ids grouped by the pattern or projection they support. */
  byAlias: Record<string, string[]>
}

export type QueryRow = Record<string, unknown>

export interface QueryResult {
  data: QueryRow[]
  metadata: QueryMetadata
  objects: Record<string, ObjectRef>
  /** Evidence for the assertions listed in `lineage`, never for unrelated mentions. */
  evidence: EvidenceSummary[]
  lineage: QueryRowLineage[]
  warnings: QueryWarning[]
}

export interface QueryError {
  code: string
  message: string
  path?: string
  hint?: string
}
