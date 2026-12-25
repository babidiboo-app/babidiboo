// Release name → facts the app needs. parse-torrent-title (./ptt) does the heavy lifting; the rest
// reads what it leaves out: season ranges, multi-episode files, music format and bitrate.
import { parse } from './ptt'
import type { ParserResult } from './ptt'
import type { FilmVersion } from '@shared/types'
import type { AudioFormat, ParsedTitle } from './types'

const MAX_SPAN = 100

// The cut a name states, by the parser's flag. A name may state several ("Criterion Director's Cut"): the first one
// here wins, the one that changes most what is on screen. "Theatrical" and nothing at all are both the standard cut.
const VERSION_FLAGS: [FilmVersion, keyof ParserResult][] = [
  ['directorsCut', 'directorscut'],
  ['extended', 'extended'],
  ['uncut', 'uncut'],
  ['unrated', 'unrated'],
  ['imax', 'imax'],
  ['openMatte', 'openmatte'],
  ['criterion', 'criterion'],
  ['remastered', 'remastered']
]

export function normaliseResolution(value: string | undefined): string | undefined {
  if (!value) return undefined
  const v = value.toLowerCase()
  if (v === '4k') return '2160p'
  const m = /^(\d{3,4})[pi]$/.exec(v)
  if (!m) return undefined
  const lines = Number(m[1])
  if (lines >= 2160) return '2160p'
  if (lines >= 1080) return '1080p'
  if (lines >= 720) return '720p'
  if (lines > 0 && lines <= 576) return '480p'
  return undefined
}

const LANGUAGE_CODES: Record<string, string[]> = {
  multi: ['fr', 'en'],
  fr: ['fr'],
  french: ['fr'],
  truefrench: ['fr'],
  vff: ['fr'],
  vfi: ['fr'],
  eng: ['en'],
  rus: ['ru'],
  ukr: ['uk'],
  jpn: ['ja'],
  nl: ['nl'],
  flemish: ['nl'],
  german: ['de'],
  ita: ['it']
  // vost*, subfrench, dubbed, dual, nordic, viEtnam, romanian: subtitles or unknown tongue; no claim.
}

/** The languages parse-torrent-title read in the name; null when it found none (never assumed English). */
function languagesOf(raw: ParserResult): string[] | null {
  const found = new Set<string>()
  for (const word of [raw.language, ...(raw.languagelist ?? [])]) {
    if (!word) continue
    for (const code of LANGUAGE_CODES[word.toLowerCase()] ?? []) found.add(code)
  }
  return found.size > 0 ? [...found] : null
}

/** Where the title ends: a year, a resolution or an episode tag. Words before it ("The French Connection") are not audio tags. */
const AFTER_TITLE = /\b(?:19|20)\d{2}\b|\b(?:480|576|720|1080|2160)[pi]\b|\b4K\b|\bS\d{1,2}(?:[ ._-]?E\d{1,3})?\b|\bSeasons?\b/i

/** An untouched disc: an ISO image or the disc's own folders, not a file a player opens. Capitals only, "iso" is a word. */
const DISC_IMAGE = /\b(?:(?:BD|DVD|UHD)[ ._-]?)?ISO\b|\bBDMV\b|\bVIDEO_TS\b|\bBD-?(?:25|50|66|100)\b|\bDVD-?[59]\b/

