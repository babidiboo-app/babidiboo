// Semantic-version comparison for release tags and feed versions (semver.org §11).
// Accepts an optional leading "v"; build metadata (+...) is ignored in ordering.

export interface ParsedVersion {
  major: number
  minor: number
  patch: number
  /** Dot-separated pre-release identifiers; empty for a normal release. */
  pre: string[]
}

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

/** Null when `text` is not a semantic version. */
export function parseVersion(text: string): ParsedVersion | null {
  const match = VERSION.exec(text.trim())
  if (!match) return null
  const [, major, minor, patch, pre] = match
  return { major: Number(major), minor: Number(minor), patch: Number(patch), pre: pre ? pre.split('.') : [] }
}

const isNumeric = (id: string): boolean => /^\d+$/.test(id)

function comparePre(a: string[], b: string[]): number {
  // A release outranks any pre-release of the same numbers.
  if (a.length === 0 || b.length === 0) return a.length === b.length ? 0 : a.length === 0 ? 1 : -1
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i]!
    const y = b[i]!
    if (x === y) continue
    if (isNumeric(x) && isNumeric(y)) return Number(x) < Number(y) ? -1 : 1
    // Numeric identifiers rank below alphanumeric ones; those compare as plain text.
    if (isNumeric(x) !== isNumeric(y)) return isNumeric(x) ? -1 : 1
    return x < y ? -1 : 1
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1
}

/** Negative when a < b, 0 when equal, positive when a > b. Throws on a non-semver input. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x) throw new Error(`Not a version: ${a}`)
  if (!y) throw new Error(`Not a version: ${b}`)
  return (
    Math.sign(x.major - y.major) * 4 ||
    Math.sign(x.minor - y.minor) * 4 ||
    Math.sign(x.patch - y.patch) * 4 ||
    comparePre(x.pre, y.pre)
  )
}

/** True when `candidate` is strictly newer than `current`. A malformed candidate is never newer. */
export function isNewer(candidate: string, current: string): boolean {
  if (!parseVersion(candidate) || !parseVersion(current)) return false
  return compareVersions(candidate, current) > 0
}
