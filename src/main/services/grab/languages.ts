// What Auto weighs about languages around its search (SPEC › Quality for Auto): whether the must-have spoken
// languages are likely to be found at all (before the search), which subtitles a copy's name says it carries, and
// whether two requests ask for the same thing. Pure.
import { normalLanguage, resolveLanguageRequest } from '@shared/tracks'
import { AUDIO_LANGUAGES, type AudioLanguage, type LanguageRequest, type LanguageWarning } from '@shared/types'

/** From this many must-have spoken languages in one file, a search will probably find nothing: most copies have one or two. */
export const MANY_MUSTS = 3

/**
 * Whether a search for `request` will probably find nothing, and what to make nice to have instead. 'many':
 * MANY_MUSTS or more must-haves; the suggestion keeps the first two (the one that plays first first), and an original
 * the app cannot name is never made nice to have, so with nothing left to relax there is no warning. 'rare': a
 * must-have that is neither the title's own language nor the language of a site switched on (`siteLanguages`): few
 * copies are dubbed in it, and no site lists them for its audience; not judged when the title's language or the
 * sites' languages are unknown. null = nothing to warn about.
 */
export function unlikelyLanguages(request: LanguageRequest, originalLanguage: string | null, siteLanguages: ReadonlySet<string>): LanguageWarning | null {
  const original = normalLanguage(originalLanguage)
  const resolved = resolveLanguageRequest(request, originalLanguage)
  const musts = resolved.audio.filter((a) => a.need === 'must').map((a) => a.lang as string)
  const first = resolved.playsFirst as string
  const ordered = musts.includes(first) ? [first, ...musts.filter((l) => l !== first)] : musts
  const rare = original === null || siteLanguages.size === 0 ? [] : ordered.filter((l) => l !== 'original' && l !== original && !siteLanguages.has(l))
  const warn = (reason: LanguageWarning['reason'], relax: string[]): LanguageWarning => ({
    reason,
    languages: relax,
    keep: ordered.filter((l) => !relax.includes(l)),
    suggestion: {
      ...request,
      audio: request.audio.map((a) => (relax.includes(a.lang === 'original' ? (original ?? 'original') : a.lang) ? { ...a, need: 'nice' } : a))
    }
  })
  const many = ordered.length >= MANY_MUSTS ? ordered.slice(2).filter((l) => l !== 'original') : []
  if (many.length > 0) return warn('many', many)
  if (rare.length > 0) return warn('rare', rare)
  return null
}

/** What subtitle words in a copy's name mean, by language: "VOSTFR", "ENG SUB", "Sub ITA", "NLSubs". */
const SUB_WORDS: Record<AudioLanguage, readonly string[]> = {
  en: ['en', 'eng', 'english'],
  fr: ['fr', 'fre', 'fra', 'french'],
  de: ['de', 'ger', 'deu', 'german'],
  nl: ['nl', 'dut', 'nld', 'dutch'],
  es: ['es', 'spa', 'esp', 'spanish'],
  it: ['it', 'ita', 'italian']
}
const WORD_TO_LANGUAGE = new Map(AUDIO_LANGUAGES.flatMap((lang) => SUB_WORDS[lang].map((w) => [w, lang] as const)))
const SUBS_AFTER = /([a-z]{2,10})[ ._-]*subs?\b/gi
const SUBS_BEFORE = /\bsubs?[ ._:-]+([a-z]{2,10})\b/gi
const FRENCH_SUBS = /\b(?:VOSTFR|SUBFRENCH)\b/i
const SPANISH_SUBS = /\bVOSE\b/i
const MULTI_SUBS = /\bmulti[ ._-]?subs?\b|\bsubs?[ ._-]?multi\b/i

/**
 * The subtitles a copy's name says it carries. `multi`: it says several without naming them. A name that says
 * nothing about subtitles gives `stated` empty and `multi` false: nothing is known either way.
 */
export function subtitlesOf(name: string): { stated: AudioLanguage[]; multi: boolean } {
  const found = new Set<AudioLanguage>()
  for (const re of [SUBS_AFTER, SUBS_BEFORE]) {
    for (const m of name.matchAll(re)) {
      const lang = WORD_TO_LANGUAGE.get(m[1]!.toLowerCase())
      if (lang) found.add(lang)
    }
  }
  if (FRENCH_SUBS.test(name)) found.add('fr')
  if (SPANISH_SUBS.test(name)) found.add('es')
  return { stated: AUDIO_LANGUAGES.filter((l) => found.has(l)), multi: MULTI_SUBS.test(name) }
}

/**
 * The wanted subtitles a copy is known to lack: its name names subtitles, and not these. Empty when it has them
 * all, says it carries several, or says nothing about subtitles (then nothing is known).
 */
export function subtitlesLacking(name: string, wanted: readonly AudioLanguage[]): AudioLanguage[] {
  const { stated, multi } = subtitlesOf(name)
  if (multi || stated.length === 0) return []
  return wanted.filter((l) => !stated.includes(l))
}

/** Two requests ask for the same thing: the same spoken languages with the same needs (any order), the same one first, the same subtitles. */
export function sameRequest(a: LanguageRequest, b: LanguageRequest): boolean {
  const [ka, kb] = [a, b].map((r) => `${r.playsFirst}|${r.audio.map((x) => `${x.lang}:${x.need}`).sort().join(',')}|${[...r.subtitles].sort().join(',')}`)
  return ka === kb
}
