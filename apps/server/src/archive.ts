import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ExportManifest } from '@datum/contracts'
import { definitionKindSchema, valueSchema } from '@datum/contracts'
import type { DatabaseHandle } from '@datum/database'
import { parseDefinitionBody } from '@datum/kernel'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { sql } from 'kysely'
import type { AppConfig } from './config'

const CANONICAL_TABLES = [
  'objects',
  'changesets',
  'entities',
  'definitions',
  'definition_revisions',
  'capture_threads',
  'sources',
  'source_revisions',
  'conversation_messages',
  'portrait_lines',
  'portrait_evidence',
  'artifacts',
  'ingestion_runs',
  'ingestion_run_entities',
  'identity_aliases',
  'identity_mappings',
  'identity_distinctions',
  'values',
  'relations',
  'relation_revisions',
  'relation_participants',
  'propositions',
  'assertions',
  'assertion_revisions',
  'assertion_contexts',
  'evidence',
  'change_items',
  'interpretation_attempts',
  'proposals',
  'clarifications',
  'ingestion_segments',
  'saved_queries',
  'app_settings',
  'deletion_events',
] as const

/** Tables an archive written by an earlier release of format 1 does not contain. */
const TABLES_ADDED_SINCE_FORMAT_1: ReadonlySet<string> = new Set([
  'identity_distinctions',
  'conversation_messages',
  'portrait_lines',
  'portrait_evidence',
])

const INSERT_ORDER = [
  'objects',
  'changesets',
  'entities',
  'definitions',
  'definition_revisions',
  'capture_threads',
  'sources',
  'source_revisions',
  'conversation_messages',
  'portrait_lines',
  'portrait_evidence',
  'artifacts',
  'ingestion_runs',
  'identity_aliases',
  'identity_mappings',
  'identity_distinctions',
  'ingestion_run_entities',
  'values',
  'relations',
  'relation_revisions',
  'relation_participants',
  'propositions',
  'assertions',
  'assertion_revisions',
  'assertion_contexts',
  'evidence',
  'change_items',
  'interpretation_attempts',
  'proposals',
  'clarifications',
  'ingestion_segments',
  'saved_queries',
  'app_settings',
  'deletion_events',
] as const

