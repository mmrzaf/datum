import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { captureSource } from '@datum/application'
import type { DatabaseHandle } from '@datum/database'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { applyImport, exportArchive } from '../../apps/server/src/archive'
import type { AppConfig } from '../../apps/server/src/config'
import { resetWorld, resetWorldInPlace, TEST_DATABASE_URL, type TestWorld } from '../helpers/testdb'

let handle: DatabaseHandle
let world: TestWorld
let config: AppConfig
let artifactRoot: string

beforeAll(async () => {
  world = await resetWorld()
  handle = world.handle
  artifactRoot = await mkdtemp(path.join(tmpdir(), 'datum-archive-test-'))
  config = {
    nodeEnv: 'test',
    databaseUrl: TEST_DATABASE_URL,
    appOrigin: 'http://127.0.0.1:3000',
    host: '127.0.0.1',
    port: 3000,
    timezone: 'UTC',
    locale: 'en',
    baseCurrency: 'EUR',
    artifactRoot,
    ai: {
      provider: 'none',
      baseUrl: 'http://127.0.0.1:11434/v1',
      location: 'local',
      model: '',
      apiKey: '',
      headers: {},
      embeddingModel: '',
      timeoutMs: 10_000,
      extractionTemperature: 0.1,
      conversationMaxSteps: 8,
    },
    maxRequestBytes: 8_388_608,
    queryTimeoutMs: 15_000,
    queryMaxRows: 500,
    graphMaxNodes: 150,
    logLevel: 'silent',
    cookieSecure: false,
    trustProxy: false,
    autoMigrate: false,
    version: '1.0.0',
    webDist: path.join(artifactRoot, 'no-web'),
  }
})
beforeEach(async () => {
  world = await resetWorldInPlace(handle)
})
afterAll(async () => {
  await handle.close()
})

