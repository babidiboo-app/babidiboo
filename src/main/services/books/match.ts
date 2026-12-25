// Is this copy, or this file inside a torrent, the book asked for? Book names are free text written in any
// order, so the title and the author are taken out of the name, then what is left decides: edition words mean
// nothing, any other word means another book ("Pride and Prejudice and Zombies").
import type { BookLanguage } from '@shared/types'
import { allowedTypos, fold, typoCount, typoGap } from '@shared/fuzzy'
import type { BookMatch, BookName, ParsedBookName, WantedBook } from './types'

export interface NamedVolumes {
  from: number
  to: number
  /** A word says it is a volume ("v03", "Tome 3"); a bare "003" may be a chapter. */
  marked: boolean
  /** Where in the name it is written. */
  start: number
  end: number
}

// ── volumes ────────────────────────────────────────────────────────────────

const START = String.raw`(?<![\p{L}\p{N}'’])`
const GAP = String.raw`[\s._]*`
const MARK = String.raw`(?:(?:volumes?|vols?|tomes?|tomos?|bände|baende|band|delen|deel|books?|livres?|buch|boek|libro)[\s._-]*|bd\.\s*|[vt][. ]{0,2}|n?[#°º]\s*)#?`
const TO = String.raw`\s*(?:[-–—~]|(?<=\s)(?:à|a|to|au|bis|tot|t/m|al)(?=\s))\s*`
/** "v5.0" is the version of a file, not a volume; the year in "v03.2003" is one. */
const NUMBER_END = String.raw`(?!\d|\.\d{1,2}(?!\d))`

