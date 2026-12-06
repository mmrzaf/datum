import {
  type DefinitionKind,
  type DefinitionStatus,
  entityTypeBodySchema,
  propertyBodySchema,
  type RoleDefinition,
  relationTypeBodySchema,
} from '@datum/contracts'

export interface CatalogEntry {
  key: string
  kind: DefinitionKind
  status: DefinitionStatus
  body: unknown
  label: string
}

export type Catalog = ReadonlyMap<string, CatalogEntry>

export interface DefinitionIssue {
  severity: 'error' | 'warning'
  code: string
  message: string
  path?: string
}

export interface ParsedBodies {
  entity?: ReturnType<typeof entityTypeBodySchema.parse>
  relation?: ReturnType<typeof relationTypeBodySchema.parse>
  property?: ReturnType<typeof propertyBodySchema.parse>
}

export function parseDefinitionBody(kind: DefinitionKind, body: unknown): ParsedBodies {
  if (kind === 'entity_type') return { entity: entityTypeBodySchema.parse(body) }
  if (kind === 'relation_type') return { relation: relationTypeBodySchema.parse(body) }
  return { property: propertyBodySchema.parse(body) }
}

export interface DefinitionCandidate {
  key: string
  kind: DefinitionKind
  label: string
  body: unknown
  status?: DefinitionStatus
}

export function validateDefinitionCandidate(
  candidate: DefinitionCandidate,
  catalog: Catalog,
): DefinitionIssue[] {
  const issues: DefinitionIssue[] = []
  const existing = catalog.get(candidate.key)
  if (existing) {
    issues.push({
      severity: 'error',
      code: 'KEY_EXISTS',
      message: `The key ${candidate.key} already exists. Revise that definition instead.`,
    })
  }

  let parsed: ParsedBodies
  try {
    parsed = parseDefinitionBody(candidate.kind, candidate.body)
  } catch (error) {
    issues.push({
      severity: 'error',
      code: 'INVALID_BODY',
      message: error instanceof Error ? error.message : 'The definition body is invalid',
    })
    return issues
  }

  const checkTypeKeys = (
    keys: readonly string[] | undefined,
    path: string,
    expected: DefinitionKind,
  ) => {
    for (const key of keys ?? []) {
      const referenced = catalog.get(key)
      if (!referenced) {
        issues.push({
          severity: 'error',
          code: 'UNKNOWN_TYPE',
          message: `Unknown ${expected} ${key}`,
          path,
        })
        continue
      }
      if (referenced.kind !== expected) {
        issues.push({
          severity: 'error',
          code: 'WRONG_KIND',
          message: `${key} is a ${referenced.kind}, not a ${expected}`,
          path,
        })
      }
      if (referenced.status === 'retired') {
        issues.push({
          severity: 'error',
          code: 'RETIRED_PARENT',
          message: `${key} is retired and cannot be referenced by a new or revised definition`,
          path,
        })
      } else if (referenced.status === 'deprecated') {
        issues.push({
          severity: 'warning',
          code: 'DEPRECATED_PARENT',
          message: `${key} is deprecated but is still referenced`,
          path,
        })
      }
    }
  }

  const checkObjectTypeKeys = (keys: readonly string[] | undefined, path: string) => {
    for (const key of keys ?? []) {
      const referenced = catalog.get(key)
      if (!referenced) {
        issues.push({
          severity: 'error',
          code: 'UNKNOWN_TYPE',
          message: `Unknown type ${key}`,
          path,
        })
        continue
      }
      if (referenced.kind !== 'entity_type' && referenced.kind !== 'relation_type') {
        issues.push({
          severity: 'error',
          code: 'WRONG_KIND',
          message: `${key} is not an entity or relation type`,
          path,
        })
      }
    }
  }

  if (parsed.entity) {
    checkTypeKeys(parsed.entity.parents, 'parents', 'entity_type')
    checkTypeKeys(Object.keys(parsed.entity.properties ?? {}), 'properties', 'property')
    issues.push(...detectCycle(candidate, catalog))
  }

  if (parsed.relation) {
    checkTypeKeys(parsed.relation.parents, 'parents', 'relation_type')
    checkTypeKeys(Object.keys(parsed.relation.properties ?? {}), 'properties', 'property')
    const roleEntries = Object.entries(parsed.relation.roles)
    if (roleEntries.length < 2 && !parsed.relation.abstract) {
      issues.push({
        severity: 'warning',
        code: 'FEW_ROLES',
        message: 'A concrete relation type normally has at least two roles',
      })
    }
    for (const [roleKey, role] of roleEntries) {
      checkObjectTypeKeys(role.accepts, `roles.${roleKey}.accepts`)
    }
    issues.push(...detectInheritedRoleConflicts(candidate, parsed.relation, catalog))
    if (parsed.relation.symmetric) {
      const cardinalities = roleEntries.map(([, role]) => role.cardinality)
      if (roleEntries.length !== 2 || cardinalities.some((cardinality) => cardinality === 'many')) {
        issues.push({
          severity: 'warning',
          code: 'SYMMETRY_SHAPE',
          message: 'Symmetric relations are clearest with exactly two one-to-one roles',
        })
      }
    }
    issues.push(...detectCycle(candidate, catalog))
  }

  if (parsed.property) {
    checkObjectTypeKeys(parsed.property.appliesTo, 'appliesTo')
    if (parsed.property.allowedValues?.length) {
      const duplicates = parsed.property.allowedValues.filter(
        (value, index, all) => all.indexOf(value) !== index,
      )
      if (duplicates.length) {
        issues.push({
          severity: 'warning',
          code: 'DUPLICATE_ALLOWED_VALUE',
          message: `Duplicate allowed values: ${duplicates.join(', ')}`,
        })
      }
    }
  }

  return issues
}

