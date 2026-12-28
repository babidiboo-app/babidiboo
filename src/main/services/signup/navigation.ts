// Which pages the sign-up window may show: the site's own, and, while the user pays, any https page
// (the payment company, then their bank, whose addresses nobody can list).
import type { SignupSite } from '@shared/types'

const OWN_HOST: Record<SignupSite, string> = {
  alldebrid: 'alldebrid.com',
  realdebrid: 'real-debrid.com',
  c411: 'c411.org'
}

/** The address to open for `address` (the site's own http links become https), or null when it may not open. */
export function allowedAddress(address: string, site: SignupSite, paying: boolean): string | null {
  const url = URL.parse(address)
  if (!url) return null
  const own = url.hostname === OWN_HOST[site] || url.hostname.endsWith(`.${OWN_HOST[site]}`)
  if (own && url.protocol === 'http:') url.protocol = 'https:'
  if (url.protocol !== 'https:' || url.username || url.password) return null
  return own || (paying && site !== 'c411') ? url.href : null
}

/** AllDebrid's plan pages, where paying starts whatever step the user is on. */
export function isPlanPage(address: string, site: SignupSite): boolean {
  const url = URL.parse(address)
  return site === 'alldebrid' && url !== null && allowedAddress(address, site, false) !== null && /^\/offer(\/|$)/.test(url.pathname)
}
