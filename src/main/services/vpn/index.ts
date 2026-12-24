// "Do you seem to be behind a VPN?" before a direct torrent download starts (SPEC: torrent mode).
// One IP-echo request, then a local match against a cached list of known VPN / hosting ranges. A
// warning, never a block: when the address is not in the list, or the check cannot run, the person
// is asked.
import { join } from 'node:path'
import { createPoliteClient, fetchTransport, type Transport } from '../../http/polite'
import type { ServiceDeps } from '../deps'
import { parseIp } from './cidr'
import { createRangeList, type RangeList } from './ranges'

/**
 * Plain-text answer: the caller's address, nothing else. api64 answers over IPv6 when this computer has it
 * (the address a peer would see), over IPv4 otherwise. Free, no key.
 */
export const IP_ECHO_URL = 'https://api64.ipify.org'
const ECHO_TIMEOUT_MS = 8000

export interface VpnGuard {
  /**
   * True when the person must be warned before a direct torrent download starts: the public address
   * is not in the VPN list, or it (or the list) could not be found. False when the warning is off or
   * the address is in the list.
   */
  shouldWarn(): Promise<boolean>
}

export interface VpnGuardOptions {
  now?: () => number
  /** Transport for the address lookup. Tests inject one. */
  transport?: Transport
  ranges?: RangeList
  log?: (message: string, error?: unknown) => void
}

export function createVpnGuard(deps: ServiceDeps, options: VpnGuardOptions = {}): VpnGuard {
  const { settings, http, paths } = deps
  const log = options.log ?? ((message, error) => console.warn(`[vpn] ${message}`, error ?? ''))
  const list = options.ranges ?? createRangeList({ http, dir: join(paths.userData, 'vpn-ranges'), now: options.now, log })
  const echo = createPoliteClient({ transport: options.transport ?? fetchTransport, maxRetries: 0 })

  /** True when the public address is in the VPN list. Never throws. */
  async function behindVpn(): Promise<boolean> {
    let ip: string
    try {
      ip = (await echo.text({ url: IP_ECHO_URL, timeoutMs: ECHO_TIMEOUT_MS })).trim()
    } catch (error) {
      log('the address lookup could not run', error)
      return false
    }
    if (!parseIp(ip)) {
      log('the address lookup did not answer with an address')
      return false
    }
    try {
      const ranges = await list.ranges()
      if (ranges !== null) return ranges.has(ip)
      log('no VPN address list is available')
    } catch (error) {
      log('the VPN address list could not be read', error)
    }
    return false
  }

  return {
    async shouldWarn() {
      if (!settings.get().torrent.vpnWarning) return false
      return !(await behindVpn())
    }
  }
}
