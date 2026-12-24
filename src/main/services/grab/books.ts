// Books, comics and manga: Z-Library and the torrent sites are asked at the same time and every copy found is
// ranked in one list (SPEC › Books — where it comes from). A series is a list of volumes; the whole series is looked
// for as packs first, then volume by volume.
import { AppError } from '@shared/errors'
import { BOOK_FORMATS, type BookDetails, type BookLanguage, type GrabTarget, type ReleaseRow } from '@shared/types'
import { matchBook } from '../books/match'
import type { BookMatch, WantedBook } from '../books/types'
import type { ChosenRelease, EnqueueItem, EnqueueRequest } from '../downloads/types'
import type { RawRelease } from '../indexers'
import { MIN_SEEDERS, trustOf, TRUST_PIPS } from '../releases'
import type { ZlibraryCopy } from '../zlibrary/types'
import { chosenTorrent, mergeReleases, releaseKey, SEARCH_BUDGET_MS, searchGroup, type Gather } from './search'
import type { AutoResult, Candidate, Kit, Ranking } from './types'

/** How the windows name Z-Library among the sites asked. */
const ZLIBRARY = 'Z-Library'

/** How many next copies a request carries, should the first one fail. */
const FALLBACKS = 4

/** Below this, a copy's name is too far from the book for Auto to take it; the Interactive list still shows it. */
const SURE = 0.6

/** How many of a book's other names are tried once its main one found nothing. */
const OTHER_NAMES = 3

type BookTarget = Extract<GrabTarget, { kind: 'book' | 'bookVolume' | 'bookSeries' }>

/** Everything needed to look for one book, one volume, or the packs of a series. */
export interface BookCtx {
  target: BookTarget
  title: string
  language: BookLanguage
  book: BookDetails
  /** What a copy must be. */
  wanted: WantedBook
  /** The files to fetch: one, or every volume still wanted of a series. */
  items: EnqueueItem[]
  downloadedNames: ReadonlySet<string>
}

/** What each source is asked, one round after the other until a copy Auto may take turns up. null = not asked. */
interface Round {
  zlibrary: string | null
  torrent: string | null
}

function bookItem(book: BookDetails, volume: number | null): EnqueueItem {
  const base = { kind: 'book' as const, fileIndex: null, bookId: book.id, bookKind: book.kind, authors: book.authors, bookTitles: [book.title, ...book.otherTitles] }
  if (volume === null) return { ...base, title: book.title, ...(book.year === null ? {} : { year: book.year }) }
  // A volume with only a number is titled as its series; the file name then holds the number alone.
  return { ...base, title: book.volumes?.find((v) => v.number === volume)?.title ?? book.title, series: book.title, volume }
}

/** `volumes`: for a series, the ones to fetch. */
export function bookCtx(kit: Kit, target: BookTarget, book: BookDetails, volumes: readonly number[] = []): BookCtx {
  const volume = target.kind === 'bookVolume' ? target.volume : null
  if (volume !== null && !book.volumes?.some((v) => v.number === volume)) throw new AppError('NOT_FOUND', `${book.title} has no volume ${volume}`)
  return {
    target,
    title: volume === null ? book.title : `${book.title} — Vol. ${volume}`,
    // The screens ask for the language before every search; a target without one comes from a button.
    language: target.language ?? 'en',
    book,
    wanted: { kind: book.kind, titles: [book.title, ...book.otherTitles], authors: book.authors, volume: target.kind === 'bookSeries' ? 'all' : volume },
    items: target.kind === 'bookSeries' ? volumes.map((v) => bookItem(book, v)) : [bookItem(book, volume)],
    downloadedNames: kit.services.downloads.downloadedNames()
  }
}

