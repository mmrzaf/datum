import { z } from 'zod'
import { definitionKeySchema } from './ids.js'
import { valueKindSchema } from './value.js'

export const definitionKindSchema = z.enum(['entity_type', 'relation_type', 'property'])
export type DefinitionKind = z.infer<typeof definitionKindSchema>

export const definitionStatusSchema = z.enum(['provisional', 'active', 'deprecated', 'retired'])
export type DefinitionStatus = z.infer<typeof definitionStatusSchema>

export const roleCardinalitySchema = z.enum(['one', 'many', 'optional'])
export type RoleCardinality = z.infer<typeof roleCardinalitySchema>

export const objectKindSchema = z.enum([
  'entity',
  'relation',
  'proposition',
  'assertion',
  'definition',
  'source',
])
export type ObjectKind = z.infer<typeof objectKindSchema>

export const roleDefinitionSchema = z
  .object({
    label: z.string().trim().min(1).max(120),
    description: z.string().max(2_000).optional(),
    /** Entity or relation type keys accepted in this role. Empty means any. */
    accepts: z.array(definitionKeySchema).max(50).optional(),
    /** Restricts the kind of object accepted (assertion, source, relation, ...). */
    acceptsKinds: z.array(objectKindSchema).max(6).optional(),
    /** Literal value kinds accepted in this role. */
    acceptsValueKinds: z.array(valueKindSchema).max(15).optional(),
    cardinality: roleCardinalitySchema,
    /** Optional inverse label for navigation, e.g. "employees" for employer. */
    inverseLabel: z.string().max(120).optional(),
  })
  .refine(
    (role) =>
      !(role.acceptsValueKinds?.length && (role.accepts?.length || role.acceptsKinds?.length)),
    'A role accepts either object references or literal values, not both',
  )
export type RoleDefinition = z.infer<typeof roleDefinitionSchema>

export const propertyApplicabilitySchema = z.object({
  optional: z.boolean().optional(),
})

export const entityTypeBodySchema = z.object({
  parents: z.array(definitionKeySchema).max(20).default([]),
  abstract: z.boolean().optional(),
  /** Recommended/expected properties for entities of this type. */
  properties: z.record(definitionKeySchema, propertyApplicabilitySchema).optional(),
})
export type EntityTypeBody = z.infer<typeof entityTypeBodySchema>

export const relationTypeBodySchema = z.object({
  parents: z.array(definitionKeySchema).max(20).default([]),
  abstract: z.boolean().optional(),
  roles: z.record(z.string().regex(/^[a-z][a-zA-Z0-9_]*$/), roleDefinitionSchema),
  properties: z.record(definitionKeySchema, propertyApplicabilitySchema).optional(),
  /** Traversal may treat the roles in either order. It never invents transitivity. */
  symmetric: z.boolean().optional(),
  /** The relation can carry a validity interval in its existence assertion. */
  temporal: z.boolean().optional(),
})
export type RelationTypeBody = z.infer<typeof relationTypeBodySchema>

export const propertyBodySchema = z
  .object({
    valueKinds: z.array(valueKindSchema).min(1).max(15),
    cardinality: z.enum(['one', 'many']).default('one'),
    appliesTo: z.array(definitionKeySchema).max(50).optional(),
    allowedValues: z.array(z.string().max(500)).max(100).optional(),
    unit: z.string().max(40).optional(),
    /** Domain profile that requires this property for definite operations. */
    requiredFor: z.string().max(80).optional(),
  })
  .refine(
    (body) =>
      !body.allowedValues?.length ||
      body.valueKinds.every((kind) => kind === 'text' || kind === 'integer'),
    'allowedValues applies only to text or integer properties',
  )
export type PropertyBody = z.infer<typeof propertyBodySchema>

export interface DefinitionSeed {
  key: string
  kind: DefinitionKind
  label: string
  description: string
  aliases?: string[]
  status?: DefinitionStatus
  body: unknown
  note?: string
}

