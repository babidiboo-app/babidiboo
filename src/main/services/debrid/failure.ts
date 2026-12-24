// How an outside answer or a local error becomes a MethodFailure code the Downloads tab can word.
import { AppError } from '@shared/errors'
import { causeCodes } from '../../http/polite'
import { DNS_UNREACHABLE } from '../../http/privateDns'
import { MethodFailure } from '../downloads/types'

/** What went wrong at the debrid service, before it is turned into a FailureCode. */
export type FailureKind =
  /** The key is wrong, missing or revoked. */
  | 'badKey'
  /** Not premium (any more) or the free trial ran out. */
  | 'subscription'
  /** The service refuses this request (quota, ban, size, virus, internal error). */
  | 'refused'
  /** The torrent or link cannot be fetched: dead, no peers, invalid, unavailable. */
  | 'noSource'
  /** The remote item is gone from the account (deleted, expired). */
  | 'notFound'
  /** Temporary: too many active torrents, slow down. Worth waiting and trying again. */
  | 'busy'
  | 'network'

export class ApiFailure extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string
  ) {
    super(message)
    this.name = 'ApiFailure'
  }
}

export function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

/** The error to throw when the signal stopped the work (pause or cancel). */
export function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason
  const error = new Error('Aborted')
  error.name = 'AbortError'
  return error
}

/** The service's name could not be looked up because no private DNS server answered (not a dropped connection). */
export function isPrivateDnsFailure(error: unknown): boolean {
  return causeCodes(error).includes(DNS_UNREACHABLE)
}

export function toMethodFailure(error: unknown): MethodFailure {
  if (error instanceof MethodFailure) return error
  if (error instanceof ApiFailure) {
    switch (error.kind) {
      case 'subscription':
        return new MethodFailure('subscriptionEnded', error.message)
      case 'noSource':
      case 'notFound':
        return new MethodFailure('noSource', error.message)
      case 'network':
        return new MethodFailure('network', error.message)
      case 'badKey':
      case 'refused':
      case 'busy':
        return new MethodFailure('serviceRefused', error.message)
    }
  }
  if (isPrivateDnsFailure(error)) return new MethodFailure('privateDns', error instanceof Error ? error.message : String(error))
  if (error instanceof AppError) {
    if (error.code === 'NETWORK') return new MethodFailure('network', error.message)
    if (error.code === 'SERVICE_BUSY') return new MethodFailure('serviceRefused', error.message)
  }
  if (error instanceof Error && (error as NodeJS.ErrnoException).code === 'ENOSPC') return new MethodFailure('diskFull', error.message)
  return new MethodFailure('unknown', error instanceof Error ? error.message : String(error))
}

/** The same, for the key check: what the setup screen needs to say. */
export function checkReason(error: unknown): 'badKey' | 'expired' | 'network' {
  if (error instanceof ApiFailure) {
    if (error.kind === 'subscription') return 'expired'
    if (error.kind === 'network') return 'network'
    return 'badKey'
  }
  if (error instanceof AppError) return 'network'
  throw error
}