function roundsFor({ book, wanted }: BookCtx): Round[] {
  const { title } = book
  const others = book.otherTitles.filter((t) => t.toLowerCase() !== title.toLowerCase()).slice(0, OTHER_NAMES)
  // A torrent site finds packs and volumes alike by the series' name alone.
  if (wanted.volume === 'all') return [title, ...others].map((t) => ({ zlibrary: t, torrent: t }))
  if (wanted.volume !== null) {
    const n = wanted.volume
    return [{ zlibrary: `${title} ${n}`, torrent: title }, { zlibrary: title, torrent: `${title} ${n}` }, ...others.map((t) => ({ zlibrary: `${t} ${n}`, torrent: t }))]
  }
  // Sites match every word asked: the family name says enough, and a subtitle is often left out of a copy's name.
  const family = book.authors[0]?.split(/\s+/).at(-1)
  const short = title.split(':')[0]!.trim()
  const texts = [...new Set([family ? `${short} ${family}` : short, short, ...others])]
  return texts.map((t) => ({ zlibrary: t, torrent: t }))
}

/** One Z-Library search, kept in `gather` so the same question is never asked twice. False when the site did not answer. */
async function askZlibrary(kit: Kit, ctx: BookCtx, text: string, gather: Gather, signal: AbortSignal): Promise<boolean> {
  gather.sites.set(ZLIBRARY, 'searching')
  gather.onChange?.()
  try {
    const copies = await kit.services.zlibrary.search({ text, language: ctx.language, extensions: BOOK_FORMATS[ctx.book.kind] }, signal)
    gather.zlibrary.set(text, copies)
    return true
  } catch (error) {
    console.info(`[grab] Z-Library "${text}": ${String(error)}`)
    return false
  } finally {
    gather.sites.set(ZLIBRARY, 'done')
    gather.onChange?.()
  }
}

/** Every Z-Library copy found so far, each once. */
export const zlibraryCopies = (gather: Gather): ZlibraryCopy[] => [...new Map([...gather.zlibrary.values()].flat().map((c) => [c.id, c])).values()]

/**
 * Where a copy's format puts it: the formats of the kind in order, then nothing. A name that states none comes before
 * PDF for comics and manga (scans are shared as CBZ/CBR without saying so), last for text books. null = not a format
 * the app fetches.
 */
function formatRank(kind: WantedBook['kind'], format: string | null): number | null {
  const formats = BOOK_FORMATS[kind]
  if (format === null) return kind === 'book' ? formats.length : formats.indexOf('pdf') - 0.5
  const at = formats.indexOf(format)
  return at === -1 ? null : at
}

interface BookCandidate extends Candidate {
  match: BookMatch
}

function candidate(ctx: BookCtx, gather: Gather, newId: () => string, key: string, match: BookMatch, copy: Pick<ReleaseRow, 'source' | 'sizeBytes' | 'rawName' | 'site' | 'trust' | 'trustPips'>, request: Pick<EnqueueRequest, 'method' | 'release'>, facts: { format: string | null; language: BookLanguage | null; ok: boolean }, raw: RawRelease | null): BookCandidate | null {
  const rank = formatRank(ctx.book.kind, facts.format)
  // Neither another language nor a file the app does not fetch is what was asked for.
  if (rank === null || (facts.language !== null && facts.language !== ctx.language)) return null
  const id = gather.ids.get(key) ?? newId()
  gather.ids.set(key, id)
  const ok = facts.ok && match.sureness >= SURE
  return {
    match,
    raw,
    askFirst: false,
    ok,
    wrongLanguage: false,
    score: (ok ? 100 : 0) - rank * 10 + match.sureness,
    row: {
      ...copy,
      id,
      media: 'book',
      qualityLabel: facts.format?.toUpperCase() ?? '',
      codec: null,
      guessedCodec: null,
      qualityPips: Math.max(1, 5 - Math.floor(rank)),
      smallerFile: false,
      becomesMp3: false,
      languages: facts.language ? [facts.language] : null,
      languageGuess: null,
      resolution: null,
      missingMust: [],
      best: false,
      downloaded: ctx.downloadedNames.has(copy.rawName),
      version: null
    },
    request: { title: ctx.title, media: 'book', target: ctx.target, items: ctx.items, ...request }
  }
}

