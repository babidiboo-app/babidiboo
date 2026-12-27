// What an Open Library title says beyond the name of the book: its volume number, that it is a study guide,
// that it gathers several volumes. Open Library has one entry per volume, written in every which way.
import { fold } from '@shared/fuzzy'

export interface VolumeLabel {
  /** The series. */
  base: string
  number: number
  /** The volume's own title; empty when it has none. */
  title: string
  /** A word says it is a volume ("Tome 3"); a bare number may belong to the title. */
  marked: boolean
}

const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty']
const NUMBER = String.raw`(\d{1,3}|${NUMBER_WORDS.join('|')})(?![\p{L}\p{N}]|\s*(?:[-–&,/]|and|to|à|et|bis)\s*\d)`
// "Book One" and "#5" are left out: publishers use them for collected editions and single issues.
const MARKED = new RegExp(String.raw`^(.*?)(?<![\p{L}\p{N}'’])(?:volumes?|vol|tomes?|tomo|band|bd|deel|[tv](?=[\s.]*\d))[\s.]*${NUMBER}(.*)$`, 'iu')
const BARE = /^(.*?[^\d\s.,#:–—-])[\s.,:–—-]+(?<!\d-in-)(\d{1,3})(?!-in-)(?:\s*[.:–—-]\s*(\D.*))?$/u
const COLLECTED = new RegExp(
  String.raw`^(.+?)[\s,.:(–—-]+(?:the\s+)?(?:omnibus|compendium|deluxe|int[ée]grale?s?|coffret|box(?:ed)? set|complete|collection|\d-in-\d|book (?:\d+|${NUMBER_WORDS.join('|')})|#\s?\d+|(?:volumes?|vols?|tomes?)\W*\d+\s*(?:[-–&,/]|and|to|à|et|bis)\s*\d+)(?!\p{L}).*$`,
  'iu'
)

const trimmed = (text: string): string => text.replace(/^[\s,.:;/)\]–—-]+|[\s,.:;/([–—-]+$/gu, '')

/** "Arctic Nation / Blacksad" without the series' name at its end; "Les complots d'Iznogoud" needs it. */
function withoutName(text: string, name: string): string {
  const own = trimmed(text)
  if (!own.toLowerCase().endsWith(name.toLowerCase())) return own
  const before = own.slice(0, -name.length)
  return /(?:^|[/:,.;([]|\s[–—-])\s*$/u.test(before) ? trimmed(before) : own
}

/** `drawn`: a comic or manga, whose bare trailing number is a volume; a novel's is not ("Fahrenheit 451"). */
export function volumeLabel(title: string, subtitle: string | null, drawn: boolean): VolumeLabel | null {
  const inTitle = MARKED.exec(title)
  const inSubtitle = inTitle || !subtitle ? null : MARKED.exec(subtitle)
  const marked = inTitle ?? inSubtitle
  // "Scott Pilgrim vs. the World (Scott Pilgrim, Vol. 2)": the series stands in the brackets, after the volume's own title.
  const shelved = inTitle && /^([^()]*[^()\s])\s*\(([^()]*)$/u.exec(inTitle[1]!)
  if (shelved && trimmed(shelved[2]!)) {
    const word = inTitle[2]!.toLowerCase()
    return { base: trimmed(shelved[2]!), number: /\d/.test(word) ? Number(word) : NUMBER_WORDS.indexOf(word) + 1, title: trimmed(shelved[1]!), marked: true }
  }
  if (marked) {
    const base = trimmed(inTitle ? marked[1]! : title)
    const word = marked[2]!.toLowerCase()
    const number = /\d/.test(word) ? Number(word) : NUMBER_WORDS.indexOf(word) + 1
    const said = trimmed(marked[3]!.replace(/\([^)]*\)?/g, '')) || (inTitle ? (subtitle ?? '') : marked[1]!)
    // "Arctic Nation/Blacksad vol. 2"
    const own = withoutName(MARKED.exec(said)?.[1] ?? said, base)
    return base ? { base, number, title: own, marked: true } : null
  }
  const bare = drawn ? BARE.exec(title) : null
  return bare && { base: trimmed(bare[1]!), number: Number(bare[2]), title: trimmed(bare[3] ?? subtitle ?? ''), marked: false }
}

/** The name in front of "Omnibus", "Vol. 1-8" and the like; null when the title says nothing of the kind. */
export function collectedBase(title: string): string | null {
  return COLLECTED.exec(title)?.[1] ?? null
}

/** The title without "[1/2]" or "2/2" at its end: one part of a book printed in several. */
export const withoutPart = (title: string): string => title.replace(/[\s.,:–—-]*(?:[[(]\s*\d{1,2}\s*\/\s*\d{1,2}\s*[\])]|\s\d{1,2}\/\d{1,2})\s*$/u, '') || title

/** "Blacksad 2 Arctic-Nation" as a volume of the comic `base`: too loose to read without knowing the series. */
export function volumeIn(base: string, title: string): VolumeLabel | null {
  if (!title.toLowerCase().startsWith(base.toLowerCase()) || collectedBase(title) !== null) return null
  const rest = /^[\s.,:–—-]+(\d{1,3})(?![\p{L}\p{N}])(.*)$/u.exec(title.slice(base.length))
  return rest && { base, number: Number(rest[1]), title: trimmed(rest[2]!), marked: false }
}

const STUDY_GUIDE =
  /(?<!\p{L})(?:summary|r[ée]sum[ée] (?:de|du|of)|study guides?|sparknotes|spark notes|cliffs? ?notes|york notes|bookrags|supersummary|instaread|litplan|teachers? guides?|teacher['’]s guides?|reading guides?|readings on|(?:an )?analysis of|analyse (?:de|du|von)|fiche de lecture|lekt[üu]rehilfen?|samenvatting|quicklet|colou?ring books?)(?!\p{L})/iu

/** A book about the book, unless that is what was typed. */
export function isStudyGuide(names: readonly string[], query: string): boolean {
  const typed = fold(query)
  return names.some((name) => {
    const found = STUDY_GUIDE.exec(name)
    return found !== null && !typed.includes(fold(found[0]))
  })
}

/** Written in letters every reader of the app's languages knows. */
export const isLatin = (text: string): boolean => /\p{L}/u.test(text) && !/(?!\p{Script=Latin})\p{L}/u.test(text)
