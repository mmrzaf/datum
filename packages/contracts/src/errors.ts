export const ERROR_CODES = {
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  FORBIDDEN: 'FORBIDDEN',
  SETUP_REQUIRED: 'SETUP_REQUIRED',
  SETUP_COMPLETE: 'SETUP_COMPLETE',
  VALIDATION: 'VALIDATION',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  REVISION_CONFLICT: 'REVISION_CONFLICT',
  IDEMPOTENCY_MISMATCH: 'IDEMPOTENCY_MISMATCH',
  DEFINITION_NOT_FOUND: 'DEFINITION_NOT_FOUND',
  DEFINITION_KEY_EXISTS: 'DEFINITION_KEY_EXISTS',
  DEFINITION_INVALID: 'DEFINITION_INVALID',
  DEFINITION_IN_USE: 'DEFINITION_IN_USE',
  INVALID_VALUE: 'INVALID_VALUE',
  INCOMPATIBLE_UNIT: 'INCOMPATIBLE_UNIT',
  UNRESOLVED_REFERENCE: 'UNRESOLVED_REFERENCE',
  IDENTITY_AMBIGUOUS: 'IDENTITY_AMBIGUOUS',
  QUERY_INVALID: 'QUERY_INVALID',
  QUERY_BUDGET_EXCEEDED: 'QUERY_BUDGET_EXCEEDED',
  STALE_CURSOR: 'STALE_CURSOR',
  AI_UNAVAILABLE: 'AI_UNAVAILABLE',
  AI_INVALID_OUTPUT: 'AI_INVALID_OUTPUT',
  AI_TIMEOUT: 'AI_TIMEOUT',
  AI_CANCELLED: 'AI_CANCELLED',
  AI_INPUT_TOO_LARGE: 'AI_INPUT_TOO_LARGE',
  IMPORT_INVALID: 'IMPORT_INVALID',
  EXPORT_FAILED: 'EXPORT_FAILED',
  STORAGE_ERROR: 'STORAGE_ERROR',
  RATE_LIMITED: 'RATE_LIMITED',
  UNSUPPORTED: 'UNSUPPORTED',
  INTERNAL: 'INTERNAL',
} as const

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES]

export class DatumError extends Error {
  readonly code: ErrorCode
  readonly status: number
  readonly details: unknown

  constructor(code: ErrorCode, message: string, options?: { status?: number; details?: unknown }) {
    super(message)
    this.name = 'DatumError'
    this.code = code
    this.status = options?.status ?? defaultStatus(code)
    this.details = options?.details
  }
}

function defaultStatus(code: ErrorCode): number {
  switch (code) {
    case 'UNAUTHENTICATED':
    case 'SETUP_REQUIRED':
      return 401
    case 'FORBIDDEN':
      return 403
    case 'NOT_FOUND':
    case 'DEFINITION_NOT_FOUND':
      return 404
    case 'CONFLICT':
    case 'REVISION_CONFLICT':
    case 'IDEMPOTENCY_MISMATCH':
    case 'DEFINITION_KEY_EXISTS':
    case 'IDENTITY_AMBIGUOUS':
    case 'STALE_CURSOR':
    case 'SETUP_COMPLETE':
      return 409
    case 'VALIDATION':
    case 'DEFINITION_INVALID':
    case 'INVALID_VALUE':
    case 'INCOMPATIBLE_UNIT':
    case 'UNRESOLVED_REFERENCE':
    case 'QUERY_INVALID':
    case 'IMPORT_INVALID':
      return 422
    case 'QUERY_BUDGET_EXCEEDED':
    case 'RATE_LIMITED':
      return 429
    case 'AI_UNAVAILABLE':
    case 'AI_TIMEOUT':
    case 'AI_CANCELLED':
      return 503
    case 'AI_INPUT_TOO_LARGE':
      return 422
    case 'DEFINITION_IN_USE':
      return 409
    case 'UNSUPPORTED':
      return 501
    default:
      return 500
  }
}
