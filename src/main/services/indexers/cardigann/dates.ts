// Dates as torrent sites write them. Every function returns an ISO-8601 UTC string or throws
// DateError. A time without a zone is read as UTC.
export class DateError extends Error {}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

// ── layouts ("yyyy-MM-dd HH:mm:ss zzz", the .NET style Cardigann definitions use) ──

/** Go-style layouts ("2006-01-02 15:04") are rewritten to the same token style first. */
function normaliseLayout(layout: string): string {
  if (!/2006|Jan|15:04|01\/02|Mon/.test(layout)) return layout
  return layout
    .replace('2006', 'yyyy')
    .replace('January', 'MMMM')
    .replace('Jan', 'MMM')
    .replace('Monday', 'dddd')
    .replace('Mon', 'ddd')
    .replace('15', 'HH')
    .replace('01', 'MM')
    .replace('02', 'dd')
    .replace('03', 'hh')
    .replace('04', 'mm')
    .replace('05', 'ss')
    .replace('PM', 'tt')
    .replace('-07:00', 'zzz')
    .replace('Z07:00', 'zzz')
}

interface Piece {
  field: 'year' | 'month' | 'monthName' | 'day' | 'weekday' | 'hour' | 'hour12' | 'minute' | 'second' | 'fraction' | 'meridiem' | 'zone' | null
  pattern: string
  twoDigitYear?: boolean
}

function tokenise(layout: string): Piece[] {
  const pieces: Piece[] = []
  const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')
  for (let i = 0; i < layout.length; ) {
    const rest = layout.slice(i)
    const c = layout[i]!
    if (c === "'") {
      const end = layout.indexOf("'", i + 1)
      const literal = layout.slice(i + 1, end < 0 ? undefined : end)
      pieces.push({ field: null, pattern: escape(literal) })
      i = end < 0 ? layout.length : end + 1
    } else if (c === '\\') {
      pieces.push({ field: null, pattern: escape(layout[i + 1] ?? '') })
      i += 2
    } else if ('yMdHhmsftzF'.includes(c)) {
      const n = /^(.)\1*/.exec(rest)![0].length
      i += n
      switch (c) {
        case 'y':
          pieces.push({ field: 'year', pattern: n >= 3 ? '(\\d{4})' : '(\\d{2})', twoDigitYear: n < 3 })
          break
        case 'M':
          pieces.push(n >= 3 ? { field: 'monthName', pattern: '([A-Za-z]+)' } : { field: 'month', pattern: '(\\d{1,2})' })
          break
        case 'd':
          pieces.push(n >= 3 ? { field: 'weekday', pattern: '([A-Za-z]+)' } : { field: 'day', pattern: '(\\d{1,2})' })
          break
        case 'H':
          pieces.push({ field: 'hour', pattern: '(\\d{1,2})' })
          break
        case 'h':
          pieces.push({ field: 'hour12', pattern: '(\\d{1,2})' })
          break
        case 'm':
          pieces.push({ field: 'minute', pattern: '(\\d{1,2})' })
          break
        case 's':
          pieces.push({ field: 'second', pattern: '(\\d{1,2})' })
          break
        case 'f':
        case 'F':
          pieces.push({ field: 'fraction', pattern: '(\\d{1,9})' })
          break
        case 't':
          pieces.push({ field: 'meridiem', pattern: '([AaPp])[Mm]?' })
          break
        case 'z':
          pieces.push({ field: 'zone', pattern: '([+-]\\d{1,2}(?::?\\d{2})?|Z)' })
          break
      }
    } else if (/\s/.test(c)) {
      pieces.push({ field: null, pattern: '\\s+' })
      i++
      while (/\s/.test(layout[i] ?? '')) i++
    } else {
      pieces.push({ field: null, pattern: escape(c) })
      i++
    }
  }
  return pieces
}

function zoneMinutes(zone: string): number {
  if (zone === 'Z') return 0
  const m = /^([+-])(\d{1,2}):?(\d{2})?$/.exec(zone)
  if (!m) return 0
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0))
}

function iso(parts: { year: number; month: number; day: number; hour: number; minute: number; second: number; ms?: number }, offsetMinutes = 0): string {
  const t = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, parts.ms ?? 0) - offsetMinutes * 60_000
  const d = new Date(t)
  if (Number.isNaN(t)) throw new DateError('Invalid date')
  return d.toISOString()
}

