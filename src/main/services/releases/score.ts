// SPEC › Quality for Auto › How Auto picks. Among the copies that pass the hard limits, one score
// decides: the format the person prefers, how many people share the copy, how big it is, and
// whether it speaks the languages they asked for. Higher is better. Every part is in "points"
// so the weights below read as one trade-off table.
import type { CodecProfile, LanguageGuess, LanguageNeed } from '@shared/types'
import type { GuessConfidence } from './guess'
import { MULTI_ORIGINAL } from './languageGuess'
import type { ParsedTitle } from './types'

export type CodecFamily = 'h264' | 'hevc' | 'av1' | 'legacy' | 'unknown'

export function codecFamily(codec: string | undefined): CodecFamily {
  if (!codec) return 'unknown'
  if (codec === 'h264' || codec === 'x264') return 'h264'
  if (codec === 'h265' || codec === 'x265') return 'hevc'
  if (codec === 'av1') return 'av1'
  return 'legacy'
}

/**
 * Points each part can earn at most. Read them against each other:
 * - one doubling of the file size costs `size` points, so a copy twice as big needs a full point
 *   of something else to win;
 * - the format the person prefers is worth `codec` points, which is one doubling: a copy in the
 *   other format wins when it is more than twice smaller (and as well shared), not before;
 * - plenty of sharers is worth up to `seeders` points, more than the format: a copy few people
 *   share does not win on size alone;
 * - lacking a must-have spoken language costs `audio` points on top of having it, more than everything
 *   else put together on a normal pool; nice-to-have languages and the one played first earn a fraction;
 * - a film's year far from every year TMDB knows for it costs `year` points: such a copy is most
 *   likely another film, and only wins when nothing else is there. Nearer years cost a fraction.
 */
export const WEIGHTS = { codec: 1, size: 1, seeders: 1.5, audio: 2.5, year: 3 } as const

/**
 * How well the year in a film copy's name fits the film, -1 … 0 (times WEIGHTS.year), best first:
 * 0 = TMDB's release year; -0.05 = another year TMDB lists for it (a premiere, a cinema or digital release
 * somewhere: Plan 9 from Outer Space is 1957, its copies say 1959); -0.1 = one year off any of those;
 * -0.2 = no year in the name; -1 = further away. A copy of another film of the same title is not scored:
 * it never gets this far (grab/match.ts).
 */
export function yearFit(named: number | undefined, main: number, known: readonly number[]): number {
  if (named === undefined) return -0.2
  if (named === main) return 0
  if (known.includes(named)) return -0.05
  if ([main, ...known].some((y) => Math.abs(named - y) <= 1)) return -0.1
  return -1
}

/** Which format each profile prefers; the two "only" profiles also exclude the other one (rank.ts). */
export function preferredFamily(profile: CodecProfile): 'h264' | 'hevc' {
  return profile === 'storage' || profile === 'preferStorage' ? 'hevc' : 'h264'
}

/**
 * 1 = the preferred format, 0 = the other one, 0.5 = the name says nothing (HEVC copies are nearly
 * always named, so a silent copy is more likely H.264), -0.5 = a format no profile names: an old one
 * (XviD and the like) or AV1, which fewer players and TVs can play than HEVC.
 */
export function codecFit(family: CodecFamily, preferred: 'h264' | 'hevc'): number {
  if (family === preferred) return 1
  if (family === 'unknown') return 0.5
  if (family === 'legacy' || family === 'av1') return -0.5
  return 0
}

/** How far a guessed format counts toward its fit: a guess is not the name's word. */
const GUESS_WEIGHT: Record<GuessConfidence, number> = { high: 0.6, medium: 0.3 }

/**
 * The fit of a copy whose name says nothing but whose size points one way: halfway between "says
 * nothing" (0.5) and what the guessed format would earn, by how sure the guess is.
 */
export function guessedCodecFit(guess: 'h264' | 'hevc', confidence: GuessConfidence, preferred: 'h264' | 'hevc'): number {
  const base = codecFit('unknown', preferred)
  return base + (codecFit(guess, preferred) - base) * GUESS_WEIGHT[confidence]
}

/** Under this many sharers a copy may not finish: it pays `THIN_PENALTY` points on top. */
const THIN = 10
const THIN_PENALTY = 1

/**
 * Points for the sharers: 0–`seeders` with diminishing returns (5 sharers ≈ 0.5 points, 20 ≈ 0.9, 100 ≈ 1.4,
 * 150 and more = all 1.5), minus `THIN_PENALTY` below 10 sharers so a copy that may never finish does not
 * win on size alone, however small it is. (Under 5 sharers Auto drops the copy altogether, rank.ts.)
 */
