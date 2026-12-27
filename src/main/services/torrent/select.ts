// Which files of a torrent a grab needs. Grab only knows what it wants (a movie, S01E05, a song
// title), never the torrent's file list, so the engine matches them once the details are known.
import { posix } from 'node:path'
import { AUDIOBOOK_FORMATS, BOOK_FORMATS } from '@shared/types'
import { fold } from '@shared/fuzzy'
import { holdsTitle, matchBook, volumesOf } from '../books/match'
import { MethodFailure, type JobItem } from '../downloads/types'
import { holdsName } from '../grab/match'
import { parseTitle, type ParsedTitle } from '../releases'

export interface TorrentFileInfo {
  index: number
  relativePath: string
  size: number
}

/** What one grab item needs; `fileIndex` is the index the queue already knows, trusted when it points at a real file. */
export type WantedItem = JobItem

export interface Selection {
  /** itemId → file index (an audiobook's first one). */
  matched: Map<number, number>
  /** Audiobooks only: itemId → all the files of the reading, in listening order. */
  parts: Map<number, number[]>
  missing: WantedItem[]
}

/** The failure for items no file matched, naming exactly those (an episode reads "S01E04 "Title""), so one absent episode does not blame the rest. */
export function missingFailure(missing: readonly WantedItem[]): MethodFailure {
  const label = (item: WantedItem): string =>
    item.kind === 'episode' && item.season !== null && item.episode !== null
      ? `S${String(item.season).padStart(2, '0')}E${String(item.episode).padStart(2, '0')} "${item.title}"`
      : `"${item.title}"`
  return new MethodFailure('noSource', `The torrent has no file for ${missing.map(label).join(', ')}`)
}

const VIDEO = new Set(['mkv', 'mp4', 'avi', 'm4v', 'mov', 'wmv', 'ts', 'm2ts', 'mpg', 'mpeg', 'webm'])
const LOSSLESS = new Set(['flac', 'wav', 'alac', 'ape', 'wv', 'aiff', 'aif'])
const AUDIO = new Set(['mp3', 'm4a', 'aac', 'ogg', 'opus', 'wma', ...LOSSLESS])

const extensionOf = (path: string): string => posix.extname(path).slice(1).toLowerCase()
export const isVideo = (path: string): boolean => VIDEO.has(extensionOf(path))
export const isAudio = (path: string): boolean => AUDIO.has(extensionOf(path))
export const isLossless = (path: string): boolean => LOSSLESS.has(extensionOf(path))
/** .rar, .r00 … .r99, .zip, .7z: bytes that cannot be played or seeded as the wanted item. */
export const isArchive = (path: string): boolean => /^(rar|zip|7z|r\d{2})$/.test(extensionOf(path))

/** Torrent paths always use "/", whatever the system. */
const baseName = (path: string): string => posix.basename(path)
const isSample = (path: string): boolean => /(^|[^a-z0-9])sample([^a-z0-9]|$)/i.test(path)

const normalise = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

const largest = (files: TorrentFileInfo[]): TorrentFileInfo | undefined =>
  files.reduce<TorrentFileInfo | undefined>((best, f) => (!best || f.size > best.size ? f : best), undefined)

function seasonAndEpisode(path: string, parse: (raw: string) => ParsedTitle): { season?: number; episodes: number[] } {
  const name = baseName(path)
  const parsed = parse(name)
  let season = parsed.seasons?.[0]
  let episodes = parsed.episodes ?? []
  if (season === undefined) {
    // "Show/Season 2/05 - Title.mkv": the folder says the season.
    const folder = /(?:^|\/)(?:season|saison|s)[ ._-]?(\d{1,2})(?:\/|$)/i.exec(posix.dirname(path))
    if (folder) season = Number(folder[1])
  }
  if (episodes.length === 0) {
    const leading = /^(\d{1,3})(?:[ ._-]|$)/.exec(name)
    if (leading) episodes = [Number(leading[1])]
  }
  return { ...(season !== undefined ? { season } : {}), episodes }
}

// ── books ──────────────────────────────────────────────────────────────────

type WantedBookFile = NonNullable<JobItem['book']>
type BookSeries = Omit<WantedBookFile, 'volume'>

