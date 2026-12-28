// How a service lets babidiboo in without a copied key: ask for a request, the user accepts it on the
// service's own page, then the answer to `check` holds the key.
import type { DebridRenewal } from '../settings'

export interface Linked {
  key: string
  /** Real-Debrid only: what renews the key (main only). */
  renewal?: DebridRenewal
}

export interface LinkRequest {
  /** The code the user compares or types on the page; null when the address already carries it. */
  code: string | null
  /** The service's page where the user accepts. */
  pageUrl: string
  /** Epoch ms after which the service forgets the request. */
  expiresAt: number
  everyMs: number
  /**
   * null = not accepted yet. Throws ApiFailure 'notFound' when the request is over, 'refused' when it
   * will never work; 'busy' and AppError are worth another look.
   */
  check(signal: AbortSignal): Promise<Linked | null>
}

export type LinkSource = (signal: AbortSignal) => Promise<LinkRequest>
