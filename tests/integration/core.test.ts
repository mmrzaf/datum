import {
  captureSource,
  getObjectDetail,
  runCommands,
  type ServiceContext,
} from '@datum/application'
import type { DatabaseHandle } from '@datum/database'
import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { resetWorld, resetWorldInPlace, type TestWorld } from '../helpers/testdb'

let handle: DatabaseHandle
let world: TestWorld

beforeAll(async () => {
  world = await resetWorld()
  handle = world.handle
})

beforeEach(async () => {
  world = await resetWorldInPlace(handle)
})

afterAll(async () => {
  await handle.close()
})

async function worldContext(): Promise<ServiceContext> {
  return world.context
}

describe('capture and command integration', () => {
  it('saves a source durably and replays idempotent captures', async () => {
    const context = await worldContext()
    const first = await captureSource(context, {
      text: 'Met Daniel today. He develops embedded systems.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'capture-1',
    })
    const second = await captureSource(context, {
      text: 'Met Daniel today. He develops embedded systems.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'capture-1',
    })
    expect(second.idempotentReplay).toBe(true)
    expect(second.sourceId).toBe(first.sourceId)
    const source = await handle.db
      .selectFrom('sources')
      .selectAll()
      .where('id', '=', first.sourceId)
      .executeTakeFirstOrThrow()
    const revision = await handle.db
      .selectFrom('source_revisions')
      .selectAll()
      .where('id', '=', first.sourceRevisionId)
      .executeTakeFirstOrThrow()
    expect(source.title).toContain('Met Daniel')
    expect(revision.content_text).toContain('embedded systems')
  })

  it('keeps the time a capture was written and refuses one from the future', async () => {
    const context = await worldContext()
    const written = await captureSource(context, {
      text: 'Wrote this on the train without signal.',
      sourceKind: 'capture',
      interpret: false,
      recordedAt: '2025-03-04T08:15:00+01:00',
      idempotencyKey: 'offline-capture',
    })
    const revision = await handle.db
      .selectFrom('source_revisions')
      .select('metadata')
      .where('id', '=', written.sourceRevisionId)
      .executeTakeFirstOrThrow()
    expect((revision.metadata as { recordedAt: string }).recordedAt).toBe(
      '2025-03-04T07:15:00.000Z',
    )
    await expect(
      captureSource(context, {
        text: 'A note from tomorrow.',
        sourceKind: 'capture',
        interpret: false,
        recordedAt: new Date(Date.now() + 86_400_000).toISOString(),
        idempotencyKey: 'future-capture',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' })
  })

  it('coordinates concurrent idempotent captures and commands', async () => {
    const context = await worldContext()
    const [left, right] = await Promise.all([
      captureSource(context, {
        text: 'A concurrent capture.',
        sourceKind: 'capture',
        interpret: false,
        idempotencyKey: 'concurrent-capture',
      }),
      captureSource(context, {
        text: 'A concurrent capture.',
        sourceKind: 'capture',
        interpret: false,
        idempotencyKey: 'concurrent-capture',
      }),
    ])
    expect(left.sourceId).toBe(right.sourceId)
    expect(left.sourceRevisionId).toBe(right.sourceRevisionId)
    const sources = await handle.db
      .selectFrom('sources')
      .select(({ fn }) => fn.countAll<string>().as('count'))
      .executeTakeFirstOrThrow()
    expect(Number(sources.count)).toBe(1)

    const commands = [
      {
        kind: 'createEntity' as const,
        label: 'Concurrent entity',
        typeKeys: ['core.person'],
      },
    ]
    const [first, second] = await Promise.all([
      runCommands(context, { commands, idempotencyKey: 'concurrent-command' }),
      runCommands(context, { commands, idempotencyKey: 'concurrent-command' }),
    ])
    expect(first.changesetId).toBe(second.changesetId)
    const entities = await handle.db
      .selectFrom('entities')
      .select(({ fn }) => fn.countAll<string>().as('count'))
      .executeTakeFirstOrThrow()
    // Owner plus the one command-created entity.
    expect(Number(entities.count)).toBe(2)
  })

  it('integrates an entity, a relation and evidence atomically', async () => {
    const context = await worldContext()
    const source = await captureSource(context, {
      text: 'Met Daniel today. He develops embedded systems.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'capture-2',
    })
    const created = await runCommands(context, {
      idempotencyKey: 'commands-1',
      commands: [
        {
          kind: 'createEntity',
          label: 'Daniel',
          typeKeys: ['core.person'],
          aliases: ['Daniel Fischer'],
        },
        { kind: 'createEntity', label: 'Embedded systems', typeKeys: ['core.skill'] },
      ],
    })
    const daniel = created.affectedObjects.find((object) => object.label === 'Daniel')
    const skill = created.affectedObjects.find((object) => object.label === 'Embedded systems')
    expect(daniel).toBeDefined()
    expect(skill).toBeDefined()
    await runCommands(context, {
      idempotencyKey: 'commands-2',
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.expertise',
          roles: { person: { entityId: daniel!.id }, skill: { entityId: skill!.id } },
          basis: 'reported',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
          evidence: [
            {
              sourceRevisionId: source.sourceRevisionId,
              excerpt: 'He develops embedded systems',
              relation: 'supports',
            },
          ],
        },
      ],
    })
    const detail = await getObjectDetail(context, daniel!.id)
    expect(detail?.relations).toHaveLength(1)
    expect(detail?.relations[0]?.typeKey).toBe('core.expertise')
    expect(detail?.relations[0]?.roles.length).toBeGreaterThanOrEqual(2)
    const evidence = await handle.db.selectFrom('evidence').selectAll().execute()
    expect(evidence.length).toBeGreaterThan(0)
    expect(evidence[0]?.excerpt).toBe('He develops embedded systems')
  })

  it('rejects an unsupported evidence quote without partial integration', async () => {
    const context = await worldContext()
    const source = await captureSource(context, {
      text: 'Met Daniel today.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'capture-3',
    })
    const before = await handle.db.selectFrom('relations').selectAll().execute()
    await expect(
      runCommands(context, {
        idempotencyKey: 'commands-3',
        commands: [
          { kind: 'createEntity', label: 'Daniel', typeKeys: ['core.person'] },
          { kind: 'createEntity', label: 'Embedded systems', typeKeys: ['core.skill'] },
        ],
      }),
    ).resolves.toBeDefined()
    const aliases = await handle.db
      .selectFrom('identity_aliases')
      .select(['entity_id', 'label'])
      .where('label', 'in', ['Daniel', 'Embedded systems'])
      .execute()
    const danielId = aliases.find((alias) => alias.label === 'Daniel')?.entity_id
    const skillId = aliases.find((alias) => alias.label === 'Embedded systems')?.entity_id
    expect(danielId).toBeDefined()
    expect(skillId).toBeDefined()
    await expect(
      runCommands(context, {
        idempotencyKey: 'commands-4',
        commands: [
          {
            kind: 'recordRelation',
            typeKey: 'core.expertise',
            roles: { person: { entityId: danielId! }, skill: { entityId: skillId! } },
            basis: 'reported',
            status: 'accepted',
            modality: 'actual',
            polarity: 'positive',
            evidence: [
              {
                sourceRevisionId: source.sourceRevisionId,
                excerpt: 'This quote is not in the source',
                relation: 'supports',
              },
            ],
          },
        ],
      }),
    ).rejects.toThrow(/quote could not be found/i)
    expect(await handle.db.selectFrom('relations').selectAll().execute()).toEqual(before)
  })

  it('classifies an existing entity that has no accepted classification', async () => {
    const context = await worldContext()
    const created = await runCommands(context, {
      idempotencyKey: 'commands-classify-1',
      commands: [{ kind: 'createEntity', label: 'Unclassified thing', typeKeys: [] }],
    })
    const entityId = created.affectedObjects.find((object) => object.kind === 'entity')?.id
    expect(entityId).toBeDefined()
    await runCommands(context, {
      idempotencyKey: 'commands-classify-2',
      commands: [
        {
          kind: 'classifyEntity',
          subjectId: entityId!,
          typeKey: 'core.organization',
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    })
    const types = await sql<{ key: string }>`
      SELECT d.key FROM propositions p
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN definitions d ON d.id = p.definition_id
      WHERE p.kind='classification' AND p.subject_id=${entityId!}
        AND ar.status='accepted' AND ar.polarity='positive'
    `.execute(handle.db)
    expect(types.rows.map((row) => row.key)).toContain('core.organization')
  })

  it('removes durable jobs and derived vectors when a source is permanently deleted', async () => {
    const context = await worldContext()
    const captured = await captureSource(context, {
      text: 'A source that will be permanently deleted.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'delete-source-cleanup',
    })
    const run = await handle.db
      .insertInto('ingestion_runs')
      .values({
        source_id: captured.sourceId,
        source_revision_id: captured.sourceRevisionId,
        title: 'Delete cleanup',
        prompt_version: 'test',
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    await handle.db
      .insertInto('jobs')
      .values({
        kind: 'foundation.run',
        dedupe_key: `foundation:${run.id}`,
        payload: JSON.stringify({ runId: run.id }),
      })
      .execute()
    await handle.db
      .insertInto('embeddings')
      .values({
        owner_kind: 'source_revision',
        owner_id: captured.sourceRevisionId,
        model: 'test-model',
        dimensions: 2,
        vector: [1, 0],
        content_hash: 'delete-cleanup',
      })
      .execute()
    await runCommands(context, {
      idempotencyKey: 'delete-source-cleanup-command',
      commands: [
        {
          kind: 'deleteObject',
          objectId: captured.sourceId,
          mode: 'cascade',
          confirmDependents: true,
          reason: 'Test permanent deletion cleanup',
        },
      ],
    })
    const jobs = await sql<{ count: string }>`
      SELECT count(*)::text AS count FROM jobs WHERE dedupe_key = ${`foundation:${run.id}`}
    `.execute(handle.db)
    const runs = await sql<{ count: string }>`
      SELECT count(*)::text AS count FROM ingestion_runs WHERE id = ${run.id}
    `.execute(handle.db)
    const embeddings = await sql<{ count: string }>`
      SELECT count(*)::text AS count FROM embeddings WHERE owner_id = ${captured.sourceRevisionId}
    `.execute(handle.db)
    expect(jobs.rows[0]?.count).toBe('0')
    expect(runs.rows[0]?.count).toBe('0')
    expect(embeddings.rows[0]?.count).toBe('0')
  })

  it('keeps an object detail projection coherent across claims and history', async () => {
    const context = await worldContext()
    const result = await runCommands(context, {
      idempotencyKey: 'commands-5',
      commands: [
        {
          kind: 'createEntity',
          label: 'Rust',
          typeKeys: ['core.concept'],
          description: 'A systems programming language.',
        },
      ],
    })
    const id = result.affectedObjects.find((object) => object.kind === 'entity')!.id
    const detail = await getObjectDetail(context, id)
    expect(detail?.object.label).toBe('Rust')
    expect(detail?.properties.some((claim) => claim.propertyKey === 'core.description')).toBe(true)
    expect(detail?.assertions.length).toBeGreaterThan(0)
    expect(detail?.history.length).toBeGreaterThan(0)
    const types = await sql<{ key: string }>`
      SELECT d.key FROM propositions p
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN definitions d ON d.id = p.definition_id
      WHERE p.kind='classification' AND p.subject_id=${id}
    `.execute(handle.db)
    expect(types.rows.map((row) => row.key)).toContain('core.concept')
  })
})
