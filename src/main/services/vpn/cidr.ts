// IPv4 and IPv6 address ranges in CIDR notation, matched locally. A list is turned into sorted,
// merged [start, end] intervals per address family; a lookup is a binary search.
import { isIPv4, isIPv6 } from 'node:net'

export interface RangeSet {
  /** True when the address lies inside any range. Anything that is not an IP address is false. */
  has(ip: string): boolean
  /** Number of CIDR lines that were understood. */
  readonly count: number
}

interface Parsed {
  version: 4 | 6
  value: bigint
}

function parseV4(text: string): bigint {
  return text.split('.').reduce((acc, part) => (acc << 8n) | BigInt(part), 0n)
}

function parseV6(text: string): bigint {
  let address = text
  // An IPv4 tail ("::ffff:1.2.3.4") stands for the last two groups.
  const lastColon = address.lastIndexOf(':')
  const tail = address.slice(lastColon + 1)
  if (tail.includes('.')) {
    const v4 = parseV4(tail)
    address = `${address.slice(0, lastColon + 1)}${(v4 >> 16n).toString(16)}:${(v4 & 0xffffn).toString(16)}`
  }
  const [head = '', rest, ...extra] = address.split('::')
  if (extra.length > 0) throw new Error('more than one ::')
  const groups = (part: string): string[] => (part === '' ? [] : part.split(':'))
  const front = groups(head)
  const back = rest === undefined ? [] : groups(rest)
  const missing = 8 - front.length - back.length
  const all = rest === undefined ? front : [...front, ...Array<string>(missing).fill('0'), ...back]
  return all.reduce((acc, group) => (acc << 16n) | BigInt(`0x${group}`), 0n)
}

/** An address as a family and a number; an IPv4-mapped IPv6 address ("::ffff:1.2.3.4") counts as IPv4. */
export function parseIp(text: string): Parsed | null {
  const ip = text.trim()
  if (isIPv4(ip)) return { version: 4, value: parseV4(ip) }
  if (!isIPv6(ip) || ip.includes('%')) return null
  const value = parseV6(ip)
  if (value >> 32n === 0xffffn) return { version: 4, value: value & 0xffff_ffffn }
  return { version: 6, value }
}

function parseCidr(line: string): { version: 4 | 6; start: bigint; end: bigint } | null {
  const [address = '', prefix, ...extra] = line.split('/')
  if (extra.length > 0) return null
  const ip = parseIp(address)
  if (!ip) return null
  const bits = ip.version === 4 ? 32 : 128
  // A mapped IPv6 prefix would need its length shifted; lists never carry one, so such a line is skipped.
  if (ip.version === 4 && isIPv6(address.trim())) return null
  const length = prefix === undefined ? bits : /^\d{1,3}$/.test(prefix) ? Number(prefix) : -1
  if (length < 0 || length > bits) return null
  const hostBits = BigInt(bits - length)
  const start = (ip.value >> hostBits) << hostBits
  return { version: ip.version, start, end: start | ((1n << hostBits) - 1n) }
}

type Interval = [bigint, bigint]

function merged(intervals: Interval[]): Interval[] {
  intervals.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  const out: Interval[] = []
  for (const [start, end] of intervals) {
    const last = out[out.length - 1]
    if (last && start <= last[1] + 1n) {
      if (end > last[1]) last[1] = end
    } else out.push([start, end])
  }
  return out
}

function contains(intervals: Interval[], value: bigint): boolean {
  let low = 0
  let high = intervals.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    const [start, end] = intervals[mid]!
    if (value < start) high = mid - 1
    else if (value > end) low = mid + 1
    else return true
  }
  return false
}

/** Builds a set from list texts: one CIDR (or bare address) per line, "#" starts a comment, bad lines are skipped. */
export function buildRanges(texts: readonly string[]): RangeSet {
  const v4: Interval[] = []
  const v6: Interval[] = []
  let count = 0
  for (const text of texts) {
    for (const raw of text.split('\n')) {
      const line = raw.split('#')[0]!.trim()
      if (line === '') continue
      const range = parseCidr(line)
      if (!range) continue
      count++
      ;(range.version === 4 ? v4 : v6).push([range.start, range.end])
    }
  }
  const four = merged(v4)
  const six = merged(v6)
  return {
    count,
    has(ip) {
      const parsed = parseIp(ip)
      if (!parsed) return false
      return contains(parsed.version === 4 ? four : six, parsed.value)
    }
  }
}
