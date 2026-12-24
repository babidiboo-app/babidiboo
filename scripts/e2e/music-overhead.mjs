// Where a music page's time to first content went, from a music run made with BABIDIBOO_MUSIC_TRACE=1:
//   node scripts/e2e/music-overhead.mjs <run folder>
// For each timed step of report.json (detail.at = click, detail.firstMs = first useful content), the
// window from the click to the content is split into:
//   api     the page's own requests were under way (the services' answer time: the floor);
//   busy    waiting after one of the page's own requests was refused busy (429/503), or with a request
//           of its own in line while the host's busy pause (from any page's or picture's refusal) ran;
//   behind  none of its own requests under way, but another page's (or a picture's) was: queued behind work it did not need;
//   pace    none of the above, a request of its own waiting in line for its host's published rate
//           (MusicBrainz one a second, the Cover Art Archive one every two): the services' rule;
//   app     the rest: IPC, rendering, work between requests (the app's own overhead).
// Also counts requests and busy answers per host for the whole run.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2]
if (!dir) throw new Error('usage: node scripts/e2e/music-overhead.mjs <run folder>')
const report = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8'))
const log = readFileSync(join(dir, 'main.log'), 'utf8').split('\n')

// The address may hold spaces (search words): it runs up to the status.
const TRACE = /^(\S+) LOG \[music\] trace (GET|POST) (.+?) (\d{3}) queued (\d+) ms, took (\d+) ms, priority (-?[\d.]+), for ([^,]+)(?:, busy (\S+) zone, pause ([\d.]+) ms)?$/
const OPENED = /^(\S+) LOG \[music\] trace page (\d+) opened$/
const requests = []
const opened = []
for (const line of log) {
  let m = TRACE.exec(line)
  if (m) {
    const end = Date.parse(m[1])
    const took = Number(m[6])
    requests.push({ method: m[2], host: m[3].split('/')[0], url: m[3], status: Number(m[4]), start: end - took, end, queued: Number(m[5]), tag: m[8], zone: m[9] ?? null, pause: Number(m[10] ?? 0) })
    continue
  }
  m = OPENED.exec(line)
  if (m) opened.push({ at: Date.parse(m[1]), page: `page ${m[2]}` })
}

/** Merged [from, to) intervals, clipped to [lo, hi). */
function union(intervals, lo, hi) {
  const cut = intervals.map(([a, b]) => [Math.max(a, lo), Math.min(b, hi)]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])
  const out = []
  for (const [a, b] of cut) {
    const last = out.at(-1)
    if (last && a <= last[1]) last[1] = Math.max(last[1], b)
    else out.push([a, b])
  }
  return out
}
/** Where two merged interval lists overlap. */
function intersect(a, b) {
  const out = []
  for (const [x, y] of a) for (const [c, d] of b) if (Math.min(y, d) > Math.max(x, c)) out.push([Math.max(x, c), Math.min(y, d)])
  return out
}
const length = (intervals) => intervals.reduce((sum, [a, b]) => sum + b - a, 0)
/** `intervals` minus `minus`, both merged. */
function subtract(intervals, minus) {
  const out = []
  for (const [a, b] of intervals) {
    let from = a
    for (const [c, d] of minus) {
      if (d <= from || c >= b) continue
      if (c > from) out.push([from, c])
      from = Math.max(from, d)
    }
    if (from < b) out.push([from, b])
  }
  return out
}