function validateSeed(seed: DefinitionSeed): DefinitionSeed {
  definitionKeySchema.parse(seed.key)
  if (seed.kind === 'entity_type') entityTypeBodySchema.parse(seed.body)
  if (seed.kind === 'relation_type') relationTypeBodySchema.parse(seed.body)
  if (seed.kind === 'property') propertyBodySchema.parse(seed.body)
  return { ...seed, status: seed.status ?? 'active' }
}

export function defineEntityType(input: {
  key: string
  label: string
  description: string
  parents?: string[]
  abstract?: boolean
  properties?: Record<string, { optional?: boolean }>
  aliases?: string[]
  note?: string
}): DefinitionSeed {
  return validateSeed({
    key: input.key,
    kind: 'entity_type',
    label: input.label,
    description: input.description,
    ...(input.aliases ? { aliases: input.aliases } : {}),
    ...(input.note ? { note: input.note } : {}),
    body: {
      parents: input.parents ?? [],
      ...(input.abstract ? { abstract: true } : {}),
      ...(input.properties ? { properties: input.properties } : {}),
    },
    status: 'active',
  })
}

export function defineRelationType(input: {
  key: string
  label: string
  description: string
  roles: Record<string, RoleDefinition>
  parents?: string[]
  abstract?: boolean
  properties?: Record<string, { optional?: boolean }>
  symmetric?: boolean
  temporal?: boolean
  aliases?: string[]
  note?: string
}): DefinitionSeed {
  return validateSeed({
    key: input.key,
    kind: 'relation_type',
    label: input.label,
    description: input.description,
    ...(input.aliases ? { aliases: input.aliases } : {}),
    ...(input.note ? { note: input.note } : {}),
    body: {
      parents: input.parents ?? [],
      roles: input.roles,
      ...(input.abstract ? { abstract: true } : {}),
      ...(input.properties ? { properties: input.properties } : {}),
      ...(input.symmetric ? { symmetric: true } : {}),
      ...(input.temporal ? { temporal: true } : {}),
    },
    status: 'active',
  })
}

export function defineProperty(input: {
  key: string
  label: string
  description: string
  valueKinds: z.infer<typeof valueKindSchema>[]
  cardinality?: 'one' | 'many'
  appliesTo?: string[]
  allowedValues?: string[]
  unit?: string
  requiredFor?: string
  aliases?: string[]
  note?: string
}): DefinitionSeed {
  return validateSeed({
    key: input.key,
    kind: 'property',
    label: input.label,
    description: input.description,
    ...(input.aliases ? { aliases: input.aliases } : {}),
    ...(input.note ? { note: input.note } : {}),
    body: {
      valueKinds: input.valueKinds,
      cardinality: input.cardinality ?? 'one',
      ...(input.appliesTo ? { appliesTo: input.appliesTo } : {}),
      ...(input.allowedValues ? { allowedValues: input.allowedValues } : {}),
      ...(input.unit ? { unit: input.unit } : {}),
      ...(input.requiredFor ? { requiredFor: input.requiredFor } : {}),
    },
    status: 'active',
  })
}

export function isRoleDefinition(value: unknown): value is RoleDefinition {
  return roleDefinitionSchema.safeParse(value).success
}

export function inheritedPropertyKeys(
  typeKey: string,
  catalog: ReadonlyMap<string, { kind: DefinitionKind; body: unknown }>,
  seen = new Set<string>(),
): Set<string> {
  const result = new Set<string>()
  if (seen.has(typeKey)) return result
  seen.add(typeKey)
  const definition = catalog.get(typeKey)
  if (!definition) return result
  if (definition.kind === 'entity_type') {
    const parsed = entityTypeBodySchema.safeParse(definition.body)
    if (!parsed.success) return result
    for (const parent of parsed.data.parents) {
      for (const key of inheritedPropertyKeys(parent, catalog, seen)) result.add(key)
    }
    for (const key of Object.keys(parsed.data.properties ?? {})) result.add(key)
  }
  return result
}