const COVER = /^(?:(?:front|back) ?cover|cover|couverture)$/
/** "The Walking Dead 032", "Saga #3": how files name the single issues of a comic, six or so to a volume. */
const ISSUE_NUMBER = /^\D*[#°º]|^0\d\d$/
const stemOf = (path: string): string => fold(baseName(path).replace(/\.[^.]+$/, ''))

/** The files a reader opens. An archive is never one: nothing says which books it holds. */
function readableFiles(files: readonly TorrentFileInfo[], kind: BookSeries['kind']): TorrentFileInfo[] {
  const formats: readonly string[] = BOOK_FORMATS[kind]
  return files.filter((f) => formats.includes(extensionOf(f.relativePath)) && !isSample(f.relativePath) && !COVER.test(stemOf(f.relativePath)))
}

/** The best of several copies of one book: the surest name, then the format that reads best, then the biggest. */
function bestCopy(copies: readonly { file: TorrentFileInfo; sure: number }[], kind: BookSeries['kind']): TorrentFileInfo | undefined {
  const formats: readonly string[] = BOOK_FORMATS[kind]
  const place = (file: TorrentFileInfo): number => formats.indexOf(extensionOf(file.relativePath))
  return [...copies].sort((a, b) => b.sure - a.sure || place(a.file) - place(b.file) || b.file.size - a.file.size)[0]?.file
}

/**
 * Volume → its best file, for every volume of the series the files name one by one. A file holding
 * several volumes is none of them.
 */
export function bookVolumeFiles(files: readonly TorrentFileInfo[], book: BookSeries): Map<number, TorrentFileInfo> {
  const readable = readableFiles(files, book.kind)
  // A pack of several series: "One Piece/03.cbz" beside "Naruto/03.cbz". The copy's own folder names them all.
  const ofSeries = readable.filter((f) => holdsTitle(f.relativePath.slice(f.relativePath.indexOf('/') + 1), book.titles))
  const pool = ofSeries.length > 0 ? ofSeries : readable
  const copies = new Map<number, { file: TorrentFileInfo; sure: number }[]>()
  for (const file of pool) {
    const name = baseName(file.relativePath)
    let named = volumesOf(name, book.titles)
    if (!named) {
      // "Tome 3/album.cbz". A folder of many files is a volume cut into chapters.
      const folder = posix.dirname(file.relativePath)
      const alone = !pool.some((f) => f !== file && posix.dirname(f.relativePath) === folder && stemOf(f.relativePath) !== stemOf(file.relativePath))
      const ofFolder = alone ? volumesOf(baseName(folder), book.titles) : null
      named = ofFolder?.marked ? ofFolder : null
    }
    if (!named || named.from !== named.to) continue
    if (book.kind === 'comic' && ISSUE_NUMBER.test(name.slice(named.start, named.end).trim())) continue
    const volume = named.from
    const matches = matchBook({ name, volume }, { ...book, volume }) !== null
    // It names the series and still is not this volume: a magazine, a spin-off.
    if (!matches && holdsTitle(name, book.titles)) continue
    // A bare "003" beside "v03" is a chapter.
    const sure = (matches ? 2 : 0) + (named.marked ? 1 : 0)
    copies.set(volume, [...(copies.get(volume) ?? []), { file, sure }])
  }
  return new Map([...copies].map(([volume, of]) => [volume, bestCopy(of, book.kind)!]))
}

function pickBook(book: WantedBookFile, pool: readonly TorrentFileInfo[], itemCount: number, volumes: ReadonlyMap<number, TorrentFileInfo>): TorrentFileInfo | undefined {
  const readable = readableFiles(pool, book.kind)
  if (book.volume !== null) {
    const file = volumes.get(book.volume)
    if (file) return readable.includes(file) ? file : undefined
  } else {
    const named = readable.filter((f) => matchBook({ name: baseName(f.relativePath) }, book)?.pack === false)
    if (named.length > 0) return bestCopy(named.map((file) => ({ file, sure: 0 })), book.kind)
  }
  // A copy of exactly the one book asked for, named in a way nobody can read.
  const only = itemCount === 1 && new Set(readable.map((f) => stemOf(f.relativePath))).size === 1 ? readable[0] : undefined
  if (!only) return undefined
  const name = baseName(only.relativePath)
  if (book.volume !== null && volumesOf(name, book.titles)) return undefined
  if (matchBook({ name }, { ...book, volume: null })?.pack) return undefined
  return bestCopy(readable.map((file) => ({ file, sure: 0 })), book.kind)
}

const inOrder = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

/**
 * The files of an audiobook, in listening order ("CD 2/01.mp3" after "CD 1/12.mp3"). A copy that holds the reading
 * in several formats gives the best one; a format with a sliver of the sound is a sample or a jingle, not the book.
 */
function audiobookFiles(files: readonly TorrentFileInfo[]): TorrentFileInfo[] {
  const byFormat = new Map<string, { files: TorrentFileInfo[]; size: number }>()
  for (const file of files) {
    const format = extensionOf(file.relativePath)
    if (!AUDIOBOOK_FORMATS.includes(format) || isSample(baseName(file.relativePath))) continue
    const of = byFormat.get(format) ?? { files: [], size: 0 }
    of.files.push(file)
    of.size += file.size
    byFormat.set(format, of)
  }
  const most = Math.max(0, ...[...byFormat.values()].map((of) => of.size))
  const best = AUDIOBOOK_FORMATS.map((format) => byFormat.get(format)).find((of) => of && of.size >= most / 10)
  return (best?.files ?? []).sort((a, b) => inOrder.compare(a.relativePath, b.relativePath))
}

/**
 * Matches every wanted item to one file, an audiobook to all of its own. Items nobody matches come back in `missing`. Songs go
 * twice: first by title as written, then, for those still without a file, give or take a
 * spelling slip ("Numb" in "13 - Nubm.mp3"), so a slip never takes a file another song names exactly.
 */
export function matchFiles(
  files: TorrentFileInfo[],
  items: WantedItem[],
  parse: (raw: string) => ParsedTitle = parseTitle
): Selection {
  const matched = new Map<number, number>()
  const parts = new Map<number, number[]>()
  const taken = new Set<number>()
  const byIndex = new Map(files.map((f) => [f.index, f]))
  // The volumes of one series read the same files: once is enough for a hundred of them.
  const volumesBySeries = new Map<string, Map<number, TorrentFileInfo>>()
  const volumesFor = (book: WantedBookFile): Map<number, TorrentFileInfo> => {
    const key = JSON.stringify([book.kind, book.titles, book.authors])
    const known = volumesBySeries.get(key) ?? bookVolumeFiles(files, book)
    volumesBySeries.set(key, known)
    return known
  }

  const takeAudiobook = (item: WantedItem, part: number | undefined): void => {
    const all = audiobookFiles(files)
    const found = part === undefined ? all : all.slice(part - 1, part)
    if (found.length === 0) return
    matched.set(item.itemId, found[0]!.index)
    parts.set(item.itemId, found.map((f) => f.index))
  }

  const take = (item: WantedItem, loose: boolean): void => {
    if (item.book?.audio) return takeAudiobook(item, item.book.part)
    const known = item.fileIndex === null ? undefined : byIndex.get(item.fileIndex)
    const pool = files.filter((f) => !taken.has(f.index))
    const found =
      known && !taken.has(known.index)
        ? known
        : item.book
          ? pickBook(item.book, pool, items.length, item.book.volume === null ? new Map() : volumesFor(item.book))
          : pick(item, pool, items.length, parse, loose)
    if (found) {
      matched.set(item.itemId, found.index)
      taken.add(found.index)
    }
  }
  for (const item of items) take(item, false)
  for (const item of items) if (item.kind === 'song' && !matched.has(item.itemId)) take(item, true)
  return { matched, parts, missing: items.filter((item) => !matched.has(item.itemId)) }
}

/** How well a file name reads as the song title: 3 the name itself, 2 inside it, 1 with a spelling slip (loose only), 0 not at all. */
function titleScore(name: string, wanted: string, loose: boolean): number {
  if (name === wanted || name.endsWith(` ${wanted}`)) return 3
  if (` ${name} `.includes(` ${wanted} `)) return 2
  return loose && holdsName(name.split(' '), wanted) ? 1 : 0
}

/**
 * The file sits in a folder named after the album ("Linkin Park - Discography/2003 - Meteora/13 Numb.mp3").
 * The copy's own top folder counts only when it is the file's only folder: in "Metallica - Discography/1999 - S&M/…"
 * it names the artist, which is also the self-titled album's name, and would favour every file.
 */
function inAlbumFolder(path: string, album: string): boolean {
  const folders = posix.dirname(path).split('/').filter((f) => f !== '.')
  return (folders.length > 1 ? folders.slice(1) : folders).some((folder) => holdsName(normalise(folder).split(' '), album))
}

function pick(item: WantedItem, pool: TorrentFileInfo[], itemCount: number, parse: (raw: string) => ParsedTitle, loose: boolean): TorrentFileInfo | undefined {
  if (item.kind === 'movie') {
    const videos = pool.filter((f) => isVideo(f.relativePath))
    const real = videos.filter((f) => !isSample(f.relativePath))
    return largest(real.length > 0 ? real : videos)
  }
  if (item.kind === 'episode') {
    const videos = pool.filter((f) => isVideo(f.relativePath) && !isSample(f.relativePath))
    const hits = videos.filter((f) => {
      const { season, episodes } = seasonAndEpisode(f.relativePath, parse)
      return episodes.includes(item.episode ?? -1) && (season === undefined || season === item.season)
    })
    if (hits.length > 0) return largest(hits)
    // A release of exactly the one episode asked for, named in a way nobody can parse.
    const only = itemCount === 1 && videos.length === 1 ? videos[0] : undefined
    if (!only) return undefined
    const named = seasonAndEpisode(only.relativePath, parse)
    return named.season === undefined && named.episodes.length === 0 ? only : undefined
  }
  const audio = pool.filter((f) => isAudio(f.relativePath))
  const wanted = normalise(item.title)
  if (wanted) {
    // A copy of many albums may hold the song more than once (the album, a live record, a best-of):
    // the one in the wanted album's folder wins.
    const album = item.album ? normalise(item.album) : ''
    let best: { file: TorrentFileInfo; rank: number } | undefined
    for (const file of audio) {
      const score = titleScore(normalise(baseName(file.relativePath).replace(/\.[^.]+$/, '')), wanted, loose)
      if (score === 0) continue
      const rank = score + (album && inAlbumFolder(file.relativePath, album) ? 10 : 0)
      if (rank > (best?.rank ?? 0)) best = { file, rank }
    }
    if (best) return best.file
  }
  return itemCount === 1 && audio.length === 1 ? audio[0] : undefined
}