export function seedersPoints(seeders: number | null): number {
  const s = Math.max(0, seeders ?? 0)
  return WEIGHTS.seeders * Math.min(1, Math.log1p(s) / Math.log1p(150)) - (s < THIN ? THIN_PENALTY : 0)
}

/** Doublings of file size that count: beyond this the copy is simply far too big or small. */
const SIZE_CAP = 4

/** Points for a size against a reference size; a bigger file loses `size` points per doubling. Unknown size = the reference. */
export function sizePoints(bytes: number | null, reference: number | null): number {
  if (bytes === null || reference === null || bytes <= 0 || reference <= 0) return 0
  const doublings = Math.max(-SIZE_CAP, Math.min(SIZE_CAP, Math.log2(bytes / reference)))
  return -WEIGHTS.size * doublings
}

/** Of the `audio` weight: a must-have language only guessed costs (1 − chance) × MUST_UNSURE. */
const MUST_UNSURE = 0.6
/** The chance a MULTi copy that names other languages still holds one it does not name (`multiOriginal` aside). */
const MULTI_UNNAMED = 0.2
/** Of the `audio` weight, times the chance: each nice-to-have language the copy speaks, at most NICE_CAP together. */
const NICE = 0.1
const NICE_CAP = 0.2
/** Of the `audio` weight, times the chance: the language played first is there (only when several are asked for). */
const PLAYS_FIRST = 0.05

/** What a copy says about its sound, as ranking reads it. */
export interface CopySound {
  /** The spoken languages its name or page states (VOSTFR and friends state the original); null = none. */
  stated: string[] | null
  /** Its name says several sound tracks without listing them all: it may hold one more than `stated`. */
  multiAudio: boolean
  /** The title's own language, when a MULTi copy names only a French dub (MULTi VFF): that name describes the dub, and the original is as likely there as on a bare MULTi. */
  multiOriginal?: string | null
  /** What it most likely speaks when `stated` is null (languageGuess.ts). */
  guess: LanguageGuess[] | null
}

/** One asked spoken language, 'original' already put as the title's; `lang` null = the original, which is unknown. */
export interface AskedSpoken {
  lang: string | null
  need: LanguageNeed
}

/** How likely a copy speaks `lang`: 1 stated, 0 known to lack it, a chance between when it does not say. */
export function chanceOfSpeaking(lang: string, sound: CopySound): number {
  if (sound.stated) {
    if (sound.stated.includes(lang)) return 1
    if (lang === sound.multiOriginal) return MULTI_ORIGINAL
    return sound.multiAudio ? MULTI_UNNAMED : 0
  }
  return sound.guess?.find((g) => g.lang === lang)?.chance ?? 0
}

/**
 * What a copy's spoken languages are worth, about -1 … 0.25 (times WEIGHTS.audio), and the must-have languages it
 * is known to lack (Auto never takes it then: the fit is -1).
 * - each must-have: 0 when stated, −(1 − chance) × 0.6 when only guessed or MULTi may hold it, so a silent copy of
 *   an English film on an English site costs 0.04 (a tie-break) while a silent copy for a French request costs 0.6;
 *   together they never cost more than 1. A must-have whose language is unknown (the original, TMDB silent) costs
 *   nothing: it cannot be judged.
 * - each nice-to-have: + 0.1 × chance, 0.2 at most together.
 * - the language played first, when several are asked for: + 0.05 × chance.
 * Never a reward for a must-have: most copies keep the original sound without saying so, and a bare "ENG" tag must
 * never outweigh format, size and sharers together (the Dune: Part Two list).
 */
export function languageFit(asked: readonly AskedSpoken[], playsFirst: string | null, sound: CopySound): { fit: number; missingMust: string[] } {
  const missingMust: string[] = []
  let must = 0
  let nice = 0
  for (const a of asked) {
    if (a.lang === null) continue
    const chance = chanceOfSpeaking(a.lang, sound)
    if (a.need === 'nice') nice += NICE * chance
    else if (chance === 0 && sound.stated) missingMust.push(a.lang)
    else must -= (1 - chance) * MUST_UNSURE
  }
  if (missingMust.length > 0) return { fit: -1, missingMust }
  const first = playsFirst !== null && asked.length > 1 ? PLAYS_FIRST * chanceOfSpeaking(playsFirst, sound) : 0
  return { fit: Math.max(-1, must) + Math.min(NICE_CAP, nice) + first, missingMust }
}