function zlibraryCandidate(kit: Kit, ctx: BookCtx, gather: Gather, c: ZlibraryCopy): BookCandidate | null {
  const said = { author: c.author, volume: c.volume }
  // A volume may be listed under its own title, with the series beside it.
  const match = matchBook({ name: c.title, ...said }, ctx.wanted) ?? (c.series ? matchBook({ name: `${c.series} ${c.title}`, ...said }, ctx.wanted) : null)
  // A collection is one file there: no single book or volume can be taken out of it.
  if (!match || match.pack) return null
  const { id, hash, dl, title, author, extension, sizeBytes, md5 } = c
  const release: ChosenRelease = { source: 'zlibrary', id, hash, dl, title, author, extension, sizeBytes, md5 }
  return candidate(
    ctx,
    gather,
    kit.newId,
    `zlibrary:${id}`,
    match,
    { source: 'zlibrary', sizeBytes, rawName: title, site: ZLIBRARY, trust: null, trustPips: 0 },
    { method: 'zlibrary', release },
    // The site states a language for nearly every book: one it leaves out may be any.
    { format: extension, language: c.language, ok: c.language !== null },
    null
  )
}

function torrentCandidate(kit: Kit, ctx: BookCtx, gather: Gather, raw: RawRelease): BookCandidate | null {
  const match = matchBook({ name: raw.title }, ctx.wanted)
  if (!match) return null
  const { format, language } = match.parsed
  const trust = trustOf(raw.seeders)
  return candidate(
    ctx,
    gather,
    kit.newId,
    releaseKey(raw),
    match,
    { source: 'torrent', sizeBytes: raw.sizeBytes, rawName: raw.title, site: raw.site, trust, trustPips: TRUST_PIPS[trust] },
    { method: kit.settings().downloadMethod, release: chosenTorrent(raw) },
    // A name that states no language is English.
    { format, language, ok: (raw.seeders ?? 0) >= MIN_SEEDERS && (language ?? 'en') === ctx.language },
    raw
  )
}

/** Best first: format, then how surely it is the book, Z-Library before torrents, one book before a pack, then sharers. */
function byBest(a: BookCandidate, b: BookCandidate): number {
  return (
    b.score - a.score ||
    Number(b.raw === null) - Number(a.raw === null) ||
    Number(a.match.pack) - Number(b.match.pack) ||
    (b.raw?.seeders ?? 0) - (a.raw?.seeders ?? 0)
  )
}

/** Ranks everything gathered so far for `ctx`, each usable copy carrying the next ones as fallbacks. */
function rankBooks(kit: Kit, ctx: BookCtx, gather: Gather): BookCandidate[] {
  const all = [
    ...zlibraryCopies(gather).map((c) => zlibraryCandidate(kit, ctx, gather, c)),
    ...gather.pool.map((raw) => torrentCandidate(kit, ctx, gather, raw))
  ]
    .filter((c) => c !== null)
    .sort(byBest)
  if (ctx.wanted.volume === 'all') return all
  const usable = all.filter((c) => c.ok)
  return all.map((c, i) => {
    const fallbacks = usable.filter((o) => o !== c).slice(0, FALLBACKS)
    return { ...c, row: { ...c.row, best: i === 0 && c.ok }, request: fallbacks.length > 0 ? { ...c.request, fallbacks: fallbacks.map((o) => o.request.release) } : c.request }
  })
}

const toRanking = (candidates: Candidate[]): Ranking => {
  const bestId = candidates[0]?.ok ? candidates[0].row.id : null
  return { candidates, bestId, safeId: bestId, nearMiss: null }
}

/** Asks both sources round by round until `enough`, keeping everything in `gather`. With `only`, that one site alone. */
async function search(kit: Kit, ctx: BookCtx, gather: Gather, only: string | undefined, enough: () => boolean): Promise<void> {
  if (gather.settled) return
  const deadlineAt = kit.now() + SEARCH_BUDGET_MS
  const signal = AbortSignal.timeout(SEARCH_BUDGET_MS)
  const author = ctx.book.authors[0]
  for (const { zlibrary, torrent } of roundsFor(ctx)) {
    const [found] = await Promise.all([
      torrent === null
        ? []
        : searchGroup(kit, [{ media: 'book', text: torrent, ...(author ? { author } : {}), ...(ctx.book.kind === 'manga' ? { content: ['anime' as const] } : {}) }], {
            deadlineAt,
            gather,
            accept: (title) => matchBook({ name: title }, ctx.wanted) !== null,
            ...(only === undefined ? {} : { only })
          }),
      zlibrary === null || only !== undefined || gather.zlibrary.has(zlibrary) ? true : askZlibrary(kit, ctx, zlibrary, gather, signal)
    ])
    gather.pool = mergeReleases(gather.pool, found)
    if (enough() || kit.now() >= deadlineAt) return
  }
}