/** Two-letter tags (FR, NL) are read in capitals only: in lower case they are ordinary words. */
const AUDIO_TAGS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:TRUEFRENCH|FRENCH|VFF|VFQ|VFI|VF2|VF)\b/i, 'fr'],
  [/\bFR\b/, 'fr'],
  [/\b(?:GERMAN|DEUTSCH)\b/i, 'de'],
  [/\b(?:DUTCH|FLEMISH)\b/i, 'nl'],
  [/\bNL\b/, 'nl'],
  [/\b(?:SPANISH|LATINO|CASTELLANO)\b/i, 'es'],
  [/\bITA(?:LIAN)?\b/i, 'it'],
  [/\b(?:ENGLISH|ENG)\b/i, 'en'],
  [/\b(?:RUSSIAN|RUS)\b/i, 'ru'],
  [/\bUKR\b/i, 'uk'],
  [/\b(?:JAPANESE|JPN|JAP)\b/i, 'ja'],
  [/\b(?:KOREAN|KOR)\b/i, 'ko'],
  [/\b(?:CHINESE|MANDARIN|CANTONESE)\b/i, 'zh'],
  [/\bHINDI\b/i, 'hi'],
  [/\bTAMIL\b/i, 'ta'],
  [/\bTELUGU\b/i, 'te'],
  [/\bMALAYALAM\b/i, 'ml'],
  [/\bKANNADA\b/i, 'kn'],
  [/\bPORTUGUESE\b/i, 'pt'],
  [/\bPOLISH\b/i, 'pl'],
  [/\bTURKISH\b/i, 'tr'],
  [/\bSWEDISH\b/i, 'sv'],
  [/\bDANISH\b/i, 'da'],
  [/\bNORWEGIAN\b/i, 'no'],
  [/\bFINNISH\b/i, 'fi'],
  [/\bCZECH\b/i, 'cs'],
  [/\bHUNGARIAN\b/i, 'hu'],
  [/\bGREEK\b/i, 'el'],
  [/\bHEBREW\b/i, 'he'],
  [/\bARABIC\b/i, 'ar'],
  [/\bPERSIAN\b/i, 'fa'],
  [/\bTHAI\b/i, 'th']
]
const MULTI = /\bMULTi(?:[ ._-]?(?:Lang|audio|VF[2FQI]?))?\b|\bGERMAN[ ._-]DL\b/i
// The English and anime scenes' word for an original plus (mostly) an English dub; MULTi is the French scene's.
const DUAL = /\bDUAL(?:[ ._-]?Audio)?\b/i
const ORIGINAL_WITH_SUBS = /\b(?:VOSTFR|VOSTA|VOSE|VOST|SUBFRENCH)\b/i

const AUDIO_TAGS_ALL = AUDIO_TAGS.map(([re, code]) => [new RegExp(re.source, `${re.flags}g`), code] as const)

/** An episode tag, chained or not (S08E02, S01E01E02): an episode's own title may follow it. */
const EPISODE_TAG = /\bS\d{1,2}(?:[ ._-]?E\d{1,3})+\b/i
/** Where an episode's title ends: the first resolution, source, codec or packaging word. */
const RELEASE_WORD =
  /\b(?:(?:480|576|720|1080|2160)[pi]|4K|UHD|WEB(?:[ ._-]?(?:DL|Rip))?|Blu[ ._-]?Ray|BDRip|BRRip|HDTV|PDTV|DVDRip|DVD|HDRip|AMZN|NF|HMAX|DSNP|ATVP|HULU|ALL4|x26[45]|H[ ._]?26[45]|HEVC|AVC|XviD|DivX|AAC\d?|E?AC3|DDP?\d?|REPACK|PROPER|INTERNAL|mkv|mp4|avi)\b/i
const blank = (text: string, re: RegExp): string => text.replace(re, (m) => ' '.repeat(m.length))

/**
 * Capital language codes ("JA", "ITA", "ENG"). Bare in a title they are words ("It", "Up"), so they are read only
 * inside brackets or parentheses, in a dash/plus group of several codes ("FR-JA", "JPN+ENG"), or as a row of several
 * three-letter codes after the title ("Dual GER ENG").
 * UK, SE, HI and TR are left out on purpose: Britain, special edition, hearing-impaired subtitles, Turkish/torrent.
 */
