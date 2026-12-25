// Turns a queue item + the release it came from into the inputs of the pure naming rules
// (../files naming, SPEC L225-238). Only facts live here; the scheme itself is in ../files.
import { extname } from 'node:path'
import { AppError } from '@shared/errors'
import type { EnqueueItem, ChosenRelease } from './types'
import type { Naming } from '../files'
import type { ParsedTitle } from '../releases'

/** The naming facts persisted in download_items.naming. */
export type ItemNaming = Pick<EnqueueItem, 'year' | 'showTitle' | 'showYear' | 'artist' | 'album' | 'trackNumber' | 'bookKind' | 'authors' | 'series' | 'bookTitles' | 'audio' | 'part' | 'parts'>

export interface NamedItem {
  kind: 'movie' | 'episode' | 'song' | 'book'
  title: string
  tmdbId: number | null
  season: number | null
  episode: number | null
  volume: number | null
  naming: ItemNaming
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

/** Keeps only the naming facts, so the JSON column never grows with stray fields. */
export function pickNaming(item: EnqueueItem): ItemNaming {
  const { year, showTitle, showYear, artist, album, trackNumber, bookKind, authors, series, bookTitles, audio, part, parts } = item
  return { year, showTitle, showYear, artist, album, trackNumber, bookKind, authors, series, bookTitles, audio, part, parts }
}

/** Rejects an item that cannot be named, while the user can still be told (before downloading). */
export function assertNameable(item: EnqueueItem): void {
  const missing = (what: string) => new AppError('INVALID_REQUEST', `Cannot name a ${item.kind} download: ${what} is missing`)
  // Many volumes of a series have no title of their own: the series and the number name them.
  if (!isText(item.title) && !(item.kind === 'book' && item.volume !== undefined)) throw missing('title')
  if (item.kind === 'movie') {
    if (!isCount(item.tmdbId)) throw missing('tmdbId')
    if (!isCount(item.year)) throw missing('year')
  } else if (item.kind === 'episode') {
    if (!isCount(item.tmdbId)) throw missing('tmdbId')
    if (!isCount(item.season)) throw missing('season')
    if (!isCount(item.episode)) throw missing('episode')
    if (!isText(item.showTitle)) throw missing('showTitle')
    if (!isCount(item.showYear)) throw missing('showYear')
  } else if (item.kind === 'book') {
    if (!isText(item.bookId)) throw missing('bookId')
    if (!item.bookKind) throw missing('bookKind')
    if (!item.authors) throw missing('authors')
    if (!item.bookTitles?.some(isText)) throw missing('bookTitles')
    if (item.volume !== undefined) {
      if (!isCount(item.volume)) throw missing('volume')
      if (!isText(item.series)) throw missing('series')
    }
  } else {
    if (!isText(item.recordingId)) throw missing('recordingId')
    if (!isText(item.albumId)) throw missing('albumId')
    if (!isText(item.artist)) throw missing('artist')
    if (!isText(item.album)) throw missing('album')
  }
}

const LANGUAGE_WORDS: Record<string, string> = { french: 'FRENCH', multi: 'MULTi' }

/** SPEC order after the title: language when not English, resolution, source, HDR/DV, codec, audio. */
export function qualityTokens(parsed: ParsedTitle): string[] {
  const languages = (parsed.languages ?? [])
    .map((l) => l.toLowerCase())
    .filter((l) => l !== 'english' && l !== 'en')
    .map((l) => LANGUAGE_WORDS[l] ?? l.toUpperCase())
  // "WEB-DL" is written WEBDL: with the dash and no group, parse-torrent-title misreads the tail.
  const source = parsed.source?.replace(/^WEB-DL$/i, 'WEBDL')
  return [...languages, parsed.resolution, source, ...(parsed.hdr ?? []), parsed.codec, parsed.audio].filter(isText)
}

/** The relative path (inside the media folder) of the file once named. */
export function relativeName(
  naming: Naming,
  item: NamedItem,
  release: ChosenRelease,
  sourcePath: string,
  parse: (raw: string) => ParsedTitle
): string {
  const extension = extname(sourcePath).slice(1).toLowerCase()
  const parsed = release.source === 'torrent' ? parse(release.rawName) : null
  const quality = parsed ? qualityTokens(parsed) : []
  const group = parsed?.group ?? null
  const { naming: n } = item
  if (item.kind === 'movie')
    return naming.movie({ title: item.title, year: n.year ?? 0, tmdbId: item.tmdbId ?? 0, quality, group, extension })
  if (item.kind === 'episode')
    return naming.episode({
      showTitle: n.showTitle ?? '',
      showYear: n.showYear ?? 0,
      season: item.season ?? 0,
      episode: item.episode ?? 0,
      episodeTitle: item.title || null,
      tmdbId: item.tmdbId ?? 0,
      quality,
      group,
      extension
    })
  if (item.kind === 'book') {
    const part = n.part !== undefined && n.parts !== undefined ? { number: n.part, of: n.parts } : null
    if (item.volume === null) return naming.book({ title: item.title, author: n.authors?.find(isText) ?? null, year: n.year ?? null, part, extension })
    const series = n.series ?? ''
    const own = item.title.trim()
    return naming.bookVolume({ series, volume: item.volume, title: own === '' || own === series.trim() ? null : own, extension })
  }
  return naming.song({
    artist: n.artist ?? '',
    album: n.album ?? '',
    year: n.year ?? null,
    trackNumber: n.trackNumber ?? null,
    title: item.title,
    extension
  })
}
