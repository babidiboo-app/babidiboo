// Is this copy the book asked for, read aloud? An audiobook's name is a book's name with more in it: words that
// say it is audio, and who reads it. Those are taken out, then the name is matched like any other copy.
import { AUDIOBOOK_FORMATS, type BookLanguage } from '@shared/types'
import { fold } from '@shared/fuzzy'
import { isEditionWord, matchBook, namesAuthor } from './match'
import type { BookMatch, WantedBook } from './types'

export interface AudiobookMatch extends BookMatch {
  /** Who reads it aloud; null when the name does not say. */
  reader: string | null
  /** 'LibriVox' = read by its volunteers, free of rights. */
  publisher: string | null
  /** 'abridged' = cut short, 'dramatised' = played by actors; null = the whole text read, or not said. */
  form: 'abridged' | 'dramatised' | null
}

const edge = (words: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, 'giu')

/** "Audiobook" in the languages the app asks for; the ones that name a language say which it is read in. */
const SPOKEN_IN: readonly [RegExp, BookLanguage | null][] = [
  [edge('h(?:ö|oe|o)rb(?:ü|ue|u)ch(?:er)?'), 'de'],
  [edge('livres?[ ._-]?audio|audio[ ._-]?livres?'), 'fr'],
  [edge('luisterboek(?:en)?'), 'nl'],
  [edge('audio[ ._-]?libros?'), null],
  [edge('audio[ ._-]?books?|audible|librivox(?:[ ._]recordings?)?'), null]
]
const FORMAT_WORDS = edge(AUDIOBOOK_FORMATS.join('|'))
const NOISE = edge(String.raw`audio|\d{0,3}[ ._-]?kbps|\d{0,2}[ ._-]?(?:mp3[ ._-]?)?cds?|bbc(?:[ ._]radio(?:[ ._]?\d)?)?|chapterized|chapterised|vbr|cbr`)
const ABRIDGED = edge('abridged|gek(?:ü|ue)rzte?|abr(?:é|e)g(?:é|e)|ingekort')
const DRAMATISED = edge(String.raw`(?:full[ ._-]cast[ ._-])?dramati[sz](?:ed|ation)|full[ ._-]cast|(?:radio|audio)[ ._-](?:drama|play)|h(?:ö|oe)rspiel|hoorspel`)

const NAME = String.raw`\p{Lu}[\p{L}\p{M}.'’-]*(?:[ ._]\p{Lu}[\p{L}\p{M}.'’-]*){1,2}`
/** "Read by Kate Reading", "with Rob Inglis", "Read Kate Reading", "lu par …", "gelesen von …". */
const READ_BY = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:[Uu]nabridged[ ._]+)?(?:(?:[Rr]ead|READ|[Nn]arrated|NARRATED|[Nn]arrator|[Pp]erformed)(?:[ ._]+(?:[Bb]y|BY))?|[Ww]ith|[Ll]u(?:e)?[ ._]par|[Gg]elesen[ ._]von|[Vv]oorgelezen[ ._]door|[Ll]etto[ ._]da|(?:[Ll]e[ií]do|[Nn]arrado)[ ._]por)[ ._:]+(${NAME})`,
  'u'
)
const WHOLE_NAME = new RegExp(`^${NAME}$`, 'u')
const PART_ENDS = /[:;,|()[\]{}]+|\s+[-–—]+\s+|(?<=\p{Ll})[-–—]+\s|\s[-–—]+(?=\p{Lu})/u

const has = (pattern: RegExp, text: string): boolean => text.search(pattern) >= 0

/** The name itself says this is a book to listen to. */
export const saysAudiobook = (name: string): boolean =>
  SPOKEN_IN.some(([words]) => has(words, name)) || /(?<![\p{L}\p{N}])m4b(?![\p{L}\p{N}])/iu.test(name)

/** What to ask the catalog for "dune audiobook": it lists the book, not its readings. */
export function withoutAudioWords(typed: string): string {
  const bare = SPOKEN_IN.reduce((text, [words]) => text.replace(words, ' '), typed)
  return bare.replace(/\s+/g, ' ').trim() || typed.trim()
}

const tidy = (name: string): string => name.replace(/[._\s]+/g, ' ').trim()

/** The last part of "Title - Author - Reader", when it reads as a person's name and not as another title. */
function lastPerson(name: string, wanted: WantedBook): { person: string; rest: string } | null {
  const parts = name.split(new RegExp(PART_ENDS.source, 'gu')).map((part) => part.trim()).filter(Boolean)
  const person = parts.length >= 3 ? parts.at(-1)! : ''
  if (!WHOLE_NAME.test(person)) return null
  const words = fold(person).split(' ')
  const titleWords = new Set(wanted.titles.flatMap((title) => fold(title).split(' ')))
  if (words.some((word) => isEditionWord(word) || titleWords.has(word)) || namesAuthor(person, wanted.authors)) return null
  const rest = name.slice(0, name.lastIndexOf(person)) + name.slice(name.lastIndexOf(person) + person.length)
  return namesAuthor(rest, wanted.authors) ? { person, rest } : null
}

/**
 * The copy as a reading of the book, or null when it is another book, or several books. The caller knows it is
 * audio (its site files it there): many names never say so.
 */
export function matchAudiobook(name: string, wanted: WantedBook): AudiobookMatch | null {
  const spokenIn = SPOKEN_IN.find(([words, language]) => language !== null && has(words, name))?.[1] ?? null
  const format = AUDIOBOOK_FORMATS.find((f) => has(edge(f), name)) ?? null
  const form = has(ABRIDGED, name) ? 'abridged' : has(DRAMATISED, name) ? 'dramatised' : null
  const publisher = has(edge('librivox'), name) ? 'LibriVox' : null

  const named = READ_BY.exec(name)
  // "with" also introduces what else is in the box: "with Bonus Chapter".
  let reader = named && !fold(named[1]!).split(' ').some(isEditionWord) ? tidy(named[1]!) : null
  let bare = reader ? name.replace(named![0], ' ') : name
  for (const words of [...SPOKEN_IN.map(([spoken]) => spoken), DRAMATISED, ABRIDGED, NOISE, FORMAT_WORDS]) bare = bare.replace(words, ' ')
  // "Jane Austen:Rosamunde Pike": the reader, unlike a subtitle, comes after the author.
  bare = bare.replace(/[[({]\s*[\])}]/g, ' ')

  let match = matchBook({ name: bare }, wanted)
  if (!match && !reader) {
    const last = lastPerson(bare, wanted)
    match = last && matchBook({ name: last.rest }, wanted)
    if (match) reader = tidy(last!.person)
  }
  if (!match || match.pack) return null
  return { ...match, parsed: { ...match.parsed, format, language: match.parsed.language ?? spokenIn }, reader, publisher, form }
}