const CODES: Readonly<Record<string, string>> = {
  JA: 'ja', JP: 'ja', JPN: 'ja', JAP: 'ja',
  IT: 'it', ITA: 'it',
  EN: 'en', ENG: 'en',
  FR: 'fr', FRE: 'fr', FRA: 'fr',
  DE: 'de', GER: 'de', DEU: 'de',
  ES: 'es', SPA: 'es', ESP: 'es',
  RU: 'ru', RUS: 'ru', UKR: 'uk',
  NL: 'nl', DUT: 'nl',
  PT: 'pt', POR: 'pt',
  PL: 'pl', POL: 'pl',
  KO: 'ko', KOR: 'ko',
  ZH: 'zh', CHI: 'zh',
  SV: 'sv', SWE: 'sv'
}
const CODE = Object.keys(CODES).join('|')
const CODE_GROUP = new RegExp(`(?<![A-Za-z0-9])(?:${CODE})(?:\\s*[-+/&]\\s*(?:${CODE}))+(?![A-Za-z0-9])`, 'g')
// LAT (Latin or Latvian) belongs to the row but says no language we can name.
const LONG_CODE = [...Object.keys(CODES).filter((c) => c.length === 3), 'LAT'].join('|')
const CODE_ROW = new RegExp(`(?<![A-Za-z0-9])(?:${LONG_CODE})(?:[ ._,+/&-]+(?:${LONG_CODE}))+(?![A-Za-z0-9])`, 'g')
/** Several codes after a subtitle word ("Subs ENG FRE SPA") are all subtitles. */
const SUBTITLE_ROW = new RegExp(`\\b(?:subs?|subtitles?)[ ._:-]+(?:${CODE})(?:[ ._,+/&-]+(?:${CODE}))+(?![A-Za-z0-9])`, 'gi')
/** So is every code after VOST ("VOST FR EN"); VOST itself still says the original sound. */
const VOST_ROW = new RegExp(`(?<=\\bVOST[ ._-]+)(?:${CODE})(?:[ ._,+/&-]+(?:${CODE}))*(?![A-Za-z0-9])`, 'gi')
// Multi-track words first: "GERMAN DL" is one tag only while GERMAN is still there.
const TAG_WORDS = [new RegExp(MULTI.source, 'gi'), new RegExp(DUAL.source, 'gi'), new RegExp(ORIGINAL_WITH_SUBS.source, 'gi'), CODE_ROW, ...AUDIO_TAGS_ALL.map(([re]) => re)]

/**
 * Is the language word at `at` part of an episode's own title ("Taskmaster S08E02 A Novel About Russian Gulags
 * 1080p")? Between the episode tag and the first release word, a language word that an ordinary word follows is a
 * title word; one followed only by tags ("S01E01 Title FRENCH 1080p", "S01E01.FRENCH-GROUP") says the sound.
 */
function inEpisodeTitle(name: string): (at: number) => boolean {
  const ep = EPISODE_TAG.exec(name)
  if (!ep) return () => false
  const start = ep.index + ep[0].length
  const rest = name.slice(start)
  const end = start + (RELEASE_WORD.exec(rest)?.index ?? rest.length)
  // Tags, bracketed groups and a trailing "-GROUP" are not title words; what is left of the stretch is.
  let words = blank(name.slice(start, end), BRACKETS)
  for (const re of TAG_WORDS) words = blank(words, re)
  words = blank(words, /-[A-Za-z0-9]+\s*$/)
  return (at) => at >= start && at < end && /\p{L}/u.test(words.slice(at - start))
}

const BRACKETS = /[[(]([^\])]*)[\])]/g
/** A language next to a subtitle word ("ENG SUB", "Sub ITA", "EngSub") names subtitles, not sound. */
const SUBTITLED = /\b[A-Za-z]{2,10}[ ._-]+(?:subs?|subbed|subtitles?)\b|\b(?:subs?|subtitles?)[ ._:-]+[A-Za-z]{2,10}\b|\b[A-Za-z]{2,3}subs?\b/gi

/** Every audio language a stretch of the name spells out, with where it stands (`at` = offset of the stretch). */
function tagsIn(text: string, at: number, codes: boolean): [number, string][] {
  const found: [number, string][] = []
  for (const [re, code] of AUDIO_TAGS_ALL) for (const m of text.matchAll(re)) found.push([at + m.index, code])
  if (codes) {
    for (const m of text.matchAll(/[A-Za-z]+/g)) {
      const code = CODES[m[0]]
      if (code) found.push([at + m.index, code])
    }
  }
  return found
}