/** The copies of one book or one volume, best first: the same list for Auto and Interactive. */
export async function bookRanking(kit: Kit, ctx: BookCtx, gather: Gather, only?: string): Promise<Ranking> {
  await search(kit, ctx, gather, only, () => rankBooks(kit, ctx, gather).some((c) => c.ok))
  return toRanking(rankBooks(kit, ctx, gather))
}

/** The packs of a series, each asked for just the wanted volumes it holds. */
function packs(kit: Kit, ctx: BookCtx, gather: Gather): BookCandidate[] {
  return rankBooks(kit, ctx, gather).flatMap((c) => {
    const { volumes } = c.match.parsed
    // A copy that names no volumes is a pack only when it says so ("complete").
    if (volumes === null && !c.match.pack) return []
    const items = volumes === null ? ctx.items : ctx.items.filter((i) => i.volume! >= volumes.from && i.volume! <= volumes.to)
    return items.length > 1 || (items.length === 1 && ctx.items.length === 1) ? [{ ...c, request: { ...c.request, items } }] : []
  })
}

/** Interactive for a whole series: its packs, best first (the volumes have lists of their own). */
export async function seriesRanking(kit: Kit, ctx: BookCtx, gather: Gather, only?: string): Promise<Ranking> {
  await search(kit, ctx, gather, only, () => packs(kit, ctx, gather).some((c) => c.ok))
  const [first, ...rest] = packs(kit, ctx, gather)
  return toRanking(first ? [{ ...first, row: { ...first.row, best: first.ok } }, ...rest] : [])
}

/**
 * Auto for a whole series (SPEC › Books — Whole series): the pack that brings the most volumes, the next one for what is
 * left, and so on; then each volume no pack holds on its own, from the copies already found, else asked of Z-Library.
 */
export async function autoSeries(kit: Kit, ctx: BookCtx, gather: Gather, only?: string): Promise<AutoResult> {
  const found = (await seriesRanking(kit, ctx, gather, only)).candidates.filter((c) => c.ok)
  const left = new Map(ctx.items.map((i) => [i.volume!, i]))
  const requests: EnqueueRequest[] = []
  for (;;) {
    let best: { copy: Candidate; items: EnqueueItem[] } | null = null
    for (const copy of found) {
      const items = copy.request.items.filter((i) => left.has(i.volume!))
      if (items.length > (best?.items.length ?? 1)) best = { copy, items }
    }
    if (!best) break
    const { copy, items } = best
    // Another pack stands in only when it holds all of these volumes.
    const fallbacks = found
      .filter((c) => c !== copy && items.every((i) => c.request.items.includes(i)))
      .slice(0, FALLBACKS)
      .map((c) => c.request.release)
    requests.push({ ...copy.request, items, ...(fallbacks.length > 0 ? { fallbacks } : {}) })
    for (const i of items) left.delete(i.volume!)
  }

  let answering = !gather.settled && only === undefined
  for (const volume of left.keys()) {
    const one = bookCtx(kit, { kind: 'bookVolume', bookId: ctx.book.id, volume, language: ctx.language }, ctx.book)
    let copy = rankBooks(kit, one, gather).find((c) => c.ok)
    const text = `${ctx.book.title} ${volume}`
    if (!copy && answering && !gather.zlibrary.has(text)) {
      // Asked one after the other: a site that stops answering is not asked for the volumes after it.
      answering = await askZlibrary(kit, one, text, gather, AbortSignal.timeout(SEARCH_BUDGET_MS))
      copy = rankBooks(kit, one, gather).find((c) => c.ok)
    }
    if (copy) requests.push(copy.request)
  }
  return { requests, ask: null }
}
