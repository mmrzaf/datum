import { createHash } from 'node:crypto'
import type { JsonValue } from '@datum/contracts'
import { entityTypeBodySchema, propertyBodySchema, relationTypeBodySchema } from '@datum/contracts'
import {
  type CatalogEntry,
  type Catalog as KernelCatalog,
  propertyBody as kernelPropertyBody,
  propertiesForType,
  rolesForRelationType,
  typeClosure,
  typeDescendants,
} from '@datum/kernel'
import { type Kysely, sql } from 'kysely'
import type { Database } from './schema.js'

export interface CatalogDefinition {
  id: string
  key: string
  kind: 'entity_type' | 'relation_type' | 'property'
  namespace: string
  revision: number
  revisionId: string
  label: string
  description: string
  aliases: string[]
  status: 'provisional' | 'active' | 'deprecated' | 'retired'
  body: unknown
}

export interface CatalogLoadOptions {
  /**
   * Load the definitions that were current at this changeset sequence. Omit to
   * load present-day definitions. Historical queries use this so a later
   * ontology revision cannot silently reinterpret older information.
   */
  knownAtSeq?: number
}

function catalogHash(entries: readonly CatalogDefinition[]): string {
  const canonical = [...entries]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((entry) => ({
      id: entry.id,
      key: entry.key,
      kind: entry.kind,
      revision: entry.revision,
      revisionId: entry.revisionId,
      label: entry.label,
      description: entry.description,
      aliases: entry.aliases,
      status: entry.status,
      body: entry.body,
    }))
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex')
}

export class CatalogSnapshot {
  readonly entries: CatalogDefinition[]
  readonly byKey = new Map<string, CatalogDefinition>()
  readonly byId = new Map<string, CatalogDefinition>()
  readonly byRevisionId = new Map<string, CatalogDefinition>()
  readonly kernel: KernelCatalog
  readonly revision: number
  readonly hash: string
  readonly historical: boolean

  constructor(entries: CatalogDefinition[], metadata: { revision: number; historical: boolean }) {
    this.entries = entries
    this.revision = metadata.revision
    this.historical = metadata.historical
    this.hash = catalogHash(entries)
    for (const entry of entries) {
      this.byKey.set(entry.key, entry)
      this.byId.set(entry.id, entry)
      this.byRevisionId.set(entry.revisionId, entry)
    }
    const kernelEntries = new Map<string, CatalogEntry>()
    for (const entry of entries) {
      kernelEntries.set(entry.key, {
        key: entry.key,
        kind: entry.kind,
        status: entry.status,
        body: entry.body,
        label: entry.label,
      })
    }
    this.kernel = kernelEntries
  }

  requireKey(key: string): CatalogDefinition {
    const entry = this.byKey.get(key)
    if (!entry) {
      const error = new Error(`Unknown definition ${key}`)
      Object.assign(error, { code: 'DEFINITION_NOT_FOUND' })
      throw error
    }
    return entry
  }

  requireId(id: string): CatalogDefinition {
    const entry = this.byId.get(id)
    if (!entry) {
      const error = new Error(`Unknown definition id ${id}`)
      Object.assign(error, { code: 'DEFINITION_NOT_FOUND' })
      throw error
    }
    return entry
  }

  resolve(ref: string): CatalogDefinition {
    return this.byKey.get(ref) ?? this.requireId(ref)
  }

  labelForDefinitionId(id: string): string {
    return this.byId.get(id)?.label ?? 'Unknown concept'
  }

  keyForDefinitionId(id: string): string {
    return this.byId.get(id)?.key ?? 'unknown'
  }

  typeKeysIncluding(key: string): string[] {
    return typeClosure(key, this.kernel)
  }

  subtypeKeysIncluding(key: string): string[] {
    return typeDescendants(key, this.kernel)
  }

  rolesFor(key: string) {
    return rolesForRelationType(key, this.kernel)
  }

  propertiesFor(key: string) {
    return propertiesForType(key, this.kernel)
  }

  propertyBody(key: string) {
    return kernelPropertyBody(key, this.kernel)
  }

  relationBody(key: string) {
    return relationTypeBodySchema.parse(this.requireKey(key).body)
  }

  entityBody(key: string) {
    return entityTypeBodySchema.parse(this.requireKey(key).body)
  }

  propertyDefinitionBody(key: string) {
    return propertyBodySchema.parse(this.requireKey(key).body)
  }

  activeEntries(kind?: CatalogDefinition['kind']): CatalogDefinition[] {
    return this.entries.filter((entry) =>
      entry.status === 'active' || entry.status === 'provisional'
        ? entry.kind === undefined || entry.kind === kind
        : false,
    )
  }
}

export async function loadCatalog(
  db: Kysely<Database>,
  options: CatalogLoadOptions = {},
): Promise<CatalogSnapshot> {
  const historical = options.knownAtSeq !== undefined
  const rows = historical
    ? await sql<{
        id: string
        key: string
        kind: CatalogDefinition['kind']
        namespace: string
        revision: number
        revision_id: string
        label: string
        description: string
        aliases: string[]
        status: CatalogDefinition['status']
        body: JsonValue | string
        catalog_seq: string
      }>`
        SELECT DISTINCT ON (d.id)
               d.id, d.key, d.kind, d.namespace,
               dr.revision, dr.id AS revision_id, dr.label, dr.description,
               dr.aliases, dr.status, dr.body,
               COALESCE(cs.committed_seq, 0)::text AS catalog_seq
          FROM definitions d
          JOIN definition_revisions dr ON dr.definition_id = d.id
          LEFT JOIN changesets cs ON cs.id = dr.changeset_id
         WHERE cs.id IS NULL OR cs.committed_seq <= ${options.knownAtSeq}
         ORDER BY d.id, dr.revision DESC
      `.execute(db)
    : await sql<{
        id: string
        key: string
        kind: CatalogDefinition['kind']
        namespace: string
        revision: number
        revision_id: string
        label: string
        description: string
        aliases: string[]
        status: CatalogDefinition['status']
        body: JsonValue | string
        catalog_seq: string
      }>`
        SELECT d.id, d.key, d.kind, d.namespace,
               dr.revision, dr.id AS revision_id, dr.label, dr.description,
               dr.aliases, dr.status, dr.body,
               COALESCE(cs.committed_seq, 0)::text AS catalog_seq
          FROM definitions d
          JOIN definition_revisions dr
            ON dr.definition_id = d.id AND dr.revision = d.current_revision
          LEFT JOIN changesets cs ON cs.id = dr.changeset_id
         ORDER BY d.key
      `.execute(db)
  const entries = rows.rows
    .map((row) => ({
      id: row.id,
      key: row.key,
      kind: row.kind,
      namespace: row.namespace,
      revision: row.revision,
      revisionId: row.revision_id,
      label: row.label,
      description: row.description,
      aliases: row.aliases,
      status: row.status,
      body: typeof row.body === 'string' ? JSON.parse(row.body) : row.body,
    }))
    .sort((a, b) => a.key.localeCompare(b.key))
  const revision = rows.rows.reduce((max, row) => Math.max(max, Number(row.catalog_seq ?? '0')), 0)
  return new CatalogSnapshot(entries, { revision, historical })
}