function audioOf(rawName: string): Pick<ParsedTitle, 'audioLanguages' | 'multiAudio' | 'dualAudio' | 'originalAudio'> {
  // Subtitle phrases are blanked (same length, so offsets hold) before any language is read.
  const name = blank(blank(blank(rawName, SUBTITLE_ROW), VOST_ROW), SUBTITLED)
  const cut = AFTER_TITLE.exec(rawName)
  const from = cut ? cut.index : 0
  const text = name.slice(from)
  const out: Pick<ParsedTitle, 'audioLanguages' | 'multiAudio' | 'dualAudio' | 'originalAudio'> = {}
  const titleWord = inEpisodeTitle(name)
  const rows = [...text.matchAll(CODE_ROW)].flatMap((m) => tagsIn(m[0], from + m.index, true))
  const found = [...tagsIn(text, from, false), ...rows].filter(([at]) => !titleWord(at))
  for (const m of name.matchAll(BRACKETS)) found.push(...tagsIn(m[1] ?? '', m.index + 1, true))
  for (const m of name.matchAll(CODE_GROUP)) found.push(...tagsIn(m[0], m.index, true))
  // In the order the name gives them: "[FR-JA]" is French then Japanese.
  const spoken = [...new Set(found.sort((a, b) => a[0] - b[0]).map(([, code]) => code))]
  if (spoken.length > 0) out.audioLanguages = spoken
  if (MULTI.test(text)) out.multiAudio = true
  else if (DUAL.test(text)) {
    out.multiAudio = true
    out.dualAudio = true
  }
  if (ORIGINAL_WITH_SUBS.test(text)) out.originalAudio = true
  return out
}

function expand(from: number, to: number): number[] {
  if (to < from || to - from >= MAX_SPAN) return []
  return Array.from({ length: to - from + 1 }, (_, i) => from + i)
}

function seasonsOf(name: string, raw: ParserResult): number[] {
  const found = new Set<number>()
  const ranges = [
    /\bS(\d{1,2})\s*[-–~]\s*S?(\d{1,2})\b(?!\s*E)/gi,
    /\b(?:Seasons?|Saisons?)[. _-]*(\d{1,2})[\s._]*(?:-|–|~|to|à|a|&|and|\+)[\s._]*(\d{1,2})\b/gi
  ]
  for (const re of ranges) {
    for (const m of name.matchAll(re)) {
      for (const n of expand(Number(m[1]), Number(m[2]))) found.add(n)
    }
  }
  if (found.size === 0) {
    for (const n of [raw.season, ...(raw.seasonlist ?? [])]) if (typeof n === 'number') found.add(n)
  }
  return [...found].sort((a, b) => a - b)
}

// S02E01, S02E01E02, S02E01-E03, S02E01-03, S02E01+E02
const EPISODE_CHAIN = /S\d{1,2} ?E(\d{1,3})((?:(?:-|–|\+|&)?E\d{1,3}|-\d{1,3}(?![\dpPiIkK]))*)/i

function episodesOf(name: string, raw: ParserResult): number[] {
  const m = EPISODE_CHAIN.exec(name)
  if (m?.[1]) {
    const out: number[] = [Number(m[1])]
    for (const part of (m[2] ?? '').matchAll(/(-|–|\+|&)?(E?)(\d{1,3})/gi)) {
      const n = Number(part[3])
      const last = out[out.length - 1] ?? n
      const isRange = (part[1] === '-' || part[1] === '–') && n > last
      if (isRange) out.push(...expand(last + 1, n))
      else out.push(n)
    }
    return [...new Set(out)]
  }
  return typeof raw.episode === 'number' ? [raw.episode] : []
}

const BITRATES = '96|112|128|160|192|224|256|320'
/** "Hi-Res", "24bit", "[24 48]", "24-96": 24-bit sound, which only the lossless formats are shared in, FLAC in practice. */
const HI_RES = /\bHi-?[ ._]?Res\b|\b24[ ._-]?bits?\b|\b24[ ._/-](?:44(?:[ .]1)?|48|88(?:[ .]2)?|96|176(?:[ .]4)?|192)(?:[ ._-]?k?Hz)?(?=[\])]|$)/i

