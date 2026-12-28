// Books, comics and manga: Z-Library and the torrent sites are asked at the same time and every copy found is
// ranked in one list (SPEC › Books — where it comes from). A series is a list of volumes; the whole series is looked
// for as packs first, then volume by volume. An audiobook comes from the torrent sites alone: Z-Library has text only.
import { AppError } from '@shared/errors'
import { fold } from '@shared/fuzzy'
import { BOOK_FORMATS, type BookDetails, type BookLanguage, type GrabTarget, type ReleaseRow } from '@shared/types'
import { matchAudiobook, type AudiobookMatch } from '../books/audio'
import { holdsTitle, matchBook } from '../books/match'
import type { BookMatch, WantedBook } from '../books/types'
import type { ChosenRelease, EnqueueItem, EnqueueRequest } from '../downloads/types'
import type { RawRelease } from '../indexers'
import { MIN_SEEDERS, trustOf, TRUST_PIPS } from '../releases'
import type { ZlibraryCopy } from '../zlibrary/types'
import { groupEditions, groupReadings, groupScans, inWords, type CopyEdition } from './bookEditions'
import { chosenTorrent, mergeReleases, newGather, releaseKey, SEARCH_BUDGET_MS, searchGroup, type Gather, type Looked } from './search'
import type { AutoResult, Candidate, Kit, Ranking } from './types'

/** How the windows name Z-Library among the sites asked. */
const ZLIBRARY = 'Z-Library'

/** How many next copies a request carries, should the first one fail. */
const FALLBACKS = 4

/** Below this, a copy's name is too far from the book for Auto to take it; the Interactive list still shows it. */
const SURE = 0.6

/** How far coloured manga stand behind plain ones: after every scan format, before a plain PDF. */
const COLOURED_BEHIND = 1.75

const EAST_ASIAN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

/** How many names of a book are tried beside the first. */
const OTHER_NAMES = 3

type BookTarget = Extract<GrabTarget, { kind: 'book' | 'bookVolume' | 'bookSeries' }>

/** Everything needed to look for one book, one volume, or the packs of a series. */
export interface BookCtx {
  target: BookTarget
  title: string
  language: BookLanguage
  /** The book read aloud is wanted, not its text. */
  audio: boolean
  book: BookDetails
  /** What a copy must be. */
  wanted: WantedBook
  /** Names only copies in the wanted language carry: one that states no language is in it when it has one of these. */
  tellingTitles: string[]
  /** The files to fetch: one, or every volume still wanted of a series. */
  items: EnqueueItem[]
  downloadedNames: ReadonlySet<string>
}

/** What each source is asked, one round after the other until a copy Auto may take turns up. null = not asked. */
interface Round {
  zlibrary: string | null
  torrent: string | null
}

