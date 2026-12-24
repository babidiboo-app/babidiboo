// One error type crosses the IPC bridge. Services throw AppError with a code; the registry turns
// it into { ok: false, error } and the renderer's call() turns it back into an AppError.

export type ErrorCode =
  /** Method name not in the contract. */
  | 'UNKNOWN_METHOD'
  /** Payload failed the method's request schema. */
  | 'INVALID_REQUEST'
  /** Interface seam still waiting for its slice (see build plan, "Seams"). */
  | 'NOT_IMPLEMENTED'
  | 'NOT_FOUND'
  /** Outside service unreachable. */
  | 'NETWORK'
  /** Outside service answered 429/503 too many times. */
  | 'SERVICE_BUSY'
  /** The screen that asked moved on before the answer came (another page was opened). */
  | 'CANCELLED'
  /** Refused by policy (path outside folders, URL not allowed). */
  | 'FORBIDDEN'
  | 'INTERNAL'

export interface ErrorPayload {
  code: ErrorCode
  message: string
}

export class AppError extends Error {
  readonly code: ErrorCode

  constructor(code: ErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'AppError'
    this.code = code
  }

  toPayload(): ErrorPayload {
    return { code: this.code, message: this.message }
  }
}

export class NotImplementedError extends AppError {
  constructor(seam: string) {
    super('NOT_IMPLEMENTED', `${seam} is not built yet`)
    this.name = 'NotImplementedError'
  }
}

export function isAppError(e: unknown): e is AppError {
  return e instanceof AppError
}