/** Parses `text` with a layout such as "yyyy-MM-dd HH:mm:ss zzz". A missing year means this year. */
export function parseWithLayout(text: string, layout: string, now: Date = new Date()): string {
  const pieces = tokenise(normaliseLayout(layout))
  const match = new RegExp(`^\\s*${pieces.map((p) => p.pattern).join('')}\\s*$`).exec(text)
  if (!match) throw new DateError(`"${text}" does not fit "${layout}"`)
  const v: Partial<Record<NonNullable<Piece['field']>, string>> = {}
  let group = 1
  let twoDigit = false
  for (const piece of pieces) {
    if (!piece.field) continue
    v[piece.field] = match[group++]
    if (piece.twoDigitYear) twoDigit = true
  }
  let year = v.year === undefined ? now.getUTCFullYear() : Number(v.year)
  if (twoDigit) year += year < 70 ? 2000 : 1900
  let month = v.month === undefined ? 1 : Number(v.month)
  if (v.monthName !== undefined) {
    const name = v.monthName.toLowerCase().replace(/\.$/, '')
    const index = MONTHS.findIndex((m) => name.length >= 3 && m.startsWith(name))
    if (index < 0) throw new DateError(`Unknown month "${v.monthName}"`)
    month = index + 1
  }
  let hour = v.hour !== undefined ? Number(v.hour) : 0
  if (v.hour12 !== undefined) {
    hour = Number(v.hour12) % 12
    if (v.meridiem?.toLowerCase() === 'p') hour += 12
  }
  const fraction = v.fraction ? Number(v.fraction.padEnd(3, '0').slice(0, 3)) : 0
  return iso(
    { year, month, day: v.day === undefined ? 1 : Number(v.day), hour, minute: Number(v.minute ?? 0), second: Number(v.second ?? 0), ms: fraction },
    v.zone ? zoneMinutes(v.zone) : 0
  )
}

// ── relative and fuzzy dates ───────────────────────────────────────────────

const UNIT_MS: [RegExp, number][] = [
  [/^(sec|s$)/, 1000],
  [/^(min|m$)/, 60_000],
  [/^(hour|hr|h$)/, 3_600_000],
  [/^(day|d$)/, 86_400_000],
  [/^(week|wk|w$)/, 7 * 86_400_000],
  [/^(month|mo)/, 30 * 86_400_000],
  [/^(year|y$)/, 365 * 86_400_000]
]

/** "2 hours 1 day ago", "3 weeks ago", "now". */
export function fromTimeAgo(text: string, now: Date = new Date()): string {
  const lower = text.toLowerCase()
  if (lower.includes('now')) return now.toISOString()
  const cleaned = lower.replace(/,/g, '').replace(/\bago\b/g, '').replace(/\band\b/g, '')
  let ms = 0
  let matched = false
  for (const m of cleaned.matchAll(/\s*?([\d.]+)\s*?([^\d\s.]+)\s*?/g)) {
    const unit = UNIT_MS.find(([re]) => re.test(m[2]!))
    if (!unit) throw new DateError(`Unknown time unit "${m[2]}"`)
    ms += Number(m[1]) * unit[1]
    matched = true
  }
  if (!matched) throw new DateError(`Not a relative time: "${text}"`)
  return new Date(now.getTime() - ms).toISOString()
}

function timeOfDay(text: string): { hour: number; minute: number; second: number } {
  const m = /(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?\s*([ap])?m?/i.exec(text.trim())
  if (!m || text.trim() === '') return { hour: 0, minute: 0, second: 0 }
  let hour = Number(m[1])
  if (m[4]) hour = (hour % 12) + (m[4].toLowerCase() === 'p' ? 12 : 0)
  return { hour, minute: Number(m[2] ?? 0), second: Number(m[3] ?? 0) }
}

/** Dates in any of the loose forms sites print; tried from most to least specific. */
export function fromUnknown(input: string, now: Date = new Date()): string {
  const text = input.trim()
  if (/^\d{9,13}$/.test(text)) {
    const n = Number(text)
    return new Date(text.length > 10 ? n : n * 1000).toISOString()
  }
  if (/\bnow\b/i.test(text)) return now.toISOString()
  if (/\bago\b/i.test(text)) return fromTimeAgo(text, now)
  const day = /\b(today|yesterday|tomorrow)\b[\s,]*(?:at\s*)?/i.exec(text)
  if (day) {
    const t = timeOfDay(text.replace(day[0], ''))
    const shift = day[1]!.toLowerCase() === 'yesterday' ? -1 : day[1]!.toLowerCase() === 'tomorrow' ? 1 : 0
    return iso({ year: now.getUTCFullYear(), month: now.getUTCMonth() + 1, day: now.getUTCDate() + shift, ...t })
  }
  // A bare time of day ("12:25am") is today.
  if (/^\d{1,2}:\d{2}(:\d{2})?\s*([ap]m)?$/i.test(text)) {
    return iso({ year: now.getUTCFullYear(), month: now.getUTCMonth() + 1, day: now.getUTCDate(), ...timeOfDay(text) })
  }
  // "09-14 10:00" has no year: it is this year.
  const bare = /^(\d{1,2}-\d{1,2})(\s|$)/.exec(text)
  const completed = bare ? `${now.getUTCFullYear()}-${text}` : text
  const parsed = Date.parse(/(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC)\s*$/i.test(completed) ? completed : `${completed} UTC`)
  if (Number.isNaN(parsed)) {
    const plain = Date.parse(completed)
    if (Number.isNaN(plain)) throw new DateError(`Unreadable date: "${input}"`)
    return new Date(plain).toISOString()
  }
  return new Date(parsed).toISOString()
}
