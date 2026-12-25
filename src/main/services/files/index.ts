// File naming and moving (slice: downloads). Pure naming rules (SPEC L225-238, L356) plus the mover
// that renames into the media folders, or copies when the original keeps seeding hidden.
import type { MediaKind, Settings } from '@shared/types'
import type { ParsedTitle } from '../releases'

export interface MovieNameInput {
  title: string
  year: number
  tmdbId: number
  /** From the parsed release: "2160p", "WEBDL", "DV HDR", "x265", group … */
  quality: string[]
  group: string | null
  extension: string
}

export interface EpisodeNameInput extends Omit<MovieNameInput, 'title' | 'year'> {
  showTitle: string
  showYear: number
  season: number
  episode: number
  episodeTitle: string | null
}

export interface SongNameInput {
  artist: string
  album: string
  year: number | null
  trackNumber: number | null
  title: string
  extension: string
}

export interface BookNameInput {
  title: string
  /** null = unknown: the book then sits right in the books folder. */
  author: string | null
  year: number | null
  /** An audiobook of several files: they share a folder and are numbered. Default: one file. */
  part?: { number: number; of: number } | null
  extension: string
}

export interface BookVolumeNameInput {
  series: string
  volume: number
  /** The volume's own title; null when it has none. */
  title: string | null
  extension: string
}

/** Paths relative to the media folder, with characters unsafe on any OS replaced. */
export interface Naming {
  movie(input: MovieNameInput): string
  episode(input: EpisodeNameInput): string
  song(input: SongNameInput): string
  book(input: BookNameInput): string
  bookVolume(input: BookVolumeNameInput): string
}

export interface FileMover {
  /** Moves (or copies, keepOriginal) into place; survives restarts through pending_moves. */
  place(source: string, destination: string, keepOriginal: boolean): Promise<void>
  /** Replays unfinished moves at startup. */
  resume(): Promise<void>
  /** Absolute destination for a relative name in the right media folder. */
  destination(folders: Settings['folders'], media: MediaKind, relative: string): string
}