const RANGE = new RegExp(`${START}${MARK}(\\d{1,3})${TO}(?:${MARK})?(\\d{1,3})${NUMBER_END}`, 'iu')
const SINGLE = new RegExp(`(?:${START}|(?=#))${MARK}(\\d{1,3})${NUMBER_END}`, 'iu')
const ROMAN = new RegExp(`${START}(?:volume|vol|tome|tomo|band|deel|book|livre|buch|boek|libro)${GAP}([ivx]+)(?![\\p{L}\\p{N}])`, 'iu')
/** Two digits at most: "001 - 707" counts chapters. */
const BARE_RANGE = /(?<![\p{L}\p{N}#.-])(\d{1,2})\s?[-–]\s?(\d{1,2})(?![\p{L}\p{N}.]|\s*-\s*\d)/u
const CHAPTERS = new RegExp(`${START}(?:chapters?|chapitres?|chap|ch|kapitel|hoofdstuk|c)${GAP}\\d+(?:\\.\\d+)?(${TO}(?:ch|c)?\\d+)?`, 'giu')
const BARE = /(?<![\p{L}\p{N}.#-])\d{1,3}(?![\p{L}\p{N}%]|\.\d|\s*(?:books?|e-?books?|livres?|bücher|boeken|libros?|libri|pages?|stories|comics|mangas?|volumes?|tomes?)(?!\p{L}))/gu
const BRACKETED = /\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g

const FORMATS = ['epub', 'cbz', 'cbr', 'pdf', 'cb7', 'mobi', 'azw3', 'azw', 'kfx', 'fb2', 'djvu', 'lit']
const EXTENSION = new RegExp(`\\.(${FORMATS.join('|')})$`, 'i')

/** Same length, so that places in the text stay true. */
const blank = (text: string): string => '¤'.repeat(text.length)

const romanValue = (numeral: string): number =>
  [...numeral.toLowerCase()].reduce((sum, letter, i, all) => {
    const worth: Record<string, number> = { i: 1, v: 5, x: 10 }
    return sum + (worth[letter]! < (worth[all[i + 1] ?? ''] ?? 0) ? -worth[letter]! : worth[letter]!)
  }, 0)

function readVolumes(text: string): NamedVolumes | null {
  const named = (m: RegExpExecArray, from: number, to: number, marked: boolean): NamedVolumes => ({ from, to, marked, start: m.index, end: m.index + m[0].length })
  let oneChapter = false
  const name = text.replace(CHAPTERS, (all: string, range?: string) => {
    if (!range) oneChapter = true
    return blank(all)
  })

  const range = RANGE.exec(name)
  if (range && Number(range[1]) < Number(range[2])) return named(range, Number(range[1]), Number(range[2]), true)
  // "Vol. 3 Ch. 21" is one chapter of the volume.
  if (oneChapter) return null
  const single = SINGLE.exec(name)
  if (single) return named(single, Number(single[1]), Number(single[1]), true)
  const roman = ROMAN.exec(name)
  if (roman) return named(roman, romanValue(roman[1]!), romanValue(roman[1]!), true)
  const bareRange = BARE_RANGE.exec(name)
  if (bareRange && Number(bareRange[1]) < Number(bareRange[2])) return named(bareRange, Number(bareRange[1]), Number(bareRange[2]), false)

  const isFile = EXTENSION.test(name)
  const numbers = [...name.replace(BRACKETED, blank).matchAll(BARE)].filter((m) => isFile || /^0\d$/.test(m[0]))
  const bare = numbers.find((m) => m[0].startsWith('0')) ?? numbers[0]
  return bare ? named(bare, Number(bare[0]), Number(bare[0]), false) : null
}

// ── languages and formats ──────────────────────────────────────────────────

const LANGUAGE_WORDS = new Map<string, BookLanguage>(Object.entries({
  english: 'en', eng: 'en', anglais: 'en', englisch: 'en', engels: 'en',
  french: 'fr', francais: 'fr', francaise: 'fr', fra: 'fr', fre: 'fr', vf: 'fr', vff: 'fr', franzosisch: 'fr', frans: 'fr',
  german: 'de', deutsch: 'de', ger: 'de', deu: 'de', allemand: 'de',
  dutch: 'nl', nederlands: 'nl', nederlandse: 'nl', nld: 'nl', dut: 'nl',
  spanish: 'es', espanol: 'es', castellano: 'es', spa: 'es', esp: 'es',
  italian: 'it', italiano: 'it', ita: 'it'
}))
/** Words of a title as often as languages ("IT", "de"), so they count only in brackets. */
const LANGUAGE_CODES = new Map<string, BookLanguage>(Object.entries({ en: 'en', uk: 'en', us: 'en', fr: 'fr', de: 'de', nl: 'nl', es: 'es', it: 'it' }))
/** Languages the app does not offer: such a copy is never the one asked for. */
const OTHER_LANGUAGES = new Set(['jp', 'jpn', 'japanese', 'raw', 'raws', 'pl', 'polish', 'polski', 'ru', 'rus', 'russian', 'pt', 'ptbr', 'portuguese', 'portugues', 'chinese', 'korean', 'hungarian', 'czech', 'swedish', 'danish', 'norwegian', 'finnish', 'turkish', 'greek', 'arabic', 'romanian', 'hindi', 'catalan'])

interface Word {
  /** Folded. */
  text: string
  start: number
  end: number
  inBrackets: boolean
}

function wordsOf(name: string): Word[] {
  const brackets = [...name.matchAll(BRACKETED)].map((m) => [m.index, m.index + m[0].length] as const)
  return [...name.matchAll(/[\p{L}\p{M}\p{N}]+(?:['’‘`´ʼ][\p{L}\p{M}\p{N}]+)*|&/gu)].map((m) => ({
    text: fold(m[0]),
    start: m.index,
    end: m.index + m[0].length,
    inBrackets: brackets.some(([from, to]) => m.index >= from && m.index < to)
  }))
}

function languageOf(words: readonly Word[]): BookLanguage | null {
  for (const word of words) {
    const language = LANGUAGE_WORDS.get(word.text) ?? (word.inBrackets ? LANGUAGE_CODES.get(word.text) : undefined)
    if (language) return language
  }
  return null
}

function formatOf(name: string, words: readonly Word[]): string | null {
  const extension = EXTENSION.exec(name)?.[1]?.toLowerCase()
  return extension ?? FORMATS.find((format) => words.some((word) => word.text === format)) ?? null
}

/** The file itself when the name is a path; a "/" in a release name is only punctuation. */
const lastPart = (name: string): string => (EXTENSION.test(name) ? name.slice(name.lastIndexOf('/') + 1) : name)

export function parseBookName(name: string): ParsedBookName {
  const text = lastPart(name)
  const words = wordsOf(text)
  const volumes = readVolumes(text)
  return { volumes: volumes && { from: volumes.from, to: volumes.to }, format: formatOf(text, words), language: languageOf(words) }
}

// ── title and author ───────────────────────────────────────────────────────

const ARTICLE = /^(?:the|an?|le|la|les|der|die|das|de|het|een|el|los|las|il|lo|gli) (?=\S)/

interface Runs {
  /** Words that belong to the title. */
  used: Set<number>
  runs: { first: number; last: number }[]
  typos: number
}

/** Every place where the words read as the title, give or take a typo. */
function findTitle(words: readonly Word[], title: string): Runs | null {
  const full = fold(title)
  for (const wanted of new Set([full, full.replace(ARTICLE, '')])) {
    if (!wanted) continue
    const flat = wanted.replaceAll(' ', '')
    const size = wanted.split(' ').length
    const found: Runs = { used: new Set(), runs: [], typos: 0 }
    for (let first = 0; first < words.length; ) {
      let best: { length: number; gap: number } | null = null
      for (const length of [size, size - 1, size + 1]) {
        if (length < 1 || first + length > words.length) continue
        const text = words.slice(first, first + length).map((w) => w.text).join(' ')
        const gap = typoGap(text, wanted)
        const flatText = text.replaceAll(' ', '')
        // A name that only adds letters to the end of the other is another title, not a typo ("Predators").
        if (gap === null || (gap > 0 && (flatText.startsWith(flat) || flat.startsWith(flatText)))) continue
        if (!best || gap < best.gap) best = { length, gap }
      }
      if (!best) {
        first++
        continue
      }
      const last = first + best.length - 1
      for (let i = first; i <= last; i++) found.used.add(i)
      found.typos = found.runs.length === 0 ? best.gap : Math.min(found.typos, best.gap)
      found.runs.push({ first, last })
      first = last + 1
    }
    if (found.runs.length > 0) return found
  }
  return null
}

/** Russian names are written with "y" or "i" depending on the country ("Dostoyevsky", "Dostoïevski"). */
const nameWords = (name: string): string[] => fold(name).replaceAll('y', 'i').split(' ').filter(Boolean)

/**
 * The words that name one of the authors: any order, initials or not. The family name alone will do, unless
 * another word stands beside it ("Brian Herbert" is not Frank Herbert). Empty when none does.
 */
function findAuthor(words: readonly string[], authors: readonly string[]): Set<number> {
  const found = new Set<number>()
  const everyPart = new Set(authors.flatMap(nameWords))
  const neutral = (word: string | undefined): boolean => !word || EDITION.has(word) || everyPart.has(word.replaceAll('y', 'i'))
  for (const author of authors) {
    const parts = nameWords(author)
    const full = parts.filter((p) => p.length > 1)
    const family = full.at(-1)
    if (!family) continue
    /** "JRR Tolkien", "JK Rowling". */
    const initials = parts.slice(0, -1).map((p) => p[0]).join('')
    const partOf = (word: string): string | undefined =>
      full.find((p) => word === p || word === `${p}s` || typoCount(word, p) <= allowedTypos(p.length))
    for (let i = 0; i < words.length; ) {
      const named = new Set<string>()
      let end = i
      for (; end < words.length; end++) {
        const word = words[end]!.replaceAll('y', 'i')
        const part = partOf(word)
        if (part) named.add(part)
        else if (word !== initials && (word.length !== 1 || !parts.some((p) => p.startsWith(word)))) break
      }
      const familyAlone = named.has(family) && (full.length === 1 || (neutral(words[i - 1]) && neutral(words[end])))
      if (named.size > 1 || familyAlone) for (let at = i; at < end; at++) found.add(at)
      i = Math.max(end, i + 1)
    }
  }
  return found
}

// ── what the other words say ───────────────────────────────────────────────

/** Books about the book, retellings of it, and copies one listens to. */
const DERIVED =
  /(?:^| )(?:study guides?|summary|summaries|sparknotes|cliffsnotes|cliffs notes|companion|workbook|analysis|critical essays?|inspired by|based on|retelling|reimagining|variations?|fan ?fiction|fanfic|sequel to|guide to|teachers? guide|readers? guide|reading guide|handbook|quiz|trivia|colou?ring book|resume|fiche de lecture|fiches? de lecture|analyse|commentaire|profil d une oeuvre|zusammenfassung|lekturehilfe|interpretation|samenvatting|resumen|guia de lectura|riassunto|audio ?books?|audible|m4b|mp3|livre audio|horbuch|luisterboek|audiolibro|magazine|art ?book|data ?book|fan ?book|soundtrack)(?: |$)/
/** The same book drawn: another work than the text. */
const DRAWN = /(?:^| )(?:graphic novels?|mangas?|comics?|comic book|bande dessinee|bd)(?: |$)/

/** Words that say one copy holds many books. */
const MANY = new Set(['collection', 'collections', 'collected', 'complete', 'completed', 'omnibus', 'anthology', 'anthologie', 'integrale', 'boxset', 'bundle', 'works', 'oeuvres', 'series', 'serie', 'saga', 'cycle', 'trilogy', 'trilogie', 'trilogia', 'tetralogy', 'quartet', 'books', 'ebooks', 'livres', 'bibliography', 'all', 'pack', 'megapack', 'gesamtausgabe', 'sammlung', 'komplett', 'compleet', 'complet', 'complete', 'completa', 'completo', 'coleccion', 'raccolta', 'batch'])
/** Of those, the ones that say every volume is there. */
const WHOLE = new Set(['complete', 'completed', 'integrale', 'gesamtausgabe', 'komplett', 'compleet', 'complet', 'completa', 'completo'])
/** "Complete" about the text of one book. */
const FULL_TEXT = /\b(?:complete (?:and|&) unabridged|unabridged (?:and|&) complete|complete text|texte complet)\b/gi

/** Words that change nothing about which book it is. */
const EDITION = new Set([
  ...FORMATS, ...MANY, ...LANGUAGE_WORDS.keys(),
  ...'edition editions ed ebook book retail digital digitized scan scans scanlation scantrad ocr hq hd fixed proper repack true illustrated illustrations annotated unabridged classic classics novel novels revised updated newly new deluxe special anniversary collector collectors definitive limited ultimate hardcover paperback kindle color colour colored coloured couleur couleurs full official translation translated retranslation re multi multilingual version cover covers volume volumes vol vols v tome tomes t tomo tomos band bande deel delen livre buch boek libro by par von van door por di da the a an le la les l der die das de het el il and et und en y e edicion ausgabe editie edizione poche roman box set bittorrent torrent'.split(' ')
])

/** A folded word that says nothing about which book, or whose, it is. */
export const isEditionWord = (word: string): boolean => EDITION.has(word)

/** The text holds the name of one of the authors. */
export const namesAuthor = (text: string, authors: readonly string[]): boolean => findAuthor(wordsOf(text).map((w) => w.text), authors).size > 0

const DRAWN_WORDS = new Set(['comic', 'comics', 'manga', 'mangas', 'bd', 'bds', 'graphic', 'stories', 'chapters', 'ch'])

/** A bracket, a dash, a comma: what separates the parts of a name. */
const SEPARATOR = /[-–—,;:+/|()[\]{}]|^\s*\.?\s*$/

/** The words before and after the run belong to another part of the name, or say nothing. */
function standsAlone(name: string, words: readonly Word[], run: { first: number; last: number }, plain: (i: number) => boolean): boolean {
  const before = run.first === 0 || plain(run.first - 1) || SEPARATOR.test(name.slice(words[run.first - 1]!.end, words[run.first]!.start).trim() || 'x')
  const after = run.last === words.length - 1 || plain(run.last + 1) || SEPARATOR.test(name.slice(words[run.last]!.end, words[run.last + 1]!.start).trim() || 'x')
  return before && after
}

// ── the verdict ────────────────────────────────────────────────────────────

function hideTitle(name: string, words: readonly Word[], title: Runs): string {
  let hidden = name
  for (const run of title.runs) {
    const [start, end] = [words[run.first]!.start, words[run.last]!.end]
    hidden = hidden.slice(0, start) + blank(hidden.slice(start, end)) + hidden.slice(end)
  }
  return hidden
}

/** The name holds one of the titles, whatever else it says ("One Piece Magazine" holds "One Piece"). */
export function holdsTitle(name: string, titles: readonly string[]): boolean {
  const words = wordsOf(name)
  return titles.some((title) => findTitle(words, title) !== null)
}

/** The volumes a file name states, numbers of the title itself left out ("100 Bullets 03.cbz" is volume 3). */
export function volumesOf(name: string, titles: readonly string[]): NamedVolumes | null {
  const text = lastPart(name)
  const words = wordsOf(text)
  for (const title of titles) {
    const found = findTitle(words, title)
    if (found) return readVolumes(hideTitle(text, words, found))
  }
  return readVolumes(text)
}

function matchTitle(copy: BookName, wanted: WantedBook, title: string): BookMatch | null {
  const name = lastPart(copy.name).replace(FULL_TEXT, (phrase) => ' '.repeat(phrase.length))
  const words = wordsOf(name)
  const found = findTitle(words, title)
  const stated = copy.author?.trim() ? nameWords(copy.author) : null
  if (!found) {
    // Author and title swapped: the title is in the author's place.
    const swapped = stated && typoGap(copy.author!, title) !== null && findAuthor(nameWords(copy.name), wanted.authors).size > 0
    return swapped ? matchTitle({ ...copy, name: `${copy.name} - ${copy.author}`, author: null }, wanted, title) : null
  }

  const hidden = hideTitle(name, words, found)
  const others = words.map((w, i) => ({ ...w, i })).filter((w) => !found.used.has(w.i))
  const rest = others.map((w) => w.text).join(' ')
  if (DERIVED.test(rest) || (wanted.kind === 'book' && DRAWN.test(rest))) return null
  const language = languageOf(others)
  if (!language && others.some((w) => OTHER_LANGUAGES.has(w.text))) return null

  const byline = findAuthor(words.map((w, i) => (found.used.has(i) ? '' : w.text)), wanted.authors)
  const swapped = stated !== null && typoGap(copy.author!, title) !== null
  const credited = stated !== null && !swapped && findAuthor(stated, wanted.authors).size > 0
  if (stated && !swapped && !credited && wanted.authors.length > 0) return null
  const authorKnown = credited || byline.size > 0

  const volumes = readVolumes(hidden)
  const plain = (i: number): boolean => {
    const { text, start, end } = words[i]!
    return (
      byline.has(i) ||
      EDITION.has(text) ||
      (wanted.kind !== 'book' && DRAWN_WORDS.has(text)) ||
      /^(?:1[5-9]|20)\d{2}$/.test(text) ||
      // Release groups and ordinals: "Legend2000", "20th".
      (/\d/.test(text) && /\p{L}/u.test(text)) ||
      (volumes !== null && start < volumes.end && end > volumes.start)
    )
  }
  const run = found.runs.find((r) => !words[r.first]!.inBrackets) ?? found.runs[0]!
  const titleInBrackets = words[run.first]!.inBrackets
  const alone = found.runs.some((r) => standsAlone(name, words, r, plain))
  // Words in brackets describe the copy or its series; the others must all be explained.
  const unexplained = others.filter((w) => !w.inBrackets && !plain(w.i))
  const titleEnd = words[run.last]!.end
  const whole = others.some((w) => WHOLE.has(w.text))
  const parsed: ParsedBookName = { volumes: volumes && { from: volumes.from, to: volumes.to }, format: formatOf(name, others), language }
  const verdict = (pack: boolean, extras: boolean): BookMatch => ({
    parsed,
    pack,
    sureness: Math.max(0.1, Math.round((1 - 0.1 * found.typos - (authorKnown ? 0 : 0.2) - (extras ? 0.15 : 0)) * 100) / 100)
  })

  if (wanted.volume !== null) {
    const holds = volumes ?? (typeof copy.volume === 'number' ? { from: copy.volume, to: copy.volume } : null)
    parsed.volumes = holds && { from: holds.from, to: holds.to }
    const several = holds ? holds.to > holds.from : whole
    if (wanted.volume === 'all' ? !several && !whole : holds ? wanted.volume < holds.from || wanted.volume > holds.to : !whole) return null
    // The volume's own title comes after its number, or before "(Series, book 6)". Any other word before the
    // number is another series ("One Piece Magazine Volume 21").
    // "Harry Potter and the Goblet of Fire (Book 4)" is of the series only when its author signs it.
    const bookTitleFirst = wanted.kind === 'book' && byline.size > 0 && volumes?.marked && words.some((w) => w.inBrackets && w.start < volumes.end && w.end > volumes.start)
    const ownTitleFrom = bookTitleFirst ? titleEnd : volumes ? volumes.end : /^\s*[:–—-]/.test(name.slice(titleEnd)) && holds ? titleEnd : Infinity
    const seriesInBrackets = titleInBrackets && volumes !== null && volumes.start >= titleEnd
    if (!seriesInBrackets && unexplained.some((w) => w.start < ownTitleFrom)) return null
    return verdict(several || whole, unexplained.length > 0)
  }

  const many =
    (volumes !== null && volumes.to > volumes.from) || whole || others.some((w) => MANY.has(w.text) && (!w.inBrackets || titleInBrackets))
  if (many) {
    // Among other books, the title must be an item of its own, not words of a longer title.
    if (unexplained.length > 0 && !alone) return null
    // One file by many writers lists the book; it is not it.
    if ((copy.author?.split(/[,;&]/).length ?? 0) > 3) return null
    return verdict(true, unexplained.length > 0)
  }
  if (titleInBrackets) return null
  // "Series 05 - Title": the number is the book's place in its series. After the title it is a sequel's.
  const place = volumes && !words.some((w) => w.inBrackets && w.start <= volumes.end && w.end >= volumes.start) ? volumes : null
  const seriesFirst = place !== null && place.end <= words[run.first]!.start && alone
  if (place && !seriesFirst && place.from !== 1) return null
  const strangers = unexplained.filter((w) => !seriesFirst || w.start > place.start)
  if (strangers.length === 0) return verdict(false, unexplained.length > 0)
  const subtitle = authorKnown && /^\s*:/.test(name.slice(titleEnd)) && !place && strangers.every((w) => w.start > titleEnd)
  // With no author to look for, a short name next to the title is taken for the author's.
  const someAuthor = wanted.authors.length === 0 && alone && strangers.length <= 4 && !strangers.some((w) => /^\d+$/.test(w.text))
  return subtitle || someAuthor ? verdict(false, true) : null
}

/** The copy as a match for the book, or null when it is another book, another volume or a book about it. */
export function matchBook(copy: BookName, wanted: WantedBook): BookMatch | null {
  let best: BookMatch | null = null
  for (const title of wanted.titles) {
    const match = matchTitle(copy, wanted, title)
    if (match && (!best || match.sureness > best.sureness)) best = match
  }
  return best
}
