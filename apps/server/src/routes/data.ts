import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { type AppStatus, DatumError } from '@datum/contracts'
import { pingDatabase } from '@datum/database'
import { dedupeRelations } from '@datum/intelligence'
import { refreshSearchDocuments } from '@datum/query'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { z } from 'zod'
import { applyImport, exportArchive, previewImport } from '../archive'
import { parseQuery, requireAuth, requireWrite } from '../http'
import type { ServerServices } from '../service-context'
import { afterWrite, loadServiceContext } from '../service-context'
import { cancelDurableJob, retryDurableJob } from '../service-jobs'

let probeCache: { at: number; reachable: boolean } = { at: 0, reachable: false }
let storageProbe: { at: number; writable: boolean } = { at: 0, writable: false }

export function registerDataRoutes(app: FastifyInstance, services: ServerServices): void {
  app.get('/api/status', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const latency = await pingDatabase(services.database.db)
    const counts = await sql<{
      entities: string
      relations: string
      assertions: string
      sources: string
      definitions: string
      pending_proposals: string
      embeddings: string
      documents: string
    }>`
      SELECT (SELECT count(*)::text FROM entities) AS entities,
             (SELECT count(*)::text FROM relations) AS relations,
             (SELECT count(*)::text FROM assertions) AS assertions,
             (SELECT count(*)::text FROM sources) AS sources,
             (SELECT count(*)::text FROM definitions) AS definitions,
             (SELECT count(*)::text FROM proposals WHERE status='pending') AS pending_proposals,
             (SELECT count(*)::text FROM embeddings) AS embeddings,
             (SELECT count(*)::text FROM search_documents) AS documents
    `.execute(services.database.db)
    const row = counts.rows[0]
    const indexState = await services.database.db
      .selectFrom('index_state')
      .select(['last_indexed_at', 'dirty'])
      .where('id', '=', 1)
      .executeTakeFirst()
    let reachable: boolean | null = null
    if (services.provider) {
      if (Date.now() - probeCache.at > 30_000) {
        probeCache = { at: Date.now(), reachable: await services.provider.probe() }
      }
      reachable = probeCache.reachable
    }
    if (Date.now() - storageProbe.at > 30_000) {
      const writable = await access(services.config.artifactRoot, constants.W_OK | constants.R_OK)
        .then(() => true)
        .catch(() => false)
      storageProbe = { at: Date.now(), writable }
    }
    const status: AppStatus = {
      version: services.config.version,
      database: { healthy: true, latencyMs: latency },
      ai: {
        configured: !!services.provider,
        provider: services.config.ai.provider,
        model: services.provider?.model ?? null,
        embeddingModel: services.provider?.embeddingModel ?? null,
        reachable,
        semanticSearchAvailable:
          !!services.provider?.embeddingModel && Number(row?.embeddings ?? '0') > 0,
        extractionAvailable: !!services.provider,
        location: services.config.ai.location,
      },
      counts: {
        entities: Number(row?.entities ?? '0'),
        relations: Number(row?.relations ?? '0'),
        assertions: Number(row?.assertions ?? '0'),
        sources: Number(row?.sources ?? '0'),
        definitions: Number(row?.definitions ?? '0'),
        pendingProposals: Number(row?.pending_proposals ?? '0'),
      },
      search: {
        fresh: !indexState?.dirty,
        indexedDocuments: Number(row?.documents ?? '0'),
        lastIndexedAt: indexState?.last_indexed_at?.toISOString() ?? null,
      },
      artifactStorage: {
        configured: true,
        writable: storageProbe.writable,
      },
      uptimeSeconds: Math.round(process.uptime()),
    }
    void context
    return status
  })

  app.post('/api/maintenance/reindex', async (request) => {
    const auth = requireWrite(request)
    await loadServiceContext(services, auth.userId)
    const report = await refreshSearchDocuments(services.database.db)
    return report
  })

  app.post('/api/maintenance/relations/dedupe', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const report = await dedupeRelations(context)
    await refreshSearchDocuments(services.database.db)
    return report
  })

  app.post('/api/maintenance/embeddings', async (request) => {
    const auth = requireWrite(request)
    await loadServiceContext(services, auth.userId)
    if (!services.provider?.embeddingModel) {
      throw new DatumError('UNSUPPORTED', 'No embedding model is configured')
    }
    if (!(await services.jobs.isActive('embeddings'))) {
      await services.jobs.enqueue({
        kind: 'embeddings.refresh',
        dedupeKey: 'embeddings',
        payload: {},
        maxAttempts: 3,
      })
    }
    return { queued: true }
  })

  app.get('/api/jobs', async (request) => {
    requireAuth(request)
    const query = request.query as { limit?: string }
    const limit = Number(query.limit ?? 50)
    const jobs = await services.jobs.list(Number.isFinite(limit) ? limit : 50)
    return {
      jobs: jobs.map((job) => ({
        id: job.id,
        kind: job.kind,
        dedupeKey: job.dedupe_key,
        status: job.status,
        attempts: job.attempts,
        maxAttempts: job.max_attempts,
        runAfter: job.run_after.toISOString(),
        errorCode: job.error_code,
        errorMessage: job.error_message,
        createdAt: job.created_at.toISOString(),
        updatedAt: job.updated_at.toISOString(),
        completedAt: job.completed_at?.toISOString() ?? null,
      })),
    }
  })

  app.post('/api/jobs/:id/retry', async (request) => {
    requireWrite(request)
    const params = request.params as { id: string }
    if (!(await retryDurableJob(services, params.id))) {
      throw new DatumError('CONFLICT', 'Only failed or cancelled work can be retried')
    }
    return { ok: true }
  })

  app.post('/api/jobs/:id/cancel', async (request) => {
    requireWrite(request)
    const params = request.params as { id: string }
    if (!(await cancelDurableJob(services, params.id))) {
      throw new DatumError('CONFLICT', 'This work is no longer queued or running')
    }
    return { ok: true }
  })

  app.get('/api/maintenance/index-status', async (request) => {
    requireAuth(request)
    const state = await services.database.db
      .selectFrom('index_state')
      .selectAll()
      .where('id', '=', 1)
      .executeTakeFirst()
    const embeddings = await sql<{ count: string; models: number }>`
      SELECT count(*)::text AS count, count(DISTINCT model)::int AS models FROM embeddings
    `.execute(services.database.db)
    return {
      search: {
        dirty: state?.dirty ?? true,
        lastIndexedAt: state?.last_indexed_at?.toISOString() ?? null,
        lastError: state?.last_error ?? null,
      },
      embeddings: {
        count: Number(embeddings.rows[0]?.count ?? '0'),
        models: Number(embeddings.rows[0]?.models ?? '0'),
      },
    }
  })

  app.get('/api/export', async (request, reply) => {
    const auth = requireAuth(request)
    await loadServiceContext(services, auth.userId)
    const archive = await exportArchive(services.database, services.config)
    reply
      .header('content-type', 'application/zip')
      .header('content-disposition', `attachment; filename="${archive.filename}"`)
      .header('cache-control', 'private, no-store')
    return reply.send(Buffer.from(archive.buffer))
  })

  app.post('/api/import', async (request) => {
    const auth = requireWrite(request)
    await loadServiceContext(services, auth.userId)
    const query = parseQuery(
      z.object({
        dryRun: z.enum(['true', 'false']).optional(),
        confirm: z.string().optional(),
      }),
      request,
    )
    const file = await request.file({
      limits: { fileSize: 250 * 1024 * 1024, files: 1, fields: 5 },
    })
    if (!file) throw new DatumError('VALIDATION', 'Upload a Datum export ZIP', { status: 422 })
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of file.file) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.length
      if (size > 250 * 1024 * 1024) {
        throw new DatumError('VALIDATION', 'The archive exceeds the import limit', { status: 413 })
      }
      chunks.push(buffer)
    }
    if (file.file.truncated) {
      throw new DatumError('VALIDATION', 'The archive exceeds the import limit', { status: 413 })
    }
    const buffer = new Uint8Array(Buffer.concat(chunks))
    if (query.dryRun === 'true' || query.confirm !== 'REPLACE') {
      const preview = await previewImport(buffer)
      return {
        ...preview,
        applied: false,
        hint: 'Send confirm=REPLACE to replace canonical data with this archive.',
      }
    }
    const result = await applyImport(services.database, services.config, auth.userId, buffer).catch(
      (error: unknown) => {
        if ((error as { code?: string }).code) throw error
        throw new DatumError(
          'IMPORT_INVALID',
          error instanceof Error ? error.message : 'The archive could not be imported',
          { status: 422 },
        )
      },
    )
    await refreshSearchDocuments(services.database.db)
    await afterWrite(services, [])
    return { applied: true, ...result }
  })
}
