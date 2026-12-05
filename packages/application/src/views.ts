import { type SavedQueryRequest, type SavedQueryView, semanticQuerySchema } from '@datum/contracts'
import { sql } from 'kysely'
import type { Executor } from './changeset.js'
import { newId } from './ids.js'

interface SavedQueryRow {
  id: string
  name: string
  description: string | null
  query: unknown
  presentation: unknown
  created_at: unknown
  updated_at: unknown
  last_run_at: unknown
}

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  return new Date(value as string).toISOString()
}

function toView(row: SavedQueryRow): SavedQueryView {
  const presentation =
    typeof row.presentation === 'string' ? JSON.parse(row.presentation) : row.presentation
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    query: typeof row.query === 'string' ? JSON.parse(row.query) : row.query,
    presentation: presentation as SavedQueryView['presentation'],
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    lastRunAt: row.last_run_at ? iso(row.last_run_at) : null,
    warnings: [],
  }
}

export async function listSavedQueries(db: Executor): Promise<SavedQueryView[]> {
  const rows = await db
    .selectFrom('saved_queries')
    .selectAll()
    .orderBy('updated_at', 'desc')
    .execute()
  return rows.map((row) =>
    toView({
      id: row.id,
      name: row.name,
      description: row.description,
      query: row.query,
      presentation: row.presentation,
      created_at: row.created_at,
      updated_at: row.updated_at,
      last_run_at: row.last_run_at,
    }),
  )
}

export async function getSavedQuery(db: Executor, id: string): Promise<SavedQueryView | null> {
  const row = await db
    .selectFrom('saved_queries')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst()
  if (!row) return null
  return toView({
    id: row.id,
    name: row.name,
    description: row.description,
    query: row.query,
    presentation: row.presentation,
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_run_at: row.last_run_at,
  })
}

export async function createSavedQuery(
  db: Executor,
  request: SavedQueryRequest,
): Promise<SavedQueryView> {
  semanticQuerySchema.parse(request.query)
  const id = newId()
  await db
    .insertInto('saved_queries')
    .values({
      id,
      name: request.name,
      description: request.description ?? null,
      query: JSON.stringify(request.query),
      presentation: JSON.stringify(request.presentation),
    })
    .execute()
  const view = await getSavedQuery(db, id)
  if (!view) throw new Error('Saved query was not created')
  return view
}

export async function updateSavedQuery(
  db: Executor,
  id: string,
  request: SavedQueryRequest,
): Promise<SavedQueryView> {
  semanticQuerySchema.parse(request.query)
  const updated = await db
    .updateTable('saved_queries')
    .set({
      name: request.name,
      description: request.description ?? null,
      query: JSON.stringify(request.query),
      presentation: JSON.stringify(request.presentation),
      updated_at: sql`now()`,
    })
    .where('id', '=', id)
    .executeTakeFirst()
  if (Number(updated.numUpdatedRows) === 0) {
    const error = new Error('Saved view not found')
    Object.assign(error, { code: 'NOT_FOUND' })
    throw error
  }
  const view = await getSavedQuery(db, id)
  if (!view) throw new Error('Saved query was not found after update')
  return view
}

export async function deleteSavedQuery(db: Executor, id: string): Promise<void> {
  await db.deleteFrom('saved_queries').where('id', '=', id).execute()
}

export async function touchSavedQuery(db: Executor, id: string): Promise<void> {
  await db
    .updateTable('saved_queries')
    .set({ last_run_at: sql`now()` })
    .where('id', '=', id)
    .execute()
}