function detectInheritedRoleConflicts(
  candidate: DefinitionCandidate,
  parsed: ReturnType<typeof relationTypeBodySchema.parse>,
  catalog: Catalog,
): DefinitionIssue[] {
  const issues: DefinitionIssue[] = []
  const inherited = new Map<string, Map<string, string>>()
  for (const parent of parsed.parents) {
    const parentEntry = catalog.get(parent)
    if (parentEntry?.kind !== 'relation_type') continue
    for (const [roleKey, role] of rolesForRelationType(parent, catalog)) {
      const byParent = inherited.get(roleKey) ?? new Map<string, string>()
      byParent.set(parent, JSON.stringify(role))
      inherited.set(roleKey, byParent)
    }
  }
  for (const [roleKey, byParent] of inherited) {
    if (Object.hasOwn(parsed.roles, roleKey)) continue
    const distinct = new Set(byParent.values())
    if (distinct.size > 1) {
      issues.push({
        severity: 'error',
        code: 'CONFLICTING_INHERITED_ROLE',
        message: `${candidate.key} inherits conflicting definitions of role ${roleKey} from ${[...byParent.keys()].join(', ')}. Define the role explicitly or use one parent.`,
        path: `roles.${roleKey}`,
      })
    }
  }
  return issues
}

function detectCycle(candidate: DefinitionCandidate, catalog: Catalog): DefinitionIssue[] {
  const parsed = parseDefinitionBody(candidate.kind, candidate.body)
  const parents = parsed.entity?.parents ?? parsed.relation?.parents ?? []
  const visiting = new Set<string>()
  const visited = new Set<string>()

  const walk = (key: string, path: string[]): string[] | null => {
    if (key === candidate.key) return [...path, key]
    if (visited.has(key)) return null
    if (visiting.has(key)) return [...path, key]
    const entry = key === candidate.key ? undefined : catalog.get(key)
    if (!entry) return null
    const entryParsed = parseDefinitionBody(entry.kind, entry.body)
    const next = entryParsed.entity?.parents ?? entryParsed.relation?.parents ?? []
    visiting.add(key)
    for (const parent of next) {
      const cycle = walk(parent, [...path, key])
      if (cycle) return cycle
    }
    visiting.delete(key)
    visited.add(key)
    return null
  }

  for (const parent of parents) {
    const cycle = walk(parent, [candidate.key])
    if (cycle) {
      return [
        {
          severity: 'error',
          code: 'INHERITANCE_CYCLE',
          message: `Inheritance cycle: ${cycle.join(' → ')}`,
          path: 'parents',
        },
      ]
    }
  }
  return []
}

