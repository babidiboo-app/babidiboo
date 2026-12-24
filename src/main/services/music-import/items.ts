// What both readers share: the line key, the deduping list and the screen's error messages.
import { AppError } from '@shared/errors'
import type { ImportGroup, ImportItem, ImportSource } from '@shared/types'

/** Lower case, accents dropped, spaces collapsed: "Linkin  Park" and "linkin park" are one line. */
const norm = (text: string): string =>
  text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()

/** Same kind + artist + title + album → same key, whichever group or playlist the line sits in. */
export function importKey(
  kind: ImportItem['kind'],
  artist: string,
  title: string,
  album: string | null
): string {
  return `${kind}|${norm(artist)}|${norm(title)}|${norm(album ?? '')}`
}

/** A cell or JSON field as a trimmed string; anything else (null, number, blank) = null. */
export function text(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

export interface LineInput {
  kind: ImportItem['kind']
  artist: string | null
  title: string | null
  album: string | null
  group: ImportGroup
  playlist: string | null
  durationSeconds?: number
}

/**
 * Lines in the order they are added. The same line twice in one place (a playlist listing a song
 * twice) is kept once; the same line in two places stays twice, sharing its key.
 */
export class ItemList {
  readonly items: ImportItem[] = []
  private readonly seen = new Set<string>()

  add(line: LineInput): void {
    const artist = text(line.artist)
    const title = text(line.title)
    if (artist === null || title === null) return
    const album = line.kind === 'album' ? null : text(line.album)
    const playlist = line.group === 'playlist' ? text(line.playlist) : null
    const key = importKey(line.kind, artist, title, album)
    const place = `${line.group}|${playlist ?? ''}|${key}`
    if (this.seen.has(place)) return
    this.seen.add(place)
    const length = line.kind === 'song' && line.durationSeconds ? { durationSeconds: line.durationSeconds } : {}
    this.items.push({ key, kind: line.kind, artist, title, album, group: line.group, playlist, ...length })
  }
}

/**
 * Why a file could not be read, as a key the screen translates (main does not know the person's
 * language): badZip, notSpotify, noSpotifyLines, notDeezer, noDeezerLines, notAmazon, noAmazonLines,
 * csvColumns, noCsvLines.
 */
export type ReadFailure =
  | 'badZip'
  | 'notSpotify'
  | 'noSpotifyLines'
  | 'notDeezer'
  | 'noDeezerLines'
  | 'notAmazon'
  | 'noAmazonLines'
  | 'csvColumns'
  | 'noCsvLines'

export const unreadable = (reason: ReadFailure, cause?: unknown): AppError =>
  new AppError('INVALID_REQUEST', reason, cause === undefined ? undefined : { cause })

const NO_LINES: Record<ImportSource, ReadFailure> = {
  spotify: 'noSpotifyLines',
  deezer: 'noDeezerLines',
  amazon: 'noAmazonLines',
  csv: 'noCsvLines'
}

export const noLines = (source: ImportSource): AppError => unreadable(NO_LINES[source])

/** Bytes as text: UTF-8, without the byte order mark some exports start with. */
export const decode = (bytes: Uint8Array): string =>
  new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '')

/** A zip starts with its local file header "PK\3\4" (an .xlsx is a zip too). */
export const isZip = (bytes: Uint8Array): boolean =>
  bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04
