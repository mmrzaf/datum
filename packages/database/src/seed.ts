import { randomUUID } from 'node:crypto'
import type { JsonValue } from '@datum/contracts'
import { SEED_DEFINITIONS, validateSeedSet } from '@datum/ontology'
import { sql } from 'kysely'
import type { DatabaseHandle } from './connection.js'
import { uuidv5 } from './ids.js'

export interface SeedReport {
  inserted: number
  skipped: number
  changesetId: string
}

/**
 * Seed only missing core definitions. An existing definition is never
 * overwritten: owner revisions and historical meaning take precedence over a
 * software upgrade. New seed keys are added idempotently.
 */
export async function seedCoreOntology(handle: DatabaseHandle): Promise<SeedReport> {
  const { db } = handle
  const issues = validateSeedSet(SEED_DEFINITIONS).filter((issue) => issue.severity === 'error')
  if (issues.length) {
    throw new Error(`Core ontology is invalid: ${issues.map((issue) => issue.message).join('; ')}`)
  }

  const seedId = uuidv5('changeset:core-ontology-v1')
  let changeset = await db
    .selectFrom('changesets')
    .select(['id'])
    .where('id', '=', seedId)
    .executeTakeFirst()
  if (!changeset) {
    try {
      await db
        .insertInto('changesets')
        .values({
          id: seedId,
          actor_id: null,
          kind: 'seed',
          idempotency_key: 'core-ontology-v1',
          request_hash: null,
          committed_seq: '0',
          note: 'Core ontology seed',
          metadata: JSON.stringify({ seed: true }),
          result: JSON.stringify({}),
        })
        .execute()
      changeset = { id: seedId }
    } catch {
      changeset = { id: seedId }
    }
  }

  let inserted = 0
  let skipped = 0
  await db.transaction().execute(async (tx) => {
    for (const seed of SEED_DEFINITIONS) {
      const existing = await tx
        .selectFrom('definitions')
        .select(['id'])
        .where('key', '=', seed.key)
        .executeTakeFirst()
      if (existing) {
        skipped += 1
        continue
      }
      const definitionId = uuidv5(`definition:${seed.key}`)
      const revisionId = uuidv5(`definition-revision:${seed.key}:1`)
      await tx
        .insertInto('objects')
        .values({ id: definitionId, kind: 'definition' })
        .onConflict((conflict) => conflict.doNothing())
        .execute()
      await tx
        .insertInto('definitions')
        .values({
          id: definitionId,
          kind: seed.kind,
          key: seed.key,
          namespace: seed.key.split('.')[0] ?? 'core',
          created_changeset_id: changeset.id,
        })
        .execute()
      await tx
        .insertInto('definition_revisions')
        .values({
          id: revisionId,
          definition_id: definitionId,
          revision: 1,
          label: seed.label,
          description: seed.description,
          aliases: seed.aliases ?? [],
          status: seed.status ?? 'active',
          body: JSON.stringify(seed.body),
          author_id: null,
          note: seed.note ?? 'Seeded core definition',
          changeset_id: changeset.id,
        })
        .execute()
      inserted += 1
    }
  })
  return { inserted, skipped, changesetId: changeset.id }
}

export async function seedDefaultViews(handle: DatabaseHandle): Promise<number> {
  const existing = await handle.db
    .selectFrom('saved_queries')
    .select(({ fn }) => fn.countAll<string>().as('count'))
    .executeTakeFirst()
  if (Number(existing?.count ?? '0') > 0) return 0
  const views = [
    {
      name: 'People',
      description: 'Everyone you have recorded as a person.',
      typeKey: 'core.person',
      kind: 'entity',
    },
    {
      name: 'Projects',
      description: 'Projects across every stage.',
      typeKey: 'core.project',
      kind: 'entity',
    },
    {
      name: 'Ideas',
      description: 'Ideas, possibilities and opportunities.',
      typeKey: 'core.idea',
      kind: 'entity',
    },
    {
      name: 'Concepts and skills',
      description: 'Concepts and practical skills in your vocabulary.',
      typeKey: 'core.concept',
      kind: 'entity',
    },
  ] as const
  for (const view of views) {
    const query =
      view.kind === 'entity'
        ? {
            version: 1,
            patterns: [
              { kind: 'entity', bind: 'item', types: [view.typeKey], includeSubtypes: true },
            ],
            select: [
              { kind: 'object', term: { kind: 'var', name: 'item' }, as: 'item' },
              { kind: 'label', term: { kind: 'var', name: 'item' }, as: 'name' },
              { kind: 'types', term: { kind: 'var', name: 'item' }, as: 'types' },
            ],
            orderBy: [{ by: 'name', direction: 'asc' }],
            limit: 200,
          }
        : {}
    await handle.db
      .insertInto('saved_queries')
      .values({
        id: randomUUID(),
        name: view.name,
        description: view.description,
        query: JSON.stringify(query),
        presentation: JSON.stringify({ type: 'table' }),
      })
      .execute()
  }
  return views.length
}

export async function setSetting(
  handle: DatabaseHandle,
  key: string,
  value: JsonValue,
): Promise<void> {
  const encoded = JSON.stringify(value)
  await handle.db
    .insertInto('app_settings')
    .values({ key, value: encoded })
    .onConflict((conflict) =>
      conflict.column('key').doUpdateSet({ value: encoded, updated_at: sql`now()` }),
    )
    .execute()
}

export async function getSetting<T extends JsonValue>(
  handle: DatabaseHandle,
  key: string,
): Promise<T | null> {
  const row = await handle.db
    .selectFrom('app_settings')
    .select('value')
    .where('key', '=', key)
    .executeTakeFirst()
  return (row?.value as T | undefined) ?? null
}