// Characters Windows forbids, plus backslash (a separator there) and control characters.
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[:?*"<>|/\\\u0000-\u001f]/g
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
/**
 * A title longer than this is cut. Windows stops at 260 characters for a whole path (unless the
 * user turned long paths on): a movie is "<folder>/<folder + quality>.ext" and a song three
 * segments, so 64 keeps both well under it for a normal media folder.
 */
const MAX_TITLE = 64
const MAX_GROUP = 24

/**
 * One path segment fit for every OS: forbidden characters are dropped (not replaced: "Dune: Part
 * Two" → "Dune Part Two"), blanks collapse, a very long title is cut, and trailing dots/spaces
 * (Windows strips them) go. Accents and apostrophes stay.
 */
export function safeName(value: string): string {
  let name = value.replace(FORBIDDEN, '').replace(/\s+/g, ' ').trim()
  name = Array.from(name).slice(0, MAX_TITLE).join('').replace(/[. ]+$/, '')
  return name === '' ? 'Untitled' : avoidDeviceName(name)
}

/** "CON", "NUL.txt", "con .txt" … cannot be created on Windows; "CON_", "NUL_.txt" can. */
export function avoidDeviceName(name: string): string {
  const dot = name.indexOf('.')
  const base = dot === -1 ? name : name.slice(0, dot)
  return WINDOWS_DEVICE.test(base.trim()) ? `${base}_${name.slice(base.length)}` : name
}

function cleanExtension(extension: string): string {
  return extension.replace(/^\.+/, '').replace(FORBIDDEN, '').toLowerCase()
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** "Title (2024)" — the folder name: just what a person reads, no ID. */
function folderName(title: string, year: number): string {
  return `${safeName(title)} (${year})`
}

/** "Title (2024) {tmdb-693134}" — the file stem: the TMDB ID right after the year, where parse-torrent-title ignores it. */
function fileStem(folder: string, tmdbId: number): string {
  return `${folder} {tmdb-${tmdbId}}`
}

function withExtension(stem: string, extension: string): string {
  const ext = cleanExtension(extension)
  return ext === '' ? stem : `${stem}.${ext}`
}

/** "… 2160p WEBDL DV HDR x265" then "-GROUP" glued on when the release had one. */
function tail(quality: string[], group: string | null): string {
  const words = quality
    .map((q) => q.replace(FORBIDDEN, '').trim())
    .filter((q) => q !== '')
    .join(' ')
  const capped = group === null ? '' : Array.from(group.replace(FORBIDDEN, '').replace(/\s+/g, '').trim()).slice(0, MAX_GROUP).join('')
  const name = capped.replace(/\.+$/, '')
  return `${words ? ` ${words}` : ''}${name ? `-${name}` : ''}`
}

export const naming: Naming = {
  movie(input) {
    const folder = folderName(input.title, input.year)
    return `${folder}/${withExtension(`${fileStem(folder, input.tmdbId)}${tail(input.quality, input.group)}`, input.extension)}`
  },

  episode(input) {
    const show = folderName(input.showTitle, input.showYear)
    const code = `S${pad2(input.season)}E${pad2(input.episode)}`
    const file = withExtension(`${fileStem(show, input.tmdbId)} ${code}${tail(input.quality, input.group)}`, input.extension)
    return `${show}/Season ${pad2(input.season)}/${file}`
  },

  song(input) {
    const album = input.year === null ? safeName(input.album) : `${safeName(input.album)} (${input.year})`
    const number = input.trackNumber === null ? '' : `${pad2(input.trackNumber)} - `
    return `${safeName(input.artist)}/${album}/${withExtension(`${number}${safeName(input.title)}`, input.extension)}`
  },

  book(input) {
    const stem = input.year === null ? safeName(input.title) : `${safeName(input.title)} (${input.year})`
    const folder = input.author === null ? '' : `${safeName(input.author)}/`
    if (!input.part) return `${folder}${withExtension(stem, input.extension)}`
    const number = String(input.part.number).padStart(Math.max(2, String(input.part.of).length), '0')
    return `${folder}${stem}/${withExtension(`${stem} - ${number}`, input.extension)}`
  },

  bookVolume(input) {
    const series = safeName(input.series)
    const own = input.title === null ? '' : ` - ${safeName(input.title)}`
    return `${series}/${withExtension(`${series} - Vol. ${pad2(input.volume)}${own}`, input.extension)}`
  }
}

const SOURCE_WORDS: Record<string, string> = {
  'web-dl': 'WEBDL',
  webrip: 'WEBRip',
  bluray: 'BluRay',
  bdrip: 'BDRip',
  brrip: 'BRRip',
  dvdrip: 'DVDRip',
  dvd: 'DVD',
  hdtv: 'HDTV',
  hdrip: 'HDRip',
  tvrip: 'TVRip',
  telesync: 'TS',
  cam: 'CAM',
  dvdscr: 'DVDscr',
  'imax-enhanced': 'IMAX Enhanced'
}

const CODEC_WORDS: Record<string, string> = {
  x264: 'x264',
  x265: 'x265',
  h264: 'H264',
  h265: 'H265',
  xvid: 'XviD',
  divx: 'DivX',
  mpeg2: 'MPEG2'
}

const AUDIO_WORDS: Record<string, string> = {
  atmos: 'Atmos',
  truehd: 'TrueHD',
  flac: 'FLAC',
  mp3: 'MP3',
  aac: 'AAC',
  dd: 'DD',
  ddp: 'DDP',
  'dd-ex': 'DD-EX',
  dts: 'DTS',
  'dts-es': 'DTS-ES',
  'dts-hd': 'DTS-HD',
  'dts-hd-ma': 'DTS-HD MA'
}

const LANGUAGE_WORDS: Record<string, string> = {
  de: 'GERMAN',
  it: 'ITA',
  ru: 'RUS',
  uk: 'UKR',
  ja: 'JPN',
  nl: 'NL'
}

/**
 * The quality words of a parsed release, in SPEC order: language when not English (FRENCH, MULTi),
 * resolution, source, HDR/DV, codec, audio. WEB-DL is written WEBDL: with the dash and no group,
 * parse-torrent-title misreads DL or the codec as the group.
 */
export function qualityTokens(parsed: ParsedTitle): string[] {
  const out: string[] = []
  const languages = parsed.languages ?? []
  if (languages.includes('fr')) out.push(languages.includes('en') ? 'MULTi' : 'FRENCH')
  for (const code of languages) {
    const word = LANGUAGE_WORDS[code]
    if (word) out.push(word)
  }
  if (parsed.resolution) out.push(parsed.resolution)
  if (parsed.source) out.push(SOURCE_WORDS[parsed.source] ?? parsed.source.toUpperCase())
  if (parsed.hdr?.includes('DV')) out.push('DV')
  if (parsed.hdr?.includes('HDR')) out.push('HDR')
  if (parsed.codec) out.push(CODEC_WORDS[parsed.codec] ?? parsed.codec)
  if (parsed.audio) out.push(AUDIO_WORDS[parsed.audio] ?? parsed.audio.toUpperCase())
  return out
}
