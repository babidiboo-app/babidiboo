// What a copy most likely speaks when neither its name nor its page says (SPEC › What a copy speaks). Never
// assumes English: the guess comes from the title's own language, the language the site is written in, and a bare
// MULTi. Each language gets its own chance (a copy may hold several sound tracks), so they need not add up to 1.
import type { LanguageGuess, LanguageGuessReason } from '@shared/types'
import type { ParsedTitle } from './types'

/**
 * The chances, read against each other and against score.ts (a must-have language that is only guessed costs
 * `(1 − chance) × 0.6` of WEIGHTS.audio):
 * - ORIGINAL_ALONE 0.93: on a site in the title's own language (or one whose language is unknown), a copy that says
 *   nothing almost always keeps the original sound; dubs are nearly always named (FRENCH, iTA, LATiNO…). It costs
 *   0.04, a tie-break between otherwise equal copies, as before the guess existed.
 * - ON_FOREIGN_SITE 0.65 for the site's language, ORIGINAL_ON_FOREIGN_SITE 0.4 for the title's: a site written in
 *   another language mostly lists dubs for its own public, and its uploaders often drop the tag when the whole site
 *   speaks one language (South Park on C411 → probably French).
 * - SITE_ONLY 0.6: the title's language is unknown, the site's is all there is.
 * - MULTi without names: MULTI_ORIGINAL 0.97 (a MULTi nearly always keeps the original, also when
 *   it names only its French dub: score.ts), MULTI_DUB 0.83 for the
 *   dub: the site's language on a foreign site, else French (MULTi is the French scene's word). These keep the old
 *   order for a French request: FRENCH > MULTi > silent.
 */
const ORIGINAL_ALONE = 0.93
const ON_FOREIGN_SITE = 0.65
const ORIGINAL_ON_FOREIGN_SITE = 0.4
const SITE_ONLY = 0.6
export const MULTI_ORIGINAL = 0.97
const MULTI_DUB = 0.83

export interface GuessInput {
  parsed: ParsedTitle
  /** ISO 639-1 language of the site it was found on (RawRelease.siteLanguage); null/absent = unknown. */
  siteLanguage?: string | null
  /** TMDB's original language of the film or show (ISO 639-1); null = unknown. */
  originalLanguage: string | null
}

/**
 * What a copy that states no spoken language most likely speaks, likeliest first; null when it states one (its
 * name names a language or says VOSTFR and friends, or its page said it: `parsed` already holds the page's words,
 * rank.ts withPageLanguages). Empty when nothing hints at it.
 */
export function guessLanguages({ parsed, siteLanguage, originalLanguage }: GuessInput): LanguageGuess[] | null {
  if ((parsed.audioLanguages?.length ?? 0) > 0 || parsed.originalAudio) return null
  const site = siteLanguage ?? null
  const original = originalLanguage
  const out: LanguageGuess[] = []
  const add = (lang: string, chance: number, reasons: LanguageGuessReason[]): void => {
    out.push({ lang, chance, reasons })
  }
  if (parsed.multiAudio) {
    const tag = parsed.dualAudio ? 'dual' : 'multi'
    if (original) add(original, MULTI_ORIGINAL, [tag, 'original'])
    const dub = site && site !== original ? site : parsed.dualAudio ? 'en' : 'fr'
    if (dub !== original) add(dub, MULTI_DUB, dub === site ? [tag, 'site'] : [tag])
  } else if (original && (site === null || site === original)) {
    add(original, ORIGINAL_ALONE, site === original ? ['original', 'site'] : ['original'])
  } else if (original && site) {
    add(site, ON_FOREIGN_SITE, ['site'])
    add(original, ORIGINAL_ON_FOREIGN_SITE, ['original'])
  } else if (site) {
    add(site, SITE_ONLY, ['site'])
  }
  return out.sort((a, b) => b.chance - a.chance)
}
