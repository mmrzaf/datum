import {
  type DefinitionSeed,
  entityTypeBodySchema,
  propertyBodySchema,
  relationTypeBodySchema,
} from '@datum/contracts'
import type { DefinitionIssue } from '@datum/kernel'

/** Validate the complete seed vocabulary before it is written to a database. */
export function validateSeedSet(seeds: readonly DefinitionSeed[]): DefinitionIssue[] {
  const issues: DefinitionIssue[] = []
  const byKey = new Map(seeds.map((seed) => [seed.key, seed]))
  if (byKey.size !== seeds.length) {
    issues.push({ severity: 'error', code: 'DUPLICATE_KEY', message: 'Duplicate definition keys' })
  }

  const checkRefs = (
    keys: readonly string[] | undefined,
    path: string,
    allowed: Array<DefinitionSeed['kind']>,
  ) => {
    for (const key of keys ?? []) {
      const target = byKey.get(key)
      if (!target) {
        issues.push({
          severity: 'error',
          code: 'UNKNOWN_REFERENCE',
          message: `Unknown definition ${key}`,
          path: `${path} → ${key}`,
        })
      } else if (!allowed.includes(target.kind)) {
        issues.push({
          severity: 'error',
          code: 'WRONG_KIND',
          message: `${key} is a ${target.kind} in ${path}`,
          path,
        })
      }
    }
  }

  for (const seed of seeds) {
    if (seed.kind === 'entity_type') {
      const body = entityTypeBodySchema.parse(seed.body)
      checkRefs(body.parents, `${seed.key}.parents`, ['entity_type'])
      checkRefs(Object.keys(body.properties ?? {}), `${seed.key}.properties`, ['property'])
    } else if (seed.kind === 'relation_type') {
      const body = relationTypeBodySchema.parse(seed.body)
      checkRefs(body.parents, `${seed.key}.parents`, ['relation_type'])
      checkRefs(Object.keys(body.properties ?? {}), `${seed.key}.properties`, ['property'])
      for (const [roleKey, role] of Object.entries(body.roles)) {
        checkRefs(role.accepts, `${seed.key}.roles.${roleKey}`, ['entity_type', 'relation_type'])
      }
    } else {
      const body = propertyBodySchema.parse(seed.body)
      checkRefs(body.appliesTo, `${seed.key}.appliesTo`, ['entity_type', 'relation_type'])
    }
  }

  // Inheritance cycle detection over the complete candidate set.
  const state = new Map<string, 'visiting' | 'done'>()
  const visit = (key: string, path: string[]) => {
    if (state.get(key) === 'done') return
    if (state.get(key) === 'visiting') {
      throw new Error(`Inheritance cycle: ${[...path, key].join(' → ')}`)
    }
    state.set(key, 'visiting')
    const seed = byKey.get(key)
    if (seed && (seed.kind === 'entity_type' || seed.kind === 'relation_type')) {
      const body =
        seed.kind === 'entity_type'
          ? entityTypeBodySchema.parse(seed.body)
          : relationTypeBodySchema.parse(seed.body)
      for (const parent of body.parents) visit(parent, [...path, key])
    }
    state.set(key, 'done')
  }
  try {
    for (const seed of seeds) visit(seed.key, [])
  } catch (error) {
    issues.push({
      severity: 'error',
      code: 'INHERITANCE_CYCLE',
      message: error instanceof Error ? error.message : 'Inheritance cycle',
    })
  }

  return issues
}
