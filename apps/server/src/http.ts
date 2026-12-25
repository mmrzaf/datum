import { type ConversationEvent, DatumError } from '@datum/contracts'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { ZodError, type z } from 'zod'
import type { AuthInfo } from './auth'

export function parseBody<T>(schema: z.ZodType<T>, request: FastifyRequest): T {
  const result = schema.safeParse(request.body)
  if (!result.success) {
    throw new DatumError('VALIDATION', 'The request body is invalid', {
      status: 422,
      details: result.error.issues,
    })
  }
  return result.data
}

export function parseQuery<T>(schema: z.ZodType<T>, request: FastifyRequest): T {
  const result = schema.safeParse(request.query)
  if (!result.success) {
    throw new DatumError('VALIDATION', 'The query parameters are invalid', {
      status: 422,
      details: result.error.issues,
    })
  }
  return result.data
}

export function requireAuth(request: FastifyRequest): AuthInfo {
  if (!request.auth) throw new DatumError('UNAUTHENTICATED', 'Sign in to continue')
  return request.auth
}

export function requireScope(request: FastifyRequest, scope: string): AuthInfo {
  const auth = requireAuth(request)
  if (
    !auth.scopes.includes(scope) &&
    !auth.scopes.includes('write') &&
    !auth.scopes.includes('admin')
  ) {
    throw new DatumError('FORBIDDEN', `This operation needs the ${scope} capability`)
  }
  return auth
}

export function requireWrite(request: FastifyRequest): AuthInfo {
  const auth = requireAuth(request)
  if (!auth.scopes.includes('write') && !auth.scopes.includes('admin')) {
    throw new DatumError('FORBIDDEN', 'This operation needs write capability')
  }
  return auth
}

export function idempotencyKey(request: FastifyRequest): string {
  const header = request.headers['idempotency-key']
  const value = Array.isArray(header) ? header[0] : header
  if (value && value.length >= 8 && value.length <= 200) return value
  return crypto.randomUUID()
}

export function errorDetails(error: unknown): {
  code: string
  message: string
  details?: unknown
  status: number
} {
  if (error instanceof DatumError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.details !== undefined ? { details: error.details } : {}),
      status: error.status,
    }
  }
  if (error instanceof ZodError) {
    return {
      code: 'VALIDATION',
      message: 'The request is invalid',
      details: error.issues,
      status: 422,
    }
  }
  const code = (error as { code?: string }).code
  if (code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
    return { code: 'VALIDATION', message: 'The request is too large', status: 413 }
  }
  if (
    code === 'FST_ERR_CTP_EMPTY_JSON_BODY' ||
    code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' ||
    code === 'FST_ERR_CTP_INVALID_JSON_BODY'
  ) {
    return { code: 'VALIDATION', message: 'The request body is invalid', status: 400 }
  }
  if (code === '23505') {
    return { code: 'CONFLICT', message: 'A record with this identity already exists', status: 409 }
  }
  if (code === '23503') {
    return {
      code: 'CONFLICT',
      message: 'A referenced record does not exist or is still in use',
      status: 409,
    }
  }
  if (code && typeof code === 'string' && code in KNOWN_CODES) {
    return {
      code,
      message: error instanceof Error ? error.message : String(error),
      status: KNOWN_CODES[code] ?? 400,
    }
  }
  return {
    code: 'INTERNAL',
    message: error instanceof Error ? error.message : 'Unexpected failure',
    status: 500,
  }
}

const KNOWN_CODES: Record<string, number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  REVISION_CONFLICT: 409,
  IDEMPOTENCY_MISMATCH: 409,
  DEFINITION_NOT_FOUND: 404,
  DEFINITION_KEY_EXISTS: 409,
  DEFINITION_INVALID: 422,
  DEFINITION_INCOMPATIBLE: 409,
  DEFINITION_IN_USE: 409,
  INVALID_VALUE: 422,
  INVALID_STATE: 422,
  INCOMPATIBLE_UNIT: 422,
  UNRESOLVED_REFERENCE: 422,
  IDENTITY_AMBIGUOUS: 409,
  QUERY_INVALID: 422,
  QUERY_BUDGET_EXCEEDED: 429,
  STALE_CURSOR: 409,
  AI_UNAVAILABLE: 503,
  AI_LIMIT: 503,
  AI_REFUSED: 502,
  AI_FAILED: 502,
  AI_SETUP: 502,
  AI_INVALID_OUTPUT: 422,
  AI_INPUT_TOO_LARGE: 422,
  AI_TIMEOUT: 503,
  AI_CANCELLED: 409,
  IMPORT_INVALID: 422,
  EXPORT_FAILED: 500,
  STORAGE_ERROR: 500,
  RATE_LIMITED: 429,
  UNSUPPORTED: 501,
  FOUNDATION_INPUT_TOO_LARGE: 422,
  VALIDATION: 422,
}

export interface SseWriter {
  send: (event: ConversationEvent) => void
  close: () => void
  closed: () => boolean
}

export function openSse(reply: FastifyReply): SseWriter {
  reply.hijack()
  reply.raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  })
  let closed = false
  return {
    send(event) {
      // The reader may have gone; a reply is finished and stored all the same.
      if (closed || reply.raw.destroyed) return
      reply.raw.write(`data: ${JSON.stringify(event)}\n\n`)
    },
    close() {
      if (closed) return
      closed = true
      reply.raw.end()
    },
    closed: () => closed,
  }
}