const rows = []
for (const s of report.steps) {
  const d = s.detail
  if (!d?.at || d.firstMs === undefined) continue
  const lo = d.at
  const hi = d.at + d.firstMs
  // The page this click opened; a tab on the same artist page opens none, so the page before it.
  const page = opened.find((o) => o.at >= lo - 50 && o.at <= hi)?.page ?? opened.filter((o) => o.at <= lo).at(-1)?.page
  const own = requests.filter((r) => r.tag === page)
  const api = union(
    own.map((r) => [r.start, r.end]),
    lo,
    hi
  )
  // After each busy answer, until that page's next request starts.
  const busyPauses = own
    .filter((r) => r.status === 429 || r.status === 503)
    .map((r) => [r.end, own.find((x) => x.start >= r.end)?.start ?? hi])
  // A refusal pauses its whole host: a request of this page waiting in line meanwhile waits on the
  // service too, whoever was refused.
  const hostPauses = (host) => union(requests.filter((r) => r.host === host && r.pause > 0).map((r) => [r.end, r.end + r.pause]), lo, hi)
  const inLine = own.filter((r) => r.queued > 0).map((r) => ({ host: r.host, wait: union([[r.start - r.queued, r.start]], lo, hi) }))
  const pausedInLine = inLine.flatMap(({ host, wait }) => intersect(wait, hostPauses(host)))
  const busy = subtract(union([...busyPauses, ...pausedInLine], lo, hi), api)
  const others = union(
    requests.filter((r) => r.tag !== page).map((r) => [r.start, r.end]),
    lo,
    hi
  )
  const behind = subtract(subtract(others, api), busy)
  const pace = subtract(subtract(subtract(union(inLine.flatMap(({ wait }) => wait), lo, hi), api), busy), behind)
  const apiMs = length(api)
  const busyMs = length(busy)
  const behindMs = length(behind)
  const paceMs = length(pace)
  rows.push({
    step: s.step,
    firstMs: d.firstMs,
    apiMs,
    busyMs,
    behindMs,
    paceMs,
    appMs: d.firstMs - apiMs - busyMs - behindMs - paceMs,
    requests: own.filter((r) => r.start >= lo - 50 && r.start < hi).length,
    refused: own.filter((r) => r.end >= lo && r.end <= hi && (r.status === 429 || r.status === 503)).length
  })
}

const sec = (ms) => (ms / 1000).toFixed(1).padStart(6)
console.log(`${'step'.padEnd(52)}  first    api   busy behind   pace    app  req  503`)
for (const r of rows) console.log(`${r.step.slice(0, 52).padEnd(52)} ${sec(r.firstMs)} ${sec(r.apiMs)} ${sec(r.busyMs)} ${sec(r.behindMs)} ${sec(r.paceMs)} ${sec(r.appMs)} ${String(r.requests).padStart(4)} ${String(r.refused).padStart(4)}`)
const hosts = {}
for (const r of requests) {
  const h = (hosts[r.host] ??= { requests: 0, busy: 0, zones: {}, paused: 0 })
  h.requests++
  if (r.status === 429 || r.status === 503) {
    h.busy++
    h.zones[r.zone ?? '?'] = (h.zones[r.zone ?? '?'] ?? 0) + 1
    h.paused += r.pause
  }
}
console.log('\nrequests per host (busy = 429/503, by rate-limit zone; paused = total busy pauses):')
for (const [host, h] of Object.entries(hosts).sort((a, b) => b[1].requests - a[1].requests))
  console.log(`  ${host.padEnd(28)} ${String(h.requests).padStart(5)}  busy ${h.busy}${h.busy ? ` ${JSON.stringify(h.zones)}, paused ${(h.paused / 1000).toFixed(1)} s` : ''}`)
// Answered more than once with 200 in the run: the disk cache should have served the repeats. POSTs
// (ListenBrainz plays) share one URL for different bodies, which the trace does not show: left out.
const answered = {}
for (const r of requests) if (r.status === 200 && r.method === 'GET') answered[r.url] = (answered[r.url] ?? 0) + 1
const repeats = Object.entries(answered).filter(([, n]) => n > 1)
console.log(`\nasked again after a 200 (should be none): ${repeats.length}`)
for (const [url, n] of repeats.slice(0, 10)) console.log(`  ${n}x ${url.slice(0, 120)}`)
console.log(`\ncrashes: ${report.crashes?.length ?? 'not recorded'}; page errors: ${report.pageErrors.length}; steps failed: ${report.steps.filter((s) => !s.ok).length}`)
