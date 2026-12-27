// Is this copy, or this file inside a torrent, the book asked for? Book names are free text written in any
// order, so the title and the author are taken out of the name, then what is left decides: edition words mean
// nothing, any other word means another book ("Pride and Prejudice and Zombies").
import type { BookLanguage } from '@shared/types'
import { allowedTypos, fold, typoCount, typoGap, typosToFind } from '@shared/fuzzy'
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
/** "3 books", "50%" and "1.5" number no volume. */
const NO_COUNT = String.raw`(?![\p{L}\p{N}%]|\.\d|\s*(?:books?|e-?books?|livres?|bücher|boeken|libros?|libri|pages?|stories|comics|mangas?|volumes?|tomes?)(?!\p{L}))`
const BARE = new RegExp(String.raw`(?<![\p{L}\p{N}.#-])\d{1,3}${NO_COUNT}`, 'gu')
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

/** "… - FR - …", "… [CBZ] Fr", "… FR …": a code outside brackets counts when nothing else can be meant. */
function standsAsCode(name: string, { text, start, end }: Word): boolean {
  const capitals = name.slice(start, end) === text.toUpperCase()
  if (text === 'fr' && capitals) return true
  return (capitals || text === 'fr') && /[-–—\])}|]\s*$/.test(name.slice(0, start)) && /^\s*(?:[-–—[({|]|$)/.test(name.slice(end))
}

function languageOf(name: string, words: readonly Word[]): BookLanguage | null {
  for (const word of words) {
    const language = LANGUAGE_WORDS.get(word.text) ?? (word.inBrackets || standsAsCode(name, word) ? LANGUAGE_CODES.get(word.text) : undefined)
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
  return { volumes: volumes && { from: volumes.from, to: volumes.to }, format: formatOf(text, words), language: languageOf(text, words) }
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

/**
 * One spelling for the letters each country writes its own way: Russian "y" or "i" ("Dostoyevsky", "Dostoïevski"),
 * and Japanese long vowels ("Ohba", "Ooba", "Ōba").
 */
const oneSpelling = (word: string): string => word.replaceAll('y', 'i').replace(/oo|ou|oh(?![aeiou])/g, 'o').replaceAll('uu', 'u')
const nameWords = (name: string): string[] => fold(name).split(' ').filter(Boolean).map(oneSpelling)

/**
 * The words that name one of the authors: any order, initials or not. The family name alone will do, unless
 * another word stands beside it ("Brian Herbert" is not Frank Herbert). Empty when none does.
 */
function findAuthor(words: readonly string[], authors: readonly string[]): Set<number> {
  const found = new Set<number>()
  const everyPart = new Set(authors.flatMap(nameWords))
  const neutral = (word: string | undefined): boolean => !word || EDITION.has(word) || everyPart.has(oneSpelling(word))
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
        const word = oneSpelling(words[end]!)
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
  /(?:^| )(?:study guides?|summary|summaries|sparknotes|cliffsnotes|cliffs notes|companion|workbook|analysis|critical essays?|inspired by|based on|retelling|reimagining|variations?|fan ?fiction|fanfic|sequel to|guide to|teachers? guide|readers? guide|reading guide|handbook|quiz|trivia|colou?ring book|resume|fiche de lecture|fiches? de lecture|analyse|commentaire|profil d une oeuvre|zusammenfassung|lekturehilfe|interpretation|samenvatting|resumen|guia de lectura|riassunto|audio ?books?|audible|m4b|mp3|livre audio|horbuch|luisterboek|audiolibro|magazine|best ?of|art ?book|data ?book|fan ?book|soundtrack)(?: |$)/
/** The same book drawn: another work than the text. */
const DRAWN = /(?:^| )(?:graphic novels?|mangas?|comics?|comic book|bande dessinee|bd)(?: |$)/
/** The text a manga is drawn from, sold under the same name. */
const NOVEL = /(?:^| )(?:light ?|web ?)?novels?(?: |$)/

/** Words that say one copy holds many books. */
const MANY = new Set(['collection', 'collections', 'collected', 'complete', 'completed', 'omnibus', 'anthology', 'anthologie', 'integrale', 'boxset', 'bundle', 'works', 'oeuvres', 'series', 'serie', 'saga', 'cycle', 'trilogy', 'trilogie', 'trilogia', 'tetralogy', 'quartet', 'books', 'ebooks', 'livres', 'bibliography', 'all', 'pack', 'megapack', 'gesamtausgabe', 'sammlung', 'komplett', 'compleet', 'complet', 'complete', 'completa', 'completo', 'coleccion', 'raccolta', 'batch'])
/** Of those, the ones that say every volume is there. */
const WHOLE = new Set(['complete', 'completed', 'integrale', 'gesamtausgabe', 'komplett', 'compleet', 'complet', 'completa', 'completo'])
/** "Complete" about the text of one book, and "re-translated", whose "re" alone names a sequel ("Tokyo Ghoul:re"). */
const FULL_TEXT = /\b(?:re-?translat(?:ed|ion)|complete (?:and|&) unabridged|unabridged (?:and|&) complete|complete text|texte complet)\b/gi

/** Words that change nothing about which book it is. */
const EDITION = new Set([
  ...FORMATS, ...MANY, ...LANGUAGE_WORDS.keys(),
  ...'edition editions ed ebook book retail digital digitized scan scans scanlation scantrad ocr hq hd fixed proper repack true illustrated illustrations annotated unabridged classic classics novel novels revised updated newly new deluxe special anniversary collector collectors definitive limited ultimate hardcover paperback kindle color colour colored coloured couleur couleurs full official translation translated multi multilingual version cover covers volume volumes vol vols v tome tomes t tomo tomos band bande deel delen livre buch boek libro by par von van door por di da the a an le la les l der die das de het el il and et und en y e edicion ausgabe editie edizione poche roman box set bittorrent torrent'.split(' ')
])

/** A folded word that says nothing about which book, or whose, it is. */
export const isEditionWord = (word: string): boolean => EDITION.has(word)

/** The text holds the name of one of the authors. */
export const namesAuthor = (text: string, authors: readonly string[]): boolean => findAuthor(wordsOf(text).map((w) => w.text), authors).size > 0

/** Editions that put several volumes in one, and so number them anew: their volume 3 is another one. */
const RENUMBERED = /(?:^| )(?:viz ?big|big edition|omnibus|perfect edition|kanzenban|deluxe|definitive edition|fullmetal edition|colossal|library edition|absolute|compendium|bunko(?:ban)?|aizoban|wideban|master edition|\d ?in ?1)(?: |$)/
const COLOURED = /(?:^| )(?:full)?colou?r|(?:^| )couleurs?(?: |$)/
/** "All Manga Covers [1-37]", but not "v01-37 + covers". */
const COVERS_ONLY = /(?<!(?:[+&,]|with|and|avec|et)\s*(?:\p{L}+\s+)?)\bcovers\b/iu
/** "(2005-2010)": the years a series ran, how whole runs are named. */
const YEARS_RUN = /[([]\s*(?:19|20)\d{2}\s*[-–]\s*(?:19|20)\d{2}\s*[)\]]/
const ONE_YEAR = /[([]\s*(?:19|20)\d{2}\s*[)\]]/
const ISSUE = /(?<!\p{L})issues?\s*#?\d/iu
/** "Maus II - …". */
const ROMAN_AFTER_TITLE = /^\s+([IVX]+)(?=\s*(?:[-–—:,([]|$))/
/** "Naruto 12", "Bleach 10 Tattoo on the sky", but not "Naruto 1, 2, 3". */
const NUMBER_AFTER_TITLE = new RegExp(String.raw`^\s+(\d{1,3})${NO_COUNT}(?!\s*[-–—~,&+/]\s*\d)`, 'iu')
/** What sites write when they do not know the author. */
const NO_AUTHOR = /^(?:n a|na|null|none|unknown|author unknown|unknown author|inconnu|auteur inconnu)$/

/** Who published a comic, as release names write it in brackets: "(DC Vertigo)". */
const PUBLISHERS = new Set('dc vertigo marvel image dark horse idw boom viz media kodansha yen press glenat delcourt dargaud dupuis casterman'.split(' '))
/** "(001 - 050 + extras)": single issues, numbered. */
const ISSUES_RUN = /(?<!\d)\d{1,3}\s?[-–]\s?\d{1,3}(?!\d)/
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

/** "Jujutsu Kaisen 0", a book on its own, is sold as "Jujutsu Kaisen, Vol. 0". */
function matchPrequel(copy: BookName, wanted: WantedBook): BookMatch | null {
  const titles = wanted.titles.flatMap((title) => /^(.*\S)\s+0$/.exec(title)?.[1] ?? [])
  const match = titles.length > 0 ? matchBook(copy, { ...wanted, titles, volume: 0 }) : null
  return match?.pack ? null : match
}

/** A copy's name, with the places where it writes each of the wanted titles. */
interface ReadName {
  name: string
  words: Word[]
  titles: (Runs | null)[]
}

function readName(copy: BookName, wanted: WantedBook): ReadName {
  const name = lastPart(copy.name).replace(FULL_TEXT, (phrase) => ' '.repeat(phrase.length))
  const words = wordsOf(name)
  return { name, words, titles: wanted.titles.map((title) => findTitle(words, title)) }
}

/** The words after the series' name are the title of the volume wanted. */
const isVolumeTitle = (own: string, volumeTitle: string | null | undefined): boolean =>
  Boolean(volumeTitle) && (typosToFind(volumeTitle!, own) !== null || typosToFind(own, volumeTitle!) !== null)

function matchTitle(copy: BookName, wanted: WantedBook, { name, words, titles }: ReadName, at: number): BookMatch | null {
  const title = wanted.titles[at]!
  const found = titles[at]!
  const drawn = wanted.kind !== 'book'
  const noAuthor = !copy.author?.trim() || NO_AUTHOR.test(fold(copy.author)) || (drawn && holdsTitle(copy.author, wanted.titles))
  const stated = noAuthor ? null : nameWords(copy.author!)
  if (!found) {
    // Author and title swapped: the title is in the author's place.
    const swapped = copy.author && typoGap(copy.author, title) !== null && findAuthor(nameWords(copy.name), wanted.authors).size > 0
    if (!swapped) return null
    const whole = { ...copy, name: `${copy.name} - ${copy.author}`, author: null }
    return matchTitle(whole, wanted, readName(whole, wanted), at)
  }

  // "Dragon Ball + Super": two series, not "Dragon Ball Super".
  if (!title.includes('+') && found.runs.every((r) => name.slice(words[r.first]!.start, words[r.last]!.end).includes('+'))) return null

  // "Sousou no Frieren | Frieren - Beyond Journey's End": its other names say nothing more.
  const named = new Set(titles.flatMap((t) => (t ? [...t.used] : [])))
  const hidden = titles.reduce((text, t) => (t ? hideTitle(text, words, t) : text), name)
  const others = words.map((w, i) => ({ ...w, i })).filter((w) => !named.has(w.i))
  const rest = others.map((w) => w.text).join(' ')
  if (DERIVED.test(rest) || (!drawn && DRAWN.test(rest))) return null
  if (drawn && (COVERS_ONLY.test(hidden) || (NOVEL.test(rest) && !DRAWN.test(rest)))) return null
  const language = languageOf(name, others)
  if (!language && others.some((w) => OTHER_LANGUAGES.has(w.text))) return null

  const byline = findAuthor(words.map((w, i) => (found.used.has(i) ? '' : w.text)), wanted.authors)
  const swapped = Boolean(copy.author) && typoGap(copy.author!, title) !== null
  const credited = stated !== null && !swapped && findAuthor(stated, wanted.authors).size > 0
  if (stated && !swapped && !credited && wanted.authors.length > 0) return null
  const authorKnown = credited || byline.size > 0

  const run = found.runs.find((r) => !words[r.first]!.inBrackets) ?? found.runs[0]!
  const titleEnd = words[run.last]!.end
  const roman = drawn ? ROMAN_AFTER_TITLE.exec(name.slice(titleEnd)) : null
  // A comic's may be an issue ("Saga 8"), and a name nobody signs may be a chapter.
  const number = wanted.kind === 'manga' && credited ? NUMBER_AFTER_TITLE.exec(name.slice(titleEnd)) : null
  const afterTitle = (value: number, marked: boolean, length: number): NamedVolumes => ({ from: value, to: value, marked, start: titleEnd, end: titleEnd + length })
  const volumes =
    readVolumes(hidden) ??
    (roman && afterTitle(romanValue(roman[1]!), true, roman[0].length)) ??
    (number && afterTitle(Number(number[1]), false, number[0].length))
  const plain = (i: number): boolean => {
    const { text, start, end } = words[i]!
    return (
      named.has(i) ||
      byline.has(i) ||
      EDITION.has(text) ||
      (LANGUAGE_CODES.has(text) && standsAsCode(name, words[i]!)) ||
      (drawn && (DRAWN_WORDS.has(text) || (words[i]!.inBrackets && PUBLISHERS.has(text)))) ||
      /^(?:1[5-9]|20)\d{2}$/.test(text) ||
      // Release groups and ordinals: "Legend2000", "20th".
      (/\d/.test(text) && /\p{L}/u.test(text)) ||
      (volumes !== null && start < volumes.end && end > volumes.start)
    )
  }
  const titleInBrackets = words[run.first]!.inBrackets
  const alone = found.runs.some((r) => standsAlone(name, words, r, plain))
  // Words in brackets describe the copy or its series; the others must all be explained.
  const unexplained = others.filter((w) => !w.inBrackets && !plain(w.i))
  const unnumbered = drawn && volumes === null && typeof copy.volume !== 'number'
  const saidWhole = others.some((w) => WHOLE.has(w.text)) || (wanted.kind === 'manga' && unnumbered && YEARS_RUN.test(name))
  // "Give My Regards to Black Jack (2022) (Digital)": every volume, or one whose number was left out.
  // "Little Nemo in Slumberland (1905-1914)": the whole comic, in volumes or in single issues.
  const undecided = wanted.kind === 'manga' ? ONE_YEAR.test(name) : YEARS_RUN.test(name) && !ISSUES_RUN.test(hidden)
  const maybeWhole = wanted.volume !== null && !saidWhole && unnumbered && unexplained.length === 0 && undecided && name.search(CHAPTERS) === -1
  const whole = saidWhole || maybeWhole
  const parsed: ParsedBookName = { volumes: volumes && { from: volumes.from, to: volumes.to }, format: formatOf(name, others), language }
  /** `doubt`: may well be another book. Only the user can tell, so Auto must not take it. */
  const verdict = (pack: boolean, extras: boolean, doubt = false): BookMatch => ({
    parsed,
    pack,
    maybeWhole,
    coloured: wanted.kind === 'manga' && COLOURED.test(rest),
    sureness: Math.max(0.1, Math.round((1 - 0.1 * found.typos - (authorKnown ? 0 : 0.2) - (extras ? 0.15 : 0) - (doubt ? 0.5 : 0)) * 100) / 100)
  })

  if (wanted.volume !== null) {
    if (drawn && RENUMBERED.test(rest) && !wanted.titles.some((t) => RENUMBERED.test(fold(t)))) return null
    if (wanted.kind === 'comic' && ISSUE.test(hidden)) return null
    // "1 - 78" of a series of 15 volumes counts chapters.
    if (volumes && !volumes.marked && wanted.lastVolume && volumes.to > 2 * wanted.lastVolume) return null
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
    const strange = others.filter((w) => w.inBrackets && !plain(w.i))
    // "[Vinland Saga vol 01-26]", "[Dr. Slump, Dragon Ball, Super]": the title is a part of something else.
    const bracket = titleInBrackets ? [...name.matchAll(BRACKETED)].find((m) => m.index < titleEnd && m.index + m[0].length >= titleEnd) : undefined
    if (bracket && strange.some((w) => w.start > bracket.index && w.end < bracket.index + bracket[0].length && w.start < (volumes?.end ?? Infinity))) return null

    const ownWords = volumes ? '' : unexplained.map((w) => w.text).join(' ')
    // "Maus - 1": the number the site's field gives, not a title.
    const own = Number(ownWords) === parsed.volumes?.from ? '' : ownWords
    const known = own !== '' && isVolumeTitle(own, wanted.volumeTitle)
    // "Attack on Titan: Before the Fall 1" is the first volume of a series of its own.
    if (own && !known && new RegExp(` 0*${parsed.volumes?.from}$`).test(own)) return null
    const makers = new Set(wanted.authors.flatMap(nameWords))
    const signedByMakers = credited && stated!.every((word) => word.length === 1 || makers.has(word) || EDITION.has(word))
    const written = unexplained.map((w) => w.text).join(' ')
    const format = copy.format ?? parsed.format
    // Novels come as EPUB and PDF, scans as CBZ and CBR.
    const maybeText = drawn && (format === 'epub' || format === 'pdf') && !DRAWN.test(rest)
    const unsigned = copy.author !== undefined && (!copy.author || NO_AUTHOR.test(fold(copy.author)))
    const artists = wanted.authors.filter((author) => !wanted.novelists?.includes(author))
    const signedByArtist = findAuthor([...(stated ?? []), ...words.map((w, i) => (found.used.has(i) ? '' : w.text))], artists).size > 0
    const doubt =
      maybeWhole ||
      // "Ms. Marvel 1 - 15" of a comic of 10 volumes counts issues; the catalog may miss the latest volume or two.
      (wanted.kind === 'comic' && volumes !== null && !volumes.marked && wanted.lastVolume !== undefined && volumes.to > wanted.lastVolume + 2) ||
      // Only the site's own field says which volume "Naruto: Practice Makes Perfect" is.
      (own !== '' && !known) ||
      // "Frieren (Prelude) Vol. 1".
      (volumes !== null && strange.some((w) => w.start >= titleEnd && w.end <= volumes.start)) ||
      // "The Walking Dead #32" is an issue, "(Blacksad #3)" an album.
      (wanted.kind === 'comic' && volumes !== null && name.slice(volumes.start, volumes.end).includes('#') && !words.some((w) => w.inBrackets && w.end === volumes.end)) ||
      // "Overlord, Tome 1" signed by its novelist alone; "Monster - tome 1" by nobody known, a title novels share.
      (maybeText && !signedByArtist && (Boolean(wanted.novelists?.length) || (unsigned && !fold(title).includes(' ')))) ||
      // A novel set in the world of a comic is numbered too: text, with a title of its own, by a writer who did not make the comic.
      (drawn && !signedByMakers && format === 'epub' && written !== '' && !isVolumeTitle(written, wanted.volumeTitle))
    return verdict(several || whole, unexplained.length > 0, doubt)
  }

  const many =
    (volumes !== null && volumes.to > volumes.from) || whole || others.some((w) => MANY.has(w.text) && (!w.inBrackets || titleInBrackets))
  if (many) {
    // Among other books, the title must be an item of its own, not words of a longer title.
    if (unexplained.length > 0 && !alone) return null
    // One file by many writers lists the book; it is not it.
    if ((copy.author?.split(/[,;&]/).length ?? 0) > 3) return null
    // "Comic Books: Batman - Year One" is another story than "Batman", and a "Batman Comics Collection" holds
    // many of them; "Watchmen (complete)" is the one book.
    // "Comic Books: " in front only says what the copy is.
    const ofMany = wanted.kind === 'comic' && others.some((w) => MANY.has(w.text) && !WHOLE.has(w.text) && !(w.text === 'books' && /^comics?$/.test(words[w.i - 1]?.text ?? '')))
    return verdict(true, unexplained.length > 0, ofMany || (drawn && unexplained.length > 0))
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
  // Albums of one hero share its name: "Batman: Hush" is not "Batman".
  return subtitle || someAuthor ? verdict(false, true, drawn && subtitle) : null
}

/** The copy as a match for the book, or null when it is another book, another volume or a book about it. */
export function matchBook(copy: BookName, wanted: WantedBook): BookMatch | null {
  let best = wanted.kind !== 'book' && wanted.volume === null ? matchPrequel(copy, wanted) : null
  const read = readName(copy, wanted)
  for (let at = 0; at < wanted.titles.length; at++) {
    const match = matchTitle(copy, wanted, read, at)
    if (match && (!best || match.sureness > best.sureness)) best = match
  }
  return best
}
