// Byte ranges of a file already on disk, as sorted, non-touching [start, endExclusive) pairs.
// The multi-connection downloader records what it wrote here and persists it in http_parts, so a
// restart carries on from the gaps.
export type Range = readonly [start: number, end: number]

/** Adds [start, end) and merges overlapping or touching neighbours. Returns a new list. */
export function addRange(ranges: readonly Range[], start: number, end: number): Range[] {
  if (end <= start) return [...ranges]
  const out: Range[] = []
  let s = start
  let e = end
  let placed = false
  for (const range of ranges) {
    if (range[1] < s) out.push(range)
    else if (range[0] > e) {
      if (!placed) {
        out.push([s, e])
        placed = true
      }
      out.push(range)
    } else {
      s = Math.min(s, range[0])
      e = Math.max(e, range[1])
    }
  }
  if (!placed) out.push([s, e])
  return out
}

/** The parts of [0, total) not covered by `ranges`. */
export function gaps(ranges: readonly Range[], total: number): Range[] {
  const out: Range[] = []
  let at = 0
  for (const [start, end] of ranges) {
    if (start > at) out.push([at, Math.min(start, total)])
    at = Math.max(at, end)
    if (at >= total) break
  }
  if (at < total) out.push([at, total])
  return out.filter(([s, e]) => e > s)
}

export function covered(ranges: readonly Range[], total: number): number {
  let sum = 0
  for (const [start, end] of ranges) sum += Math.max(0, Math.min(end, total) - Math.min(start, total))
  return sum
}

/** Cuts every range into pieces of at most `size` bytes. */
export function chop(ranges: readonly Range[], size: number): Range[] {
  const out: Range[] = []
  for (const [start, end] of ranges) for (let at = start; at < end; at += size) out.push([at, Math.min(end, at + size)])
  return out
}

/** Reads the JSON stored in http_parts.done_ranges; anything malformed counts as nothing done. */
export function parseRanges(json: string): Range[] {
  try {
    const value: unknown = JSON.parse(json)
    if (!Array.isArray(value)) return []
    let out: Range[] = []
    for (const item of value) {
      if (!Array.isArray(item) || item.length !== 2) return []
      const [s, e] = item as unknown[]
      if (!Number.isSafeInteger(s) || !Number.isSafeInteger(e) || (s as number) < 0 || (e as number) <= (s as number)) return []
      out = addRange(out, s as number, e as number)
    }
    return out
  } catch {
    return []
  }
}
