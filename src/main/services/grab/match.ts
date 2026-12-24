// Is this release name about the thing asked for? Rank orders copies of one thing; deciding
// that a copy is of that thing (right title, right season, not another film) happens here.
import { typoGap } from '@shared/fuzzy'
import { artistNames } from '../music-fetch/matching'
import type { ParsedTitle } from '../releases'

/** Lowercase letters and digits only, accents folded: "L'Été dernier" → "l ete dernier". */
export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

const withoutYear = (n: string): string => n.replace(/ (19|20)\d{2}$/, '')

/** "Dragon Ball Z - Movie 9 - Bojack Unbound": anime films are often numbered inside their series' name. */
const withoutNumber = (n: string): string => n.replace(/ (?:movie|film|gekijouban) \d{1,2} (?=\S)/, ' ')

/**
 * The parsed title is one of the wanted titles, give or take a typo ("Spidreman Homecoming"); a trailing
 * year on either side and a "Movie 9" inside it are ignored. Numbers never bend (Rocky II is not Rocky
 * III), and a name that only adds letters to the end of the other is another film, not a typo
 * ("Predators" is not "Predator").
 */
export function titleMatches(parsedTitle: string, titles: readonly string[]): boolean {
  const got = withoutYear(normalize(parsedTitle))
  if (!got) return false
  const unnumbered = withoutNumber(got)
  return titles.some((t) => {
    const want = withoutYear(normalize(t))
    const flatWant = want.replaceAll(' ', '')
    const close = (found: string): boolean => {
      const flat = found.replaceAll(' ', '')
      if (flat === flatWant) return true
      if (flat.startsWith(flatWant) || flatWant.startsWith(flat)) return false
      return typoGap(found, want) !== null
    }
    return close(got) || (unnumbered !== got && close(unnumbered))
  })
}

const hasEpisodes = (p: ParsedTitle): boolean => (p.episodes?.length ?? 0) > 0

/**
 * A film: no season or episode in the name, and not a copy of another film of the same title. The year
 * in the name only decides the latter. `main` is the film's release year, `known` every other year TMDB
 * lists for it, `others` the release years of other films of the same title. Its own release year always
 * passes; a namesake's year (or one off it, when not one off one of this film's) is that film (Dune 1984 is
 * not Dune 2021). Any other year passes; how well it fits is weighed in the score (releases/score.ts yearFit).
 */
export function isMovieCopy(
  p: ParsedTitle,
  titles: readonly string[],
  years: { main: number | null; known: readonly number[]; others: readonly number[] }
): boolean {
  if (p.seasons?.length || hasEpisodes(p)) return false
  if (!titleMatches(p.title, titles)) return false
  const named = p.year
  if (named === undefined || named === years.main) return true
  const near = (list: readonly number[], off: number): boolean => list.some((y) => Math.abs(named - y) <= off)
  const own = years.main === null ? years.known : [years.main, ...years.known]
  if (near(years.others, 0)) return false
  if (near(own, 1)) return true
  return !near(years.others, 1)
}

/** A pack that holds this whole season (also a multi-season or complete-series pack). */
export function isSeasonPack(p: ParsedTitle, titles: readonly string[], season: number): boolean {
  if (!titleMatches(p.title, titles) || hasEpisodes(p)) return false
  if (p.seasons?.length) return p.seasons.includes(season)
  return p.complete === true
}

/** The episode itself, or a pack that holds it. */
export function coversEpisode(p: ParsedTitle, titles: readonly string[], season: number, episode: number): boolean {
  if (!titleMatches(p.title, titles)) return false
  if (hasEpisodes(p)) return p.seasons?.includes(season) === true && p.episodes?.includes(episode) === true
  return isSeasonPack(p, titles, season)
}

/** A copy of one or more episodes of the season, or a pack that holds it. */
export function holdsSeasonPart(p: ParsedTitle, titles: readonly string[], season: number): boolean {
  if (!hasEpisodes(p)) return isSeasonPack(p, titles, season)
  return titleMatches(p.title, titles) && p.seasons?.includes(season) === true
}

/** Any pack of the show: one season, several, or the complete series. */
export function isShowPack(p: ParsedTitle, titles: readonly string[]): boolean {
  if (!titleMatches(p.title, titles) || hasEpisodes(p)) return false
  return (p.seasons?.length ?? 0) > 0 || p.complete === true
}

/**
 * The release name holds this phrase, give or take a spelling slip: some run of its words, one
 * word more or fewer than the phrase, reads as the phrase ("Elvis - 30 #1 Hits" holds "Elv1s 30 1 Hits").
 */
export function holdsName(words: readonly string[], phrase: string): boolean {
  if (!phrase) return false
  return ` ${words.join(' ')} `.includes(` ${phrase} `) || nameEnds(words, phrase).length > 0
}

/** Where each run of words that reads as the phrase ends (the index of the word after it), give or take a spelling slip. */
function nameEnds(words: readonly string[], phrase: string): number[] {
  if (!phrase) return []
  const size = phrase.split(' ').length
  const ends: number[] = []
  for (let n = Math.max(1, size - 1); n <= size + 1; n++)
    for (let i = 0; i + n <= words.length; i++) if (typoGap(words.slice(i, i + n).join(' '), phrase) !== null) ends.push(i + n)
  return ends
}

/**
 * Words that, right after an album or song title, name another record made from it: "Moon Safari Rarities",
 * "Moon Safari Remixes, Rarities And Radio Sessions", "Heroes Live".
 */
const OTHER_RECORD = /^(?:rarities|remix(?:es|ed)?|rmx|b ?sides|demos?|live|acoustic|unplugged|sessions?|outtakes|instrumentals?|karaoke|tribute|covers|bootlegs?)\b/

/**
 * Music names are free text: the artist and the album (or song) must both appear in it, give or
 * take a spelling slip. The full credit or its lead name will do: "Artie Shaw - Dancing on the
 * Ceiling" is a copy of "Artie Shaw and His Gramercy Five". A title followed by a word that names
 * another record ("Moon Safari Rarities") is that other record, not the wanted one.
 */
export function isMusicCopy(raw: string, artist: string, wanted: readonly string[]): boolean {
  const words = normalize(raw).split(' ')
  const holdsRecord = (title: string): boolean => nameEnds(words, title).some((end) => !OTHER_RECORD.test(words.slice(end).join(' ')))
  return holdsArtist(words, artist) && wanted.some((w) => holdsRecord(normalize(w)))
}

function holdsArtist(words: readonly string[], artist: string): boolean {
  const a = normalize(artist)
  const lead = normalize(artistNames(artist)[0] ?? '')
  return a === '' || a === 'various artists' || holdsName(words, a) || holdsName(words, lead)
}

/** Words that name a copy of many of an artist's records, in the languages sites use. */
const COLLECTION_WORDS = ['discography', 'discografia', 'discographie', 'diskografie', 'discografie', 'diskografi', 'anthology', 'anthologie', 'antologia', 'integrale', 'collection']

/**
 * A copy of an artist's records put together: "Linkin Park - Discography (2000-2017) [MP3 320]",
 * "Daft Punk - Complete Collection", give or take a spelling slip ("Discograpy"). Its name does
 * not say which song or album is inside, so it counts for any of them; only the wanted files are
 * then taken from it. A copy of "Various Artists" is never one artist's collection.
 */
export function isArtistCollection(raw: string, artist: string): boolean {
  const a = normalize(artist)
  if (a === '' || a === 'various artists') return false
  const words = normalize(raw).split(' ')
  return holdsArtist(words, artist) && COLLECTION_WORDS.some((w) => holdsName(words, w))
}
