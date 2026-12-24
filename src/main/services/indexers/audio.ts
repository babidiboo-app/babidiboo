// SPEC › Audio language › What a copy speaks. A copy's name rarely says which language it speaks; the
// page behind it sometimes does. These read it from pages the search has anyway (a details page opened
// for the download link) or asks for once per film (YTS). They only answer when the page says it
// plainly: anything unclear is "unknown" (null), never a guess.
import * as cheerio from 'cheerio'

/** Language names (English, as pages and MediaInfo write them) and ISO 639-2/639-1 codes → ISO 639-1. */
const NAMES: Record<string, string> = {
  english: 'en', eng: 'en', en: 'en',
  japanese: 'ja', jpn: 'ja', ja: 'ja',
  french: 'fr', fra: 'fr', fre: 'fr', fr: 'fr',
  german: 'de', deu: 'de', ger: 'de', de: 'de',
  spanish: 'es', spa: 'es', es: 'es', castilian: 'es',
  italian: 'it', ita: 'it', it: 'it',
  russian: 'ru', rus: 'ru', ru: 'ru',
  ukrainian: 'uk', ukr: 'uk', uk: 'uk',
  portuguese: 'pt', por: 'pt', pt: 'pt',
  dutch: 'nl', nld: 'nl', dut: 'nl', nl: 'nl', flemish: 'nl',
  korean: 'ko', kor: 'ko', ko: 'ko',
  chinese: 'zh', chi: 'zh', zho: 'zh', zh: 'zh', mandarin: 'zh', cantonese: 'zh',
  hindi: 'hi', hin: 'hi', hi: 'hi',
  tamil: 'ta', tam: 'ta', telugu: 'te', tel: 'te',
  polish: 'pl', pol: 'pl', pl: 'pl',
  turkish: 'tr', tur: 'tr', tr: 'tr',
  swedish: 'sv', swe: 'sv', sv: 'sv',
  danish: 'da', dan: 'da', da: 'da',
  norwegian: 'no', nor: 'no', no: 'no',
  finnish: 'fi', fin: 'fi', fi: 'fi',
  czech: 'cs', cze: 'cs', ces: 'cs', cs: 'cs',
  hungarian: 'hu', hun: 'hu', hu: 'hu',
  greek: 'el', gre: 'el', ell: 'el', el: 'el',
  hebrew: 'he', heb: 'he', he: 'he',
  arabic: 'ar', ara: 'ar', ar: 'ar',
  persian: 'fa', per: 'fa', fas: 'fa', fa: 'fa',
  thai: 'th', tha: 'th', th: 'th',
  vietnamese: 'vi', vie: 'vi', vi: 'vi',
  indonesian: 'id', ind: 'id',
  romanian: 'ro', rum: 'ro', ron: 'ro', ro: 'ro'
}

/** "English", "Japanese (JP)", "jpn" → ISO 639-1; null when it is no language we know. */
export function languageCode(text: string): string | null {
  const word = /^[\p{L}]+/u.exec(text.trim())?.[0]?.toLowerCase()
  return word ? (NAMES[word] ?? null) : null
}

/** Full language names spelled anywhere in a line ("English AC3 5.1", "Japanese, English"); codes are left out here, being too short to trust inside free text. */
function namesIn(text: string): string[] {
  const out: string[] = []
  for (const word of text.toLowerCase().match(/\p{L}+/gu) ?? []) {
    const code = word.length > 3 ? NAMES[word] : undefined
    if (code && !out.includes(code)) out.push(code)
  }
  return out
}

/** A page's text as lines: line breaks and block ends kept, so a MediaInfo track list reads line by line. */
function linesOf(html: string): string[] {
  const $ = cheerio.load(html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(?:p|div|li|tr|pre|h\d)>/gi, (end) => `${end}\n`))
  $('script, style').remove()
  // 1337x keeps the uploader's words under #description; elsewhere the whole page is read.
  const scope = $('#description').length > 0 ? $('#description') : $('body')
  return scope
    .text()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

