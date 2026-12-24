// The private DNS for service tests: IP addresses come back as they are, any name fails as not
// found. No test ever looks a real name up.
import { isIP } from 'node:net'
import type { PrivateDns } from '../../src/main/http/privateDns'

export const testDns: PrivateDns = {
  async lookup(hostname) {
    const family = isIP(hostname)
    if (family !== 0) return [{ address: hostname, family: family as 4 | 6 }]
    throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' })
  }
}