function musicFacts(name: string): { audioFormat?: AudioFormat; bitrateKbps?: number } {
  let audioFormat: AudioFormat | undefined
  if (/\bFLAC\b/i.test(name)) audioFormat = 'flac'
  else if (/\bALAC\b/i.test(name)) audioFormat = 'alac'
  else if (/\bAPE\b|\bWavPack\b/.test(name)) audioFormat = 'ape'
  else if (/\bWAV\b/i.test(name)) audioFormat = 'wav'
  else if (/\bMP3\b/i.test(name)) audioFormat = 'mp3'
  else if (/\bAAC\b|\bM4A\b/i.test(name)) audioFormat = 'aac'
  else if (/\b(?:OGG|OPUS|VORBIS|WMA)\b/i.test(name)) audioFormat = 'other'
  else if (HI_RES.test(name)) audioFormat = 'flac'

  let bitrateKbps: number | undefined
  const vbr = /(?<![A-Za-z0-9])V([0-2])(?![A-Za-z0-9])/.exec(name)
  const explicit =
    new RegExp(`\\b(${BITRATES})\\s?(?:k|kbps|kb/s)(?![A-Za-z])`, 'i').exec(name) ??
    new RegExp(`\\b(?:mp3|aac|m4a)[\\s._\\-\\[(]*(?:cbr[\\s._-]*)?(${BITRATES})\\b`, 'i').exec(name) ??
    new RegExp(`[\\[(](${BITRATES})[\\])]`).exec(name)
  if (explicit?.[1]) bitrateKbps = Number(explicit[1])
  else if (vbr) bitrateKbps = ({ '0': 320, '1': 225, '2': 190 } as const)[vbr[1] as '0' | '1' | '2']

  if (!audioFormat && bitrateKbps !== undefined) audioFormat = 'mp3'
  if (audioFormat === 'flac' || audioFormat === 'alac' || audioFormat === 'wav' || audioFormat === 'ape') {
    return { audioFormat }
  }
  return { ...(audioFormat ? { audioFormat } : {}), ...(bitrateKbps !== undefined ? { bitrateKbps } : {}) }
}

/** Leading bracket tags ("[MKV] [DVD] Title …"); some leave the parser with "[" for a title. */
const LEADING_TAGS = /^(?:\s*\[[^\]]*\])+\s*/

/** The title without bracket tags ("Bojack Unbound [JA - IT]") and the dashes or dots they leave behind. */
const cleanTitle = (title: string): string =>
  title
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[[\]]/g, ' ')
    .replace(/^[\s\-–.:]+|[\s\-–.:]+$/g, '')
    .replace(/\s{2,}/g, ' ')

export function parseTitle(rawName: string): ParsedTitle {
  const raw = parse(rawName)
  let title = cleanTitle(raw.title)
  if (!title && LEADING_TAGS.test(rawName)) title = cleanTitle(parse(rawName.replace(LEADING_TAGS, '')).title)
  const out: ParsedTitle = { title: title || raw.title }
  if (raw.year !== undefined) out.year = raw.year
  const resolution = normaliseResolution(raw.resolution)
  if (resolution) out.resolution = resolution
  if (raw.source) out.source = raw.source
  if (raw.codec) out.codec = raw.codec
  if (raw.audio) out.audio = raw.audio
  const hdr = [raw.color, ...(raw.colorlist ?? [])].filter((c): c is string => c === 'HDR' || c === 'DV')
  if (hdr.length > 0) out.hdr = [...new Set(hdr)]
  const audio = audioOf(rawName)
  const languages = audio.audioLanguages ?? languagesOf(raw)
  if (languages) out.languages = languages
  Object.assign(out, audio)
  const seasons = seasonsOf(rawName, raw)
  if (seasons.length > 0) out.seasons = seasons
  const episodes = episodesOf(rawName, raw)
  if (episodes.length > 0) out.episodes = episodes
  if (episodes.length === 0 && /\b(?:complete|integrale|intégrale)\b/i.test(rawName)) {
    out.complete = true
    // "The.Bear.Complete.Series.1080p": the words end up in the title, which then names no show.
    out.title = out.title.replace(/\s+(?:the\s+)?(?:complete|int[eé]grale)(?:\s+(?:series|s[eé]rie|collection))?$/i, '') || out.title
  }
  if (raw.remux) out.remux = true
  const titleEnd = AFTER_TITLE.exec(rawName)?.index ?? 0
  if (DISC_IMAGE.test(rawName.slice(titleEnd))) out.discImage = true
  const version = VERSION_FLAGS.find(([, flag]) => raw[flag] === true)?.[0]
  if (version) out.version = version
  if (raw.group) out.group = raw.group
  if (raw.container) out.container = raw.container
  Object.assign(out, musicFacts(rawName))
  return out
}
