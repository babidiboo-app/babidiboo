// The key a user creates on C411's own page. The site answers its page with the whole key once, and
// that answer is what is read: the page itself also shows a passkey and the last characters of older
// keys. The password goes to another address, which is never read.
const HOST = 'c411.org'
const PAGE = '/user/integrations'
const CREATE = '/api/profile/api-keys'

function pathOn(address: string): string | null {
  const url = URL.parse(address)
  return url?.protocol === 'https:' && url.host === HOST ? url.pathname : null
}

/** The page where keys are created. */
export function isKeyPage(address: string): boolean {
  return pathOn(address)?.replace(/\/$/, '') === PAGE
}

/** The page's request that creates a key; the same address read with GET only lists the old ones. */
export function isKeyRequest(method: string, address: string): boolean {
  return method === 'POST' && pathOn(address) === CREATE
}

/** The new key in the site's answer; null when it refused to create one. */
export function newKeyIn(body: string): string | null {
  try {
    const key = (JSON.parse(body) as { apiKey?: unknown } | null)?.apiKey
    return typeof key === 'string' && key.trim() !== '' ? key.trim() : null
  } catch {
    return null
  }
}