/** The names in their order, each kept where it first comes. */
function eachOnce(titles: readonly string[]): string[] {
  const seen = new Set<string>()
  return titles.filter((title) => {
    // A name in another script folds to nothing.
    const key = fold(title) || title
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** The names in `language` that no English copy goes by. None when the English name is not known: they may be the same. */
function tellingTitles({ titlesIn }: BookDetails, language: BookLanguage): string[] {
  const english = titlesIn?.en
  if (language === 'en' || !english) return []
  // Either within the other counts as the same: "Le Hobbit" and "The Hobbit" differ by their article alone.
  return (titlesIn[language] ?? []).filter((title) => !holdsTitle(title, english) && !english.some((name) => holdsTitle(name, [title])))
}

function bookItem(book: BookDetails, volume: number | null, bookTitles: string[]): EnqueueItem {
  const base = { kind: 'book' as const, fileIndex: null, bookId: book.id, bookKind: book.kind, authors: book.authors, bookTitles }
  if (volume === null) return { ...base, title: book.title, ...(book.year === null ? {} : { year: book.year }) }
  // A volume with only a number is titled as its series; the file name then holds the number alone.
  return { ...base, title: book.volumes?.find((v) => v.number === volume)?.title ?? book.title, series: book.title, volume }
}

/** `volumes`: for a series, the ones to fetch. */
export function bookCtx(kit: Kit, target: BookTarget, book: BookDetails, volumes: readonly number[] = []): BookCtx {
  const volume = target.kind === 'bookVolume' ? target.volume : null
  const only = target.kind === 'bookSeries' && book.volumes?.length === 1 ? book.volumes[0]!.number : null
  const audio = target.kind === 'book' && target.audio === true
  if (volume !== null && !book.volumes?.some((v) => v.number === volume)) throw new AppError('NOT_FOUND', `${book.title} has no volume ${volume}`)
  // The screens ask for the language before every search; a target without one comes from a button.
  const language = target.language ?? 'en'
  const titles = eachOnce([book.title, ...book.otherTitles, ...(book.titlesIn?.[language] ?? [])])
  return {
    target,
    title: volume === null ? book.title : `${book.title} — Vol. ${volume}`,
    language,
    tellingTitles: tellingTitles(book, language),
    audio,
    book,
    wanted: {
      kind: book.kind,
      titles,
      authors: book.authors,
      ...(book.novelists ? { novelists: book.novelists } : {}),
      // The copies of a series of one volume are the copies of that volume.
      volume: target.kind === 'bookSeries' ? (only ?? 'all') : volume,
      volumeTitle: book.volumes?.find((v) => v.number === (only ?? volume))?.title ?? null,
      ...(book.volumes?.length ? { lastVolume: Math.max(...book.volumes.map((v) => v.number)) } : {})
    },
    items: target.kind === 'bookSeries' ? volumes.map((v) => bookItem(book, v, titles)) : [{ ...bookItem(book, volume, titles), ...(audio ? { audio } : {}) }],
    downloadedNames: kit.services.downloads.downloadedNames()
  }
}

/** The names to ask for, those in the wanted language first: they take the place of others, so no site is asked more. */
function namesToAsk({ book, language }: BookCtx): string[] {
  const { title, otherTitles, titlesIn } = book
  const count = 1 + Math.min(OTHER_NAMES, otherTitles.length)
  const own = titlesIn?.[language] ?? []
  const main = fold(title)
  // The main name keeps a place: many copies carry it whatever their language.
  const first = own.some((t) => fold(t) === main) ? [title, ...own] : [...own.slice(0, Math.max(1, count - 1)), title]
  return eachOnce([...first, ...otherTitles]).slice(0, count)
}

function roundsFor(ctx: BookCtx): Round[] {
  const { audio, book, wanted } = ctx
  const names = namesToAsk(ctx)
  const first = names[0]!
  // Asked with the novelist's name, Z-Library lists the novels a manga is drawn from.
  const family = book.authors.find((name) => !book.novelists?.includes(name))?.split(/\s+/).at(-1)
  const signed = (name: string): string => (family ? `${name} ${family}` : name)
  // A torrent site finds packs and volumes alike by the series' name alone. Z-Library puts other books of that name
  // before a series' volumes ("Vagabond 5" lists none of the French ones), unless the author is asked too.
  if (wanted.volume === 'all') return names.map((t) => ({ zlibrary: signed(t), torrent: t }))
  if (wanted.volume !== null) {
    const n = wanted.volume
    return [{ zlibrary: signed(first), torrent: first }, ...names.map((t) => ({ zlibrary: `${t} ${n}`, torrent: t === first ? `${first} ${n}` : t }))]
  }
  // Sites match every word asked: the family name says enough, and a subtitle is often left out of a copy's name.
  const [short, ...others] = names.map((t) => (t === book.title ? t.split(':')[0]!.trim() : t))
  const texts = [...new Set([signed(short!), short!, ...others])]
  return texts.map((t) => ({ zlibrary: audio ? null : t, torrent: t }))
}

/** One Z-Library search, kept in `gather` so the same question is never asked twice. False when the site did not answer. */
async function askZlibrary(kit: Kit, ctx: BookCtx, text: string, gather: Gather, signal: AbortSignal): Promise<boolean> {
  gather.sites.set(ZLIBRARY, 'searching')
  gather.onChange?.()
  try {
    const looked = await gather.looked
    if (looked) gather.printings = looked.printings
    const known = looked?.answers.get(text)
    gather.zlibrary.set(text, known ?? (await kit.services.zlibrary.search({ text, language: ctx.language, extensions: BOOK_FORMATS[ctx.book.kind] }, signal)))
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
  /** Its files decide: a copy that lacks one of the volumes asked of it is refused before anything is downloaded. */
  filesTell: boolean
}

/** `rank`: 0 = the form wanted most (a format, or for an audiobook the whole text read); null = nothing the app fetches. */
interface CopyFacts {
  format: string | null
  rank: number | null
  language: BookLanguage | null
  ok: boolean
}

function candidate(ctx: BookCtx, gather: Gather, newId: () => string, key: string, match: BookMatch, copy: Pick<ReleaseRow, 'source' | 'sizeBytes' | 'rawName' | 'site' | 'trust' | 'trustPips' | 'printing'>, request: Pick<EnqueueRequest, 'method' | 'release'>, facts: CopyFacts, raw: RawRelease | null): BookCandidate | null {
  const { rank } = facts
  // Neither another language nor a file the app does not fetch is what was asked for.
  if (rank === null || (facts.language !== null && facts.language !== ctx.language)) return null
  const id = gather.ids.get(key) ?? newId()
  gather.ids.set(key, id)
  const ok = facts.ok && match.sureness >= SURE
  return {
    match,
    filesTell: facts.ok && ctx.wanted.kind === 'manga' && match.maybeWhole,
    raw,
    askFirst: false,
    ok,
    missing: [],
    score: (ok ? 100 : 0) - (rank + (match.coloured ? COLOURED_BEHIND : 0)) * 10 + match.sureness,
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
  const said = { author: c.author, volume: c.volume, format: c.extension }
  // A volume may be listed under its own title, with the series beside it.
  const match = matchBook({ name: c.title, ...said }, ctx.wanted) ?? (c.series ? matchBook({ name: `${c.series} - ${c.title}`, ...said }, ctx.wanted) : null)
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
    {
      source: 'zlibrary',
      sizeBytes,
      rawName: title,
      site: ZLIBRARY,
      trust: null,
      trustPips: 0,
      printing: { publisher: c.publisher, year: c.year, edition: inWords(c.edition), pages: c.pages, coverUrl: c.coverUrl }
    },
    { method: 'zlibrary', release },
    // The site states a language for nearly every book: one it leaves out may be any.
    { format: extension, rank: formatRank(ctx.book.kind, extension), language: c.language, ok: c.language !== null },
    null
  )
}

/** What a torrent's name says of the book wanted, with how good its form is; null = not this book. */
function matchTorrent(ctx: BookCtx, name: string): { match: BookMatch; rank: number | null } | null {
  if (ctx.audio) {
    const match = matchAudiobook(name, ctx.wanted)
    // A sound file plays whatever its format: the whole text read comes before a shortened or acted one.
    return match && { match, rank: match.form ? 1 : 0 }
  }
  const match = matchBook({ name }, ctx.wanted)
  return match && { match, rank: formatRank(ctx.book.kind, match.parsed.format) }
}

function torrentCandidate(kit: Kit, ctx: BookCtx, gather: Gather, raw: RawRelease): BookCandidate | null {
  const matched = matchTorrent(ctx, raw.title)
  if (!matched) return null
  const { match, rank } = matched
  const { format, language } = match.parsed
  // Written in Japanese, Chinese or Korean without another language beside it: the original.
  if (language === null && EAST_ASIAN.test(raw.title)) return null
  // Any other name that states no language is English, unless the title itself is in the wanted language.
  if ((language ?? (holdsTitle(raw.title, ctx.tellingTitles) ? ctx.language : 'en')) !== ctx.language) return null
  const trust = trustOf(raw.seeders)
  return candidate(
    ctx,
    gather,
    kit.newId,
    releaseKey(raw),
    match,
    { source: 'torrent', sizeBytes: raw.sizeBytes, rawName: raw.title, site: raw.site, trust, trustPips: TRUST_PIPS[trust] },
    { method: kit.settings().downloadMethod, release: chosenTorrent(raw) },
    { format, rank, language, ok: (raw.seeders ?? 0) >= MIN_SEEDERS },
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

/** The torrents of a book's text say nothing of its edition; those of a comic or a manga are offered as scans. */
const hasScans = (ctx: BookCtx): boolean => !ctx.audio && ctx.wanted.kind !== 'book'

/** The editions Auto could take a copy of, the one with the best copy first. */
function editionsIn(kit: Kit, ctx: BookCtx, gather: Gather): CopyEdition[] {
  if (ctx.audio) return readingsIn(kit, ctx, gather)
  const usable = zlibraryCopies(gather).flatMap((copy) => {
    const found = zlibraryCandidate(kit, ctx, gather, copy)
    return found?.ok ? [{ copy, found }] : []
  })
  const editions = groupEditions(
    usable.sort((a, b) => byBest(a.found, b.found)).map(({ copy }) => copy),
    gather.printings
  )
  if (!hasScans(ctx)) return editions
  const scans = scansIn(kit, ctx, gather)
  const best = new Map([...usable.map(({ copy, found }) => [copy.id, found] as const), ...scans.map(({ key, found }) => [key, found] as const)])
  for (const scan of groupScans(scans)) {
    const at = editions.findIndex((edition) => byBest(best.get(scan.id)!, best.get(edition.id)!) < 0)
    editions.splice(at === -1 ? editions.length : at, 0, scan)
  }
  return editions
}

/** The torrents Auto could take a comic or a manga from, best first. */
function scansIn(kit: Kit, ctx: BookCtx, gather: Gather) {
  return gather.pool
    .flatMap((raw) => {
      const found = torrentCandidate(kit, ctx, gather, raw)
      return found?.ok ? [{ key: releaseKey(raw), name: raw.title, sizeBytes: raw.sizeBytes, match: found.match, found }] : []
    })
    .sort((a, b) => byBest(a.found, b.found))
}

function readingsIn(kit: Kit, ctx: BookCtx, gather: Gather): CopyEdition[] {
  const usable = gather.pool.flatMap((raw) => {
    const found = torrentCandidate(kit, ctx, gather, raw)
    const match: AudiobookMatch | null = matchAudiobook(raw.title, ctx.wanted)
    return found?.ok && match ? [{ key: releaseKey(raw), name: raw.title, sizeBytes: raw.sizeBytes, match, found }] : []
  })
  return groupReadings(usable.sort((a, b) => byBest(a.found, b.found)))
}

/** The editions, with what the sites answered for the Auto that follows. */
export interface EditionsLook extends Looked {
  editions: CopyEdition[]
}

/**
 * What can be had of one book or one volume, by edition: a book's text from Z-Library alone, since a torrent does not
 * say which it is; a comic or a manga also as the scans of the torrent sites. An audiobook's readings come from the
 * torrent sites. `printings` never rejects.
 */
export async function lookForEditions(kit: Kit, ctx: BookCtx, printings: Promise<Looked['printings']>): Promise<EditionsLook> {
  const gather = newGather()
  const looked = (editions: CopyEdition[]): EditionsLook => ({ answers: gather.zlibrary, pool: gather.pool, printings: gather.printings, editions })
  if (ctx.audio) {
    await search(kit, ctx, gather, undefined, () => readingsIn(kit, ctx, gather).length > 0)
    return looked(readingsIn(kit, ctx, gather))
  }
  // Each source goes on until it has something of its own to offer: neither hides, nor waits for, the other's.
  await Promise.all([lookOnZlibrary(kit, ctx, gather, printings), hasScans(ctx) ? lookForScans(kit, ctx, gather) : null])
  return looked(editionsIn(kit, ctx, gather))
}

async function lookOnZlibrary(kit: Kit, ctx: BookCtx, gather: Gather, printings: Promise<Looked['printings']>): Promise<void> {
  const signal = AbortSignal.timeout(SEARCH_BUDGET_MS)
  for (const { zlibrary } of roundsFor(ctx)) {
    if (zlibrary === null || gather.zlibrary.has(zlibrary)) continue
    if (!(await askZlibrary(kit, ctx, zlibrary, gather, signal))) return
    gather.printings = await printings
    if (zlibraryCopies(gather).some((copy) => zlibraryCandidate(kit, ctx, gather, copy)?.ok)) return
  }
}

async function lookForScans(kit: Kit, ctx: BookCtx, gather: Gather): Promise<void> {
  const deadlineAt = kit.now() + SEARCH_BUDGET_MS
  try {
    const enough = (): boolean => scansIn(kit, ctx, gather).length > 0
    for (const { torrent } of roundsFor(ctx)) {
      if (torrent === null) continue
      gather.pool = mergeReleases(gather.pool, await askTorrents(kit, ctx, gather, torrent, deadlineAt))
      if (enough() || kit.now() >= deadlineAt) return
    }
    await askBackups(kit, ctx, gather, deadlineAt, enough)
  } catch (error) {
    // What Z-Library has is still offered.
    console.info(`[grab] scans of "${ctx.title}": ${String(error)}`)
  }
}

/**
 * The copies tried after `taken`, best first. Every Z-Library copy hits the same daily limit, so the best torrent takes
 * the last place when it would otherwise be left out.
 */
function nextCopies(usable: BookCandidate[], taken: BookCandidate): ChosenRelease[] {
  const others = usable.filter((o) => o !== taken)
  const next = others.slice(0, FALLBACKS)
  const torrent = others.find((o) => o.raw !== null)
  if (torrent && !next.some((o) => o.raw !== null)) next[next.length - 1] = torrent
  return next.map((o) => o.request.release)
}

/** Ranks everything gathered so far for `ctx`, each usable copy carrying the next ones as fallbacks. */
function rankBooks(kit: Kit, ctx: BookCtx, gather: Gather): BookCandidate[] {
  const { edition } = gather
  let copies = zlibraryCopies(gather)
  let torrents = gather.pool
  if (edition !== undefined) {
    const same = editionsIn(kit, ctx, gather).find((e) => e.copies.some((c) => c.id === edition))?.copies ?? []
    const format = same.find((c) => c.id === edition)?.format
    const chosen = new Set(same.filter((c) => c.format === format).map((c) => c.id))
    copies = copies.filter((c) => chosen.has(c.id))
    // The torrent of a book's text does not say which edition it is: none is ever among the chosen.
    torrents = torrents.filter((raw) => chosen.has(releaseKey(raw)))
  }
  const all = [...copies.map((c) => zlibraryCandidate(kit, ctx, gather, c)), ...torrents.map((raw) => torrentCandidate(kit, ctx, gather, raw))]
    .filter((c) => c !== null)
    .sort(byBest)
  if (ctx.wanted.volume === 'all') return all
  const usable = all.filter((c) => c.ok)
  return all.map((c, i) => {
    const fallbacks = nextCopies(usable, c)
    return { ...c, row: { ...c.row, best: i === 0 && c.ok }, request: fallbacks.length > 0 ? { ...c.request, fallbacks } : c.request }
  })
}

const toRanking = (candidates: Candidate[]): Ranking => {
  const bestId = candidates[0]?.ok ? candidates[0].row.id : null
  return { candidates, bestId, safeId: bestId, nearMiss: null }
}

/** One search of the torrent sites, of `only` one of them, or of the backup ones. */
function askTorrents(kit: Kit, ctx: BookCtx, gather: Gather, text: string, deadlineAt: number, which: { only?: string; backups?: true } = {}): Promise<RawRelease[]> {
  const author = ctx.book.authors[0]
  return searchGroup(kit, [{ media: ctx.audio ? 'audiobook' : 'book', text, ...(author ? { author } : {}), ...(ctx.book.kind === 'manga' ? { content: ['anime' as const] } : {}) }], {
    deadlineAt,
    gather,
    accept: (title) => matchTorrent(ctx, title) !== null,
    ...which
  })
}

/** Asks the backup sites every text the others were asked, until `enough`. */
async function askBackups(kit: Kit, ctx: BookCtx, gather: Gather, deadlineAt: number, enough: () => boolean): Promise<void> {
  const texts = new Set(roundsFor(ctx).flatMap(({ torrent }) => (torrent === null ? [] : [torrent])))
  for (const text of texts) {
    if (kit.now() >= deadlineAt) return
    gather.pool = mergeReleases(gather.pool, await askTorrents(kit, ctx, gather, text, deadlineAt, { backups: true }))
    if (enough()) return
  }
}

/** Asks both sources round by round until `enough`, then the backup torrent sites, keeping everything in `gather`. With `only`, that one site alone. */
async function search(kit: Kit, ctx: BookCtx, gather: Gather, only: string | undefined, enough: () => boolean): Promise<void> {
  if (gather.settled) return
  // The torrents found while the person chose: they hold the scan or the reading chosen.
  const looked = only === undefined && (ctx.audio || (gather.edition !== undefined && hasScans(ctx))) ? await gather.looked : undefined
  if (looked) {
    gather.pool = mergeReleases(gather.pool, looked.pool)
    if (enough()) return
  }
  const noTorrents = gather.edition !== undefined && !ctx.audio && (looked !== undefined || !hasScans(ctx))
  const deadlineAt = kit.now() + SEARCH_BUDGET_MS
  const signal = AbortSignal.timeout(SEARCH_BUDGET_MS)
  for (const { zlibrary, torrent } of roundsFor(ctx)) {
    const [found] = await Promise.all([
      torrent === null || noTorrents ? [] : askTorrents(kit, ctx, gather, torrent, deadlineAt, only === undefined ? {} : { only }),
      zlibrary === null || only !== undefined || gather.zlibrary.has(zlibrary) ? true : askZlibrary(kit, ctx, zlibrary, gather, signal)
    ])
    gather.pool = mergeReleases(gather.pool, found)
    if (enough() || kit.now() >= deadlineAt) return
  }
  if (only === undefined && !noTorrents) await askBackups(kit, ctx, gather, deadlineAt, enough)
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
 * Last, a pack whose name leaves out whether it is whole, for the volumes found nowhere else.
 */
export async function autoSeries(kit: Kit, ctx: BookCtx, gather: Gather, only?: string): Promise<AutoResult> {
  await seriesRanking(kit, ctx, gather, only)
  const offered = packs(kit, ctx, gather)
  const found = offered.filter((c) => c.ok)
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

  const [name] = namesToAsk(ctx)
  let answering = !gather.settled && only === undefined
  for (const volume of left.keys()) {
    const one = bookCtx(kit, { kind: 'bookVolume', bookId: ctx.book.id, volume, language: ctx.language }, ctx.book)
    let copy = rankBooks(kit, one, gather).find((c) => c.ok)
    const text = `${name} ${volume}`
    if (!copy && answering && !gather.zlibrary.has(text)) {
      // Asked one after the other: a site that stops answering is not asked for the volumes after it.
      answering = await askZlibrary(kit, one, text, gather, AbortSignal.timeout(SEARCH_BUDGET_MS))
      copy = rankBooks(kit, one, gather).find((c) => c.ok)
    }
    if (!copy) continue
    requests.push(copy.request)
    left.delete(volume)
  }
  // A single volume left could be given the only file of a copy that is not numbered at all.
  const [last, ...next] = left.size > 1 ? offered.filter((c) => c.filesTell) : []
  if (last) {
    const fallbacks = next.slice(0, FALLBACKS).map((c) => c.request.release)
    requests.push({ ...last.request, items: [...left.values()], ...(fallbacks.length > 0 ? { fallbacks } : {}) })
  }
  return { requests, ask: null }
}