/** A MediaInfo section heading: "Audio", "Audio #2", "Video", "Text #1", "Menu". */
const SECTION = /^(general|video|audio|text|subtitles?|menu|chapters?)(?:\s*#\s*\d+)?\s*:?$/i
const TRACK_LANGUAGE = /^language\s*:\s*(.+)$/i
/** An uploader's own summary line: "Audio: Japanese DTS-HD MA 5.1", "Audio #2 : English AC3". */
const AUDIO_LINE = /^audio(?:\s*#?\s*\d+)?\s*[:：]\s*(.+)$/i

/**
 * The languages a description's sound tracks are in: a MediaInfo track list ("Audio #1 … Language : Japanese")
 * or an uploader's "Audio: Japanese …" lines. Empty when the description lists no sound track language.
 */
function trackLanguages(lines: readonly string[]): string[] {
  const found: string[] = []
  const add = (code: string | null): void => {
    if (code && !found.includes(code)) found.push(code)
  }
  let inAudio = false
  for (const line of lines) {
    const heading = SECTION.exec(line)
    if (heading) {
      inAudio = heading[1]!.toLowerCase() === 'audio'
      continue
    }
    if (inAudio) {
      const m = TRACK_LANGUAGE.exec(line)
      if (m) add(languageCode(m[1]!))
      continue
    }
    const summary = AUDIO_LINE.exec(line)
    if (summary) for (const code of namesIn(summary[1]!)) add(code)
  }
  return found
}

/**
 * What a torrent's details page (1337x, LimeTorrents) says the copy speaks, or null when it does not say it
 * clearly. A sound-track list in the description wins: it is what the file holds. Without one, 1337x's
 * "Language" field counts, except when it says English: that is the upload form's default, which most
 * uploaders never touch, so on its own it says nothing.
 */
export function detailsLanguages(html: string): string[] | null {
  const tracks = trackLanguages(linesOf(html))
  if (tracks.length > 0) return tracks
  const $ = cheerio.load(html)
  const field = $('li')
    .toArray()
    .map((li) => $(li))
    .find((li) => li.children('strong').first().text().trim().toLowerCase() === 'language')
  const code = field ? languageCode(field.children('span').first().text()) : null
  return code && code !== 'en' ? [code] : null
}

/**
 * A YTS film page's tech specs: one tab per copy ("720p.BLU", "1080p.WEB") and, in the same order, one
 * block per copy whose "Language" line reads "English 5.1". Tab label → languages; empty when the page
 * does not line up (a tab without a block, a language we cannot read).
 */
export function ytsLanguages(html: string): Map<string, string[]> {
  const $ = cheerio.load(html)
  const specs = $('#movie-tech-specs')
  const tabs = specs.find('.tech-quality').toArray().map((el) => $(el).text().trim())
  const blocks = specs.find('.tech-spec-info').toArray()
  const out = new Map<string, string[]>()
  if (tabs.length === 0 || tabs.length !== blocks.length) return out
  for (const [i, tab] of tabs.entries()) {
    const line = $(blocks[i]!).find('span[title="Language"]').first().parent().text()
    const code = languageCode(line)
    if (!code) return new Map()
    const had = out.get(tab)
    // Two blocks under one label that disagree: neither can be trusted.
    if (had && had[0] !== code) return new Map()
    out.set(tab, [code])
  }
  return out
}

/**
 * Which YTS tab a copy is, from the name babidiboo gives YTS copies ("… (1993) 1080p BRRip 5.1 x264 -YTS"):
 * its quality and whether it is a web or Blu-ray copy. A label in another form is used only when it is the
 * one tab of that quality.
 */
export function ytsTabOf(title: string, tabs: readonly string[]): string | null {
  const quality = /\b(2160p|1080p|720p|480p|3D)\b/i.exec(title)?.[1]
  if (!quality) return null
  const exact = `${quality}.${/\bWEBRip\b/i.test(title) ? 'WEB' : 'BLU'}`.toLowerCase()
  const hit = tabs.find((t) => t.toLowerCase() === exact)
  if (hit) return hit
  const same = tabs.filter((t) => t.toLowerCase().startsWith(`${quality.toLowerCase()}.`))
  return same.length === 1 ? same[0]! : null
}