/** All ancestor keys including the type itself when includeSelf is true. */
export function typeClosure(key: string, catalog: Catalog, includeSelf = true): string[] {
  const result = new Set<string>()
  const visit = (current: string) => {
    if (result.has(current)) return
    result.add(current)
    const entry = catalog.get(current)
    if (!entry) return
    if (entry.kind !== 'entity_type' && entry.kind !== 'relation_type') return
    const parsed = parseDefinitionBody(entry.kind, entry.body)
    const parents = parsed.entity?.parents ?? parsed.relation?.parents ?? []
    for (const parent of parents) visit(parent)
  }
  visit(key)
  if (!includeSelf) result.delete(key)
  return [...result]
}

/** All subtype keys that inherit from this type, including itself. */
export function typeDescendants(key: string, catalog: Catalog): string[] {
  const result: string[] = []
  for (const candidate of catalog.keys()) {
    if (candidate === key || isSubtypeOf(candidate, key, catalog)) result.push(candidate)
  }
  return result.sort()
}

export function isSubtypeOf(key: string, ancestorKey: string, catalog: Catalog): boolean {
  return typeClosure(key, catalog).includes(ancestorKey)
}

/** Roles are inherited from parent relation types; a child may refine a role. */
export function rolesForRelationType(key: string, catalog: Catalog): Map<string, RoleDefinition> {
  const result = new Map<string, RoleDefinition>()
  const visiting = new Set<string>()
  const visit = (current: string) => {
    if (visiting.has(current)) return
    const entry = catalog.get(current)
    if (entry?.kind !== 'relation_type') return
    visiting.add(current)
    const parsed = relationTypeBodySchema.parse(entry.body)
    for (const parent of parsed.parents) visit(parent)
    for (const [roleKey, role] of Object.entries(parsed.roles)) {
      result.set(roleKey, role)
    }
    visiting.delete(current)
  }
  visit(key)
  return result
}

export function propertiesForType(
  key: string,
  catalog: Catalog,
): Map<string, { optional: boolean }> {
  const result = new Map<string, { optional: boolean }>()
  const visiting = new Set<string>()
  const visit = (current: string) => {
    if (visiting.has(current)) return
    const entry = catalog.get(current)
    if (!entry) return
    visiting.add(current)
    if (entry.kind === 'entity_type') {
      const parsed = entityTypeBodySchema.parse(entry.body)
      for (const parent of parsed.parents) visit(parent)
      for (const [propertyKey, applicability] of Object.entries(parsed.properties ?? {})) {
        result.set(propertyKey, { optional: applicability.optional === true })
      }
    } else if (entry.kind === 'relation_type') {
      const parsed = relationTypeBodySchema.parse(entry.body)
      for (const parent of parsed.parents) visit(parent)
      for (const [propertyKey, applicability] of Object.entries(parsed.properties ?? {})) {
        result.set(propertyKey, { optional: applicability.optional === true })
      }
    }
    visiting.delete(current)
  }
  visit(key)
  return result
}

export function isEntityType(key: string, catalog: Catalog): boolean {
  return catalog.get(key)?.kind === 'entity_type'
}

export function isRelationType(key: string, catalog: Catalog): boolean {
  return catalog.get(key)?.kind === 'relation_type'
}

export function isProperty(key: string, catalog: Catalog): boolean {
  return catalog.get(key)?.kind === 'property'
}

export function propertyBody(key: string, catalog: Catalog) {
  const entry = catalog.get(key)
  if (entry?.kind !== 'property') return null
  return propertyBodySchema.parse(entry.body)
}