describe('portable export and import', () => {
  it('round-trips canonical records, definitions, sources and evidence', async () => {
    const capture = await import('@datum/application').then(({ captureSource }) =>
      captureSource(world.context, {
        text: 'A portable fact about Daniel and embedded systems.',
        sourceKind: 'capture',
        interpret: false,
        idempotencyKey: 'archive-capture',
      }),
    )
    await import('@datum/application').then(({ runCommands }) =>
      runCommands(world.context, {
        idempotencyKey: 'archive-command',
        commands: [
          { kind: 'createEntity', label: 'Portable Daniel', typeKeys: ['core.person'] },
          {
            kind: 'createTask',
            label: 'Portable task',
            due: '2027-01-01',
          },
        ],
      }),
    )
    await handle.db
      .updateTable('sources')
      .set({ last_opened_at: new Date() })
      .where('id', '=', capture.sourceId)
      .execute()
    const archive = await exportArchive(handle, config)
    expect(archive.manifest.format).toBe('datum-export')
    expect(archive.manifest.counts.entities).toBeGreaterThan(0)
    expect(archive.manifest.counts.sources).toBeGreaterThan(0)
    const exported = unzipSync(archive.buffer)
    const sourceRows = strFromU8(exported['data/sources.jsonl'] ?? new Uint8Array())
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(sourceRows.length).toBeGreaterThan(0)
    expect(sourceRows.every((row) => !('last_opened_at' in row))).toBe(true)
    const beforeObjects = await handle.db.selectFrom('objects').selectAll().execute()
    const beforeDefinitions = await handle.db.selectFrom('definitions').selectAll().execute()

    await resetWorldInPlace(handle)
    const orphanPath = path.join(artifactRoot, 'files', 'zz', 'orphan')
    await mkdir(path.dirname(orphanPath), { recursive: true })
    await writeFile(orphanPath, 'not part of the archive')
    const imported = await applyImport(handle, config, world.ownerId, archive.buffer)
    await expect(stat(orphanPath)).rejects.toThrow()
    expect(imported.imported.objects).toBe(beforeObjects.length)
    expect(imported.imported.definitions).toBe(beforeDefinitions.length)
    const restoredSources = await handle.db.selectFrom('sources').select('last_opened_at').execute()
    expect(restoredSources.every((source) => source.last_opened_at === null)).toBe(true)
    const afterCapture = await handle.db
      .selectFrom('source_revisions')
      .selectAll()
      .where('id', '=', capture.sourceRevisionId)
      .executeTakeFirst()
    expect(afterCapture?.content_text).toContain('portable fact')
    const settings = await handle.db.selectFrom('app_settings').selectAll().execute()
    expect(settings.some((setting) => setting.key === 'owner_entity_id')).toBe(true)
    const afterImport = await import('@datum/application').then(({ runCommands }) =>
      runCommands(world.context, {
        idempotencyKey: 'archive-post-import-command',
        commands: [{ kind: 'createEntity', label: 'After import', typeKeys: ['core.person'] }],
      }),
    )
    expect(afterImport.status).toBe('committed')
  })

  it('carries the conversation and the portrait', async () => {
    const { db } = handle
    const note = await captureSource(world.context, {
      text: 'The allotment keeps me calm.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'archive-conversation',
    })
    const asked = await db
      .insertInto('conversation_messages')
      .values({
        role: 'owner',
        content: 'The allotment keeps me calm.',
        keeping: 'kept',
        source_id: note.sourceId,
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    await db
      .insertInto('conversation_messages')
      .values({ role: 'datum', content: 'It sounds like it.', reply_to: asked.id })
      .execute()
    const line = await db
      .insertInto('portrait_lines')
      .values({ theme: 'matters', content: 'The allotment keeps you calm.' })
      .returning('id')
      .executeTakeFirstOrThrow()
    await db
      .insertInto('portrait_evidence')
      .values({
        line_id: line.id,
        source_revision_id: note.sourceRevisionId,
        quote: 'keeps me calm',
      })
      .execute()
    const archive = await exportArchive(handle, config)

    await resetWorldInPlace(handle)
    await applyImport(handle, config, world.ownerId, archive.buffer)
    const messages = await db
      .selectFrom('conversation_messages')
      .select(['role', 'content', 'reply_to', 'source_id'])
      .orderBy('seq')
      .execute()
    expect(messages).toEqual([
      {
        role: 'owner',
        content: 'The allotment keeps me calm.',
        reply_to: null,
        source_id: note.sourceId,
      },
      { role: 'datum', content: 'It sounds like it.', reply_to: asked.id, source_id: null },
    ])
    expect(await db.selectFrom('portrait_evidence').select(['line_id', 'quote']).execute()).toEqual(
      [{ line_id: line.id, quote: 'keeps me calm' }],
    )
    // The conversation goes on after what was brought in.
    const next = await db
      .insertInto('conversation_messages')
      .values({ role: 'owner', content: 'Hello again.', keeping: 'passing' })
      .returning('seq')
      .executeTakeFirstOrThrow()
    expect(Number(next.seq)).toBeGreaterThan(messages.length)
  })

  it('never exports an artifact path outside the artifact root', async () => {
    await handle.db
      .insertInto('artifacts')
      .values({
        source_revision_id: null,
        storage_key: '/etc/passwd',
        filename: 'passwd',
        media_type: 'text/plain',
        byte_size: '1',
        sha256: '0'.repeat(64),
        status: 'ready',
      })
      .execute()
    const archive = await exportArchive(handle, config)
    const files = unzipSync(archive.buffer)
    expect(Object.keys(files).some((file) => file.includes('passwd'))).toBe(false)
    expect(archive.manifest.counts.missingArtifacts).toBe(1)
  })

  it('rejects an archive without a valid owner entity before replacing data', async () => {
    await import('@datum/application').then(({ runCommands }) =>
      runCommands(world.context, {
        idempotencyKey: 'archive-owner-guard',
        commands: [
          { kind: 'createEntity', label: 'Owner guard witness', typeKeys: ['core.person'] },
        ],
      }),
    )
    const archive = await exportArchive(handle, config)
    const files = unzipSync(archive.buffer)
    const settingsFile = 'data/app_settings.jsonl'
    const rows = strFromU8(files[settingsFile]!)
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((row) => row.key !== 'owner_entity_id')
    const content = strToU8(`${rows.map((row) => JSON.stringify(row)).join('\n')}\n`)
    files[settingsFile] = content
    const manifest = JSON.parse(strFromU8(files['manifest.json']!)) as {
      files: Array<{ path: string; sha256: string; size: number }>
    }
    const entry = manifest.files.find((file) => file.path === settingsFile)!
    entry.sha256 = createHash('sha256').update(content).digest('hex')
    entry.size = content.byteLength
    files['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2))
    const before = await handle.db.selectFrom('objects').select('id').execute()
    await expect(applyImport(handle, config, world.ownerId, zipSync(files))).rejects.toThrow(
      /owner entity/i,
    )
    expect(await handle.db.selectFrom('objects').select('id').execute()).toEqual(before)
  })

  it('rejects a tampered archive before touching canonical data', async () => {
    await import('@datum/application').then(({ runCommands }) =>
      runCommands(world.context, {
        idempotencyKey: 'archive-tamper',
        commands: [{ kind: 'createEntity', label: 'Tamper witness', typeKeys: ['core.person'] }],
      }),
    )
    const archive = await exportArchive(handle, config)
    const corrupted = Uint8Array.from(archive.buffer)
    // Flip a byte in the compressed payload; ZIP integrity or manifest checks must reject it.
    const index = Math.floor(corrupted.length / 2)
    corrupted[index] = (corrupted[index] ?? 0) ^ 0xff
    const before = await handle.db.selectFrom('objects').select('id').execute()
    await expect(applyImport(handle, config, world.ownerId, corrupted)).rejects.toThrow()
    const after = await handle.db.selectFrom('objects').select('id').execute()
    expect(after).toEqual(before)
  })
})