function sha256(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function expectedStorageKey(hash: string): string {
  return `files/${hash.slice(0, 2)}/${hash}`
}

function isExpectedStorageKey(storageKey: string): boolean {
  return /^files\/[0-9a-f]{2}\/[0-9a-f]{64}$/.test(storageKey)
}

function jsonl(rows: readonly unknown[]): Uint8Array {
  if (!rows.length) return strToU8('')
  return strToU8(`${rows.map((row) => JSON.stringify(row)).join('\n')}\n`)
}

export async function exportArchive(
  database: DatabaseHandle,
  config: AppConfig,
): Promise<{ filename: string; buffer: Uint8Array; manifest: ExportManifest }> {
  const files: Record<string, Uint8Array> = {}
  const manifestFiles: ExportManifest['files'] = []
  const counts: Record<string, number> = {}
  for (const table of CANONICAL_TABLES) {
    const result = await sql<Record<string, unknown>>`
      SELECT * FROM ${sql.table(table)}
      ${table === 'conversation_messages' ? sql`WHERE state <> 'writing' ORDER BY seq` : sql``}
    `.execute(database.db)
    // last_opened_at is local reading state, not canonical knowledge. It must
    // not travel in a portable archive.
    const rows = result.rows.map((row) => {
      if (table !== 'sources') return row
      const copy = { ...row }
      delete copy.last_opened_at
      return copy
    })
    const content = jsonl(rows)
    const file = `data/${table}.jsonl`
    files[file] = content
    manifestFiles.push({ path: file, sha256: sha256(content), size: content.byteLength })
    counts[table] = rows.length
  }

  const artifacts = await database.db
    .selectFrom('artifacts')
    .select(['storage_key', 'sha256', 'byte_size'])
    .where('status', '!=', 'deleted')
    .execute()
  const declaredBytes = artifacts.reduce(
    (total, artifact) => total + Number(artifact.byte_size ?? '0'),
    0,
  )
  if (declaredBytes > 256 * 1024 * 1024) {
    throw new Error(
      'The canonical archive would exceed the 256 MB portable-export limit. Use the PostgreSQL and artifact backup scripts for this instance.',
    )
  }
  const root = path.resolve(config.artifactRoot)
  const exportedArtifacts = new Set<string>()
  for (const artifact of artifacts) {
    const key = artifact.storage_key.replaceAll('\\', '/')
    if (exportedArtifacts.has(key)) continue
    exportedArtifacts.add(key)
    const filePath = path.resolve(root, key)
    if (
      !isExpectedStorageKey(key) ||
      key !== expectedStorageKey(artifact.sha256) ||
      !filePath.startsWith(`${root}${path.sep}`)
    ) {
      counts.missingArtifacts = (counts.missingArtifacts ?? 0) + 1
      continue
    }
    try {
      const content = await readFile(filePath)
      if (sha256(content) !== artifact.sha256) {
        counts.missingArtifacts = (counts.missingArtifacts ?? 0) + 1
        continue
      }
      const file = `artifacts/${key}`
      files[file] = new Uint8Array(content)
      manifestFiles.push({ path: file, sha256: sha256(content), size: content.byteLength })
    } catch {
      counts.missingArtifacts = (counts.missingArtifacts ?? 0) + 1
    }
  }

  const catalogRevision = Number(
    (
      await sql<{ seq: string }>`
        SELECT COALESCE(max(cs.committed_seq), 0)::text AS seq
          FROM definition_revisions dr
          LEFT JOIN changesets cs ON cs.id = dr.changeset_id
      `.execute(database.db)
    ).rows[0]?.seq ?? '0',
  )
  const manifest: ExportManifest = {
    format: 'datum-export',
    version: 1,
    exportedAt: new Date().toISOString(),
    appVersion: config.version,
    catalogRevision,
    changesetSeq: Number(
      (
        await sql<{
          seq: string
        }>`SELECT COALESCE(max(committed_seq),0)::text AS seq FROM changesets`.execute(database.db)
      ).rows[0]?.seq ?? '0',
    ),
    counts,
    files: manifestFiles,
  }
  const manifestContent = strToU8(JSON.stringify(manifest, null, 2))
  files['manifest.json'] = manifestContent
  files['README.txt'] = strToU8(
    [
      'Datum portable export',
      '',
      'This archive contains canonical information, ontology revisions, capture threads, sources, the',
      'conversation, the portrait,',
      'changesets, evidence, proposals, clarifications, foundation reading checkpoints and referenced',
      'artifact bytes. Authentication',
      'secrets, sessions, API tokens, search documents, embeddings and possible connections are',
      'intentionally excluded; they are rebuilt after import. Answers you gave to possible',
      'connections are ordinary facts and are included.',
      '',
      'Import replaces canonical data in a Datum instance. It does not replace logins.',
      'For operational recovery prefer a PostgreSQL backup plus the artifact volume.',
      '',
      `Exported: ${manifest.exportedAt}`,
      `Datum version: ${manifest.appVersion}`,
      `Changeset sequence: ${manifest.changesetSeq}`,
      '',
    ].join('\n'),
  )
  const zipped = zipSync(files, { level: 6 })
  const date = new Date().toISOString().slice(0, 10)
  return {
    filename: `datum-export-${date}.zip`,
    buffer: zipped,
    manifest,
  }
}

export interface ImportPreview {
  manifest: ExportManifest
  counts: Record<string, number>
  errors: string[]
  valid: boolean
}

interface ParsedArchive {
  manifest: ExportManifest
  tables: Map<string, Array<Record<string, unknown>>>
  artifacts: Map<string, Uint8Array>
}

function parseJsonl(content: Uint8Array): Array<Record<string, unknown>> {
  const text = strFromU8(content).trim()
  if (!text) return []
  return text.split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
}

function safeArchivePath(file: string): boolean {
  if (file.startsWith('/') || file.includes('\\') || file.includes('\u0000')) return false
  const normalized = path.posix.normalize(file)
  return !normalized.startsWith('../') && normalized !== '..'
}

const MAX_ARCHIVE_ENTRIES = 10_000
const MAX_ARCHIVE_FILE_BYTES = 128 * 1024 * 1024
const MAX_ARCHIVE_TOTAL_BYTES = 512 * 1024 * 1024

export function parseArchive(buffer: Uint8Array): ParsedArchive {
  let files: Record<string, Uint8Array>
  let entries = 0
  let originalBytes = 0
  try {
    files = unzipSync(buffer, {
      filter: (file) => {
        entries += 1
        originalBytes += file.originalSize
        return (
          entries <= MAX_ARCHIVE_ENTRIES &&
          file.originalSize <= MAX_ARCHIVE_FILE_BYTES &&
          originalBytes <= MAX_ARCHIVE_TOTAL_BYTES &&
          safeArchivePath(file.name)
        )
      },
    })
  } catch (error) {
    throw new Error(`The archive is not a readable ZIP: ${String(error)}`)
  }
  if (entries > MAX_ARCHIVE_ENTRIES) throw new Error('The archive contains too many files')
  if (originalBytes > MAX_ARCHIVE_TOTAL_BYTES) {
    throw new Error('The archive expands beyond the supported size limit')
  }
  const manifestBytes = files['manifest.json']
  if (!manifestBytes) throw new Error('The archive has no manifest.json')
  if (Object.keys(files).some((file) => !safeArchivePath(file))) {
    throw new Error('The archive contains an unsafe path')
  }
  const manifest = JSON.parse(strFromU8(manifestBytes)) as ExportManifest
  if (manifest.format !== 'datum-export' || manifest.version !== 1) {
    throw new Error('The archive format or version is not supported')
  }
  for (const file of manifest.files) {
    const content = files[file.path]
    if (!content) throw new Error(`The archive is missing ${file.path}`)
    if (content.byteLength !== file.size) throw new Error(`Size mismatch for ${file.path}`)
    if (sha256(content) !== file.sha256) throw new Error(`Checksum mismatch for ${file.path}`)
  }
  const tables = new Map<string, Array<Record<string, unknown>>>()
  for (const table of INSERT_ORDER) {
    const content = files[`data/${table}.jsonl`]
    if (!content && TABLES_ADDED_SINCE_FORMAT_1.has(table)) {
      tables.set(table, [])
      continue
    }
    if (!content) throw new Error(`The archive is missing data/${table}.jsonl`)
    tables.set(table, parseJsonl(content))
  }
  const artifacts = new Map<string, Uint8Array>()
  for (const file of manifest.files) {
    if (!file.path.startsWith('artifacts/')) continue
    const content = files[file.path]
    if (content) artifacts.set(file.path.slice('artifacts/'.length), content)
  }
  return { manifest, tables, artifacts }
}

export async function previewImport(buffer: Uint8Array): Promise<ImportPreview> {
  try {
    const parsed = parseArchive(buffer)
    const counts: Record<string, number> = {}
    for (const [table, rows] of parsed.tables) counts[table] = rows.length
    return { manifest: parsed.manifest, counts, errors: [], valid: true }
  } catch (error) {
    return {
      manifest: {
        format: 'datum-export',
        version: 1,
        exportedAt: '',
        appVersion: '',
        catalogRevision: 0,
        changesetSeq: 0,
        counts: {},
        files: [],
      },
      counts: {},
      errors: [error instanceof Error ? error.message : String(error)],
      valid: false,
    }
  }
}

export async function applyImport(
  database: DatabaseHandle,
  config: AppConfig,
  currentUserId: string,
  buffer: Uint8Array,
): Promise<{ imported: Record<string, number>; warnings: string[] }> {
  const parsed = parseArchive(buffer)
  const warnings: string[] = []
  const settings = parsed.tables.get('app_settings') ?? []
  const ownerSetting = settings.find((setting) => setting.key === 'owner_entity_id')
  const ownerEntityId = typeof ownerSetting?.value === 'string' ? ownerSetting.value : null
  const entities = parsed.tables.get('entities') ?? []
  if (!ownerEntityId || !entities.some((entity) => String(entity.id) === ownerEntityId)) {
    throw new Error('The archive does not identify a valid owner entity')
  }
  const artifactRows = parsed.tables.get('artifacts') ?? []
  const values = parsed.tables.get('values') ?? []
  for (const row of values) {
    const parsedValue = valueSchema.safeParse(
      typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload,
    )
    if (!parsedValue.success || parsedValue.data.kind !== row.kind) {
      throw new Error('The archive contains a value that does not match its declared kind')
    }
  }
  const definitions = parsed.tables.get('definitions') ?? []
  const definitionKinds = new Map<string, string>()
  for (const row of definitions) {
    const kind = definitionKindSchema.safeParse(row.kind)
    if (!kind.success) throw new Error('The archive contains an invalid definition kind')
    definitionKinds.set(String(row.id), kind.data)
  }
  for (const row of parsed.tables.get('definition_revisions') ?? []) {
    const kind = definitionKinds.get(String(row.definition_id))
    if (!kind) throw new Error('The archive contains a revision without its definition')
    try {
      parseDefinitionBody(
        kind as 'entity_type' | 'relation_type' | 'property',
        typeof row.body === 'string' ? JSON.parse(row.body) : row.body,
      )
    } catch {
      throw new Error('The archive contains an invalid definition body')
    }
  }
  const referencedArtifacts = new Set<string>()
  for (const row of artifactRows) {
    const storageKey = String(row.storage_key ?? '')
    const hash = String(row.sha256 ?? '')
    if (!isExpectedStorageKey(storageKey) || storageKey !== expectedStorageKey(hash)) {
      throw new Error('The archive contains an unsafe artifact storage key')
    }
    const content = parsed.artifacts.get(storageKey)
    if (content && sha256(content) !== hash) {
      throw new Error('An archived artifact does not match its stored hash')
    }
    referencedArtifacts.add(storageKey)
  }
  // Content-addressed files may be written before the transaction; verify hashes and remember
  // newly created files so a failed transaction can remove them without touching existing data.
  const root = path.resolve(config.artifactRoot)
  const written: string[] = []
  try {
    for (const [storageKey, content] of parsed.artifacts) {
      if (!isExpectedStorageKey(storageKey) || sha256(content) !== storageKey.slice(-64)) {
        throw new Error('The archive contains an artifact with an invalid content address')
      }
      const finalPath = path.resolve(root, storageKey)
      if (!finalPath.startsWith(`${root}${path.sep}`)) {
        throw new Error(`Unsafe artifact path ${storageKey}`)
      }
      await mkdir(path.dirname(finalPath), { recursive: true })
      const exists = await stat(finalPath).catch(() => null)
      if (exists) {
        const current = await readFile(finalPath).catch(() => null)
        if (current && sha256(current) === storageKey.slice(-64)) continue
        await writeFile(finalPath, content, { mode: 0o600 })
        continue
      }
      await writeFile(finalPath, content, { mode: 0o600 })
      written.push(finalPath)
    }
  } catch (error) {
    await Promise.all(written.map((file) => unlink(file).catch(() => undefined)))
    throw error
  }
  const imported: Record<string, number> = {}
  try {
    await database.db.transaction().execute(async (tx) => {
      await sql`TRUNCATE TABLE
      objects, entities, definitions, definition_revisions, identity_aliases,
      identity_mappings, identity_distinctions, capture_threads, sources, source_revisions, artifacts,
      conversation_messages, portrait_lines, portrait_evidence, portrait_state, values, relations,
      relation_revisions, relation_participants, propositions, assertions,
      assertion_revisions, assertion_contexts, evidence, changesets, change_items,
      interpretation_attempts, proposals, clarifications, ingestion_runs, ingestion_segments,
      ingestion_run_entities, saved_queries, app_settings,
      deletion_events, search_documents, embeddings,
      derivations, derivation_premises, understanding_state CASCADE`.execute(tx)
      for (const table of INSERT_ORDER) {
        const rows = parsed.tables.get(table) ?? []
        for (const row of rows) {
          const normalized =
            table === 'interpretation_attempts' ? { ...row, proposal_id: null } : row
          await sql`
          INSERT INTO ${sql.table(table)}
          SELECT * FROM jsonb_populate_record(NULL::${sql.table(table)}, ${JSON.stringify(normalized)}::jsonb)
        `.execute(tx)
          imported[table] = (imported[table] ?? 0) + 1
        }
      }
      const attempts = parsed.tables.get('interpretation_attempts') ?? []
      for (const attempt of attempts) {
        if (attempt.proposal_id) {
          await sql`
          UPDATE interpretation_attempts SET proposal_id = ${String(attempt.proposal_id)}::uuid
           WHERE id = ${String(attempt.id)}::uuid
        `.execute(tx)
        }
      }
      const settings = parsed.tables.get('app_settings') ?? []
      if (!settings.some((setting) => setting.key === 'owner_user_id')) {
        await sql`
        INSERT INTO app_settings (key, value) VALUES ('owner_user_id', ${JSON.stringify(currentUserId)}::jsonb)
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
      `.execute(tx)
      } else {
        await sql`
        UPDATE app_settings SET value = ${JSON.stringify(currentUserId)}::jsonb WHERE key = 'owner_user_id'
      `.execute(tx)
      }
      const seq = (
        await sql<{
          seq: string
        }>`SELECT COALESCE(max(committed_seq),0)::text AS seq FROM changesets`.execute(tx)
      ).rows[0]?.seq
      if (seq) {
        await sql`SELECT setval('datum_changeset_seq', ${Number(seq) + 1}, false)`.execute(tx)
      }
      await sql`SELECT setval('change_items_id_seq', COALESCE((SELECT max(id) FROM change_items), 0) + 1, false)`.execute(
        tx,
      )
      await sql`SELECT setval(pg_get_serial_sequence('conversation_messages', 'seq'), COALESCE((SELECT max(seq) FROM conversation_messages), 0) + 1, false)`.execute(
        tx,
      )
      await sql`UPDATE index_state SET generation = generation + 1 WHERE id = 1`.execute(tx)
    })
  } catch (error) {
    await Promise.all(written.map((file) => unlink(file).catch(() => undefined)))
    throw error
  }
  await pruneOrphanArtifacts(root, referencedArtifacts)
  const missingArtifacts = (parsed.tables.get('artifacts') ?? []).filter(
    (artifact) => !parsed.artifacts.has(String(artifact.storage_key)),
  )
  if (missingArtifacts.length) {
    warnings.push(
      `${missingArtifacts.length} artifact(s) were referenced but missing from the archive`,
    )
  }
  return { imported, warnings }
}

/** Remove content-addressed files no longer referenced after a replacing import. */
async function pruneOrphanArtifacts(root: string, referenced: Set<string>): Promise<void> {
  const filesRoot = path.join(root, 'files')
  let entries: Dirent[]
  try {
    entries = await readdir(filesRoot, { recursive: true, withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const absolute = path.join(entry.parentPath, entry.name)
    const storageKey = path.relative(root, absolute).split(path.sep).join('/')
    if (!referenced.has(storageKey)) await unlink(absolute).catch(() => undefined)
  }
}
