import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import { DatumError } from '@datum/contracts'
import type { FastifyInstance } from 'fastify'
import { requireAuth, requireScope } from '../http'
import type { ServerServices } from '../service-context'
import { loadServiceContext } from '../service-context'

const SAFE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'application/pdf',
  'text/plain',
  'text/markdown',
  'application/json',
])

export function registerArtifactRoutes(app: FastifyInstance, services: ServerServices): void {
  app.post('/api/artifacts', async (request) => {
    const auth = requireScope(request, 'propose')
    await loadServiceContext(services, auth.userId)
    const file = await request.file()
    if (!file) throw new DatumError('VALIDATION', 'No file was uploaded', { status: 422 })
    const root = services.config.artifactRoot
    const staging = path.join(root, 'staging')
    await mkdir(staging, { recursive: true })
    const tempPath = path.join(staging, `${randomUUID()}.part`)
    const hash = createHash('sha256')
    let size = 0
    const output = createWriteStream(tempPath, { mode: 0o600 })
    try {
      for await (const chunk of file.file) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += buffer.length
        hash.update(buffer)
        if (!output.write(buffer)) await once(output, 'drain')
      }
      await new Promise<void>((resolve, reject) => {
        output.end((error: Error | null | undefined) => (error ? reject(error) : resolve()))
      })
      if (file.file.truncated) {
        throw new DatumError('VALIDATION', 'The file exceeds the upload limit', { status: 413 })
      }
    } catch (error) {
      output.destroy()
      await unlink(tempPath).catch(() => undefined)
      throw error
    }
    await mkdir(path.join(root, 'files'), { recursive: true })
    const digest = hash.digest('hex')
    const storageKey = path.join('files', digest.slice(0, 2), digest)
    const finalPath = path.join(root, storageKey)
    await mkdir(path.dirname(finalPath), { recursive: true })
    try {
      await stat(finalPath)
      await unlink(tempPath).catch(() => undefined)
    } catch {
      await rename(tempPath, finalPath)
    }
    const mediaType = SAFE_TYPES.has(file.mimetype) ? file.mimetype : 'application/octet-stream'
    const filename = path.basename(file.filename || 'attachment').slice(0, 300)
    let row: {
      id: string
      filename: string
      media_type: string
      byte_size: string
      sha256: string
    }
    try {
      row = await services.database.db
        .insertInto('artifacts')
        .values({
          source_revision_id: null,
          storage_key: storageKey,
          filename,
          media_type: mediaType,
          byte_size: String(size),
          sha256: digest,
          status: 'staged',
        })
        .returning(['id', 'filename', 'media_type', 'byte_size', 'sha256'])
        .executeTakeFirstOrThrow()
    } catch (error) {
      const remaining = await services.database.db
        .selectFrom('artifacts')
        .select('id')
        .where('storage_key', '=', storageKey)
        .executeTakeFirst()
      if (!remaining) await unlink(finalPath).catch(() => undefined)
      throw error
    }
    return {
      id: row.id,
      filename: row.filename,
      mediaType: row.media_type,
      size: Number(row.byte_size),
      sha256: row.sha256,
    }
  })

  app.get('/api/artifacts/:id', async (request, reply) => {
    requireAuth(request)
    const params = request.params as { id: string }
    const row = await services.database.db
      .selectFrom('artifacts')
      .selectAll()
      .where('id', '=', params.id)
      .where('status', '!=', 'deleted')
      .executeTakeFirst()
    if (!row) throw new DatumError('NOT_FOUND', 'Attachment not found')
    const root = path.resolve(services.config.artifactRoot)
    const filePath = path.resolve(root, row.storage_key)
    if (!filePath.startsWith(`${root}${path.sep}`)) {
      throw new DatumError('INTERNAL', 'Invalid artifact path')
    }
    const filename = encodeURIComponent(row.filename)
    reply
      .header('content-type', row.media_type)
      .header('content-disposition', `attachment; filename*=UTF-8''${filename}`)
      .header('content-length', row.byte_size)
      .header('cache-control', 'private, no-store')
    return reply.send(createReadStream(filePath))
  })
}
