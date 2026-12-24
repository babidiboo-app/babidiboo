// Which title and which poster a movie or show is shown with (SPEC "Titles and posters"). Pure.
import type { RawImage } from './raw'

/**
 * Is this text written in the Latin alphabet? Decided by the letters themselves: every letter must be
 * Latin (É, ñ, ß, œ count), digits, punctuation and spaces are ignored, so "1917" and "Amélie" pass and
 * "千と千尋の神隠し", "Маша и Медведь" or "Re:ゼロ" do not. No list of languages is involved.
 */
export function isLatinText(text: string): boolean {
  for (const ch of text) if (/\p{L}/u.test(ch) && !/\p{Script=Latin}/u.test(ch)) return false
  return true
}

/** Does the original title win over the app-language one? Only when asked for, and only if it is readable as Latin. */
export const showsOriginal = (originalTitles: boolean, original: string | undefined): original is string =>
  originalTitles && !!original && original.trim() !== '' && isLatinText(original)

/** The title to show: the original one when `showsOriginal`, else the app-language one (original when TMDB has no other). */
export function pickTitle(ui: string | undefined, original: string | undefined, originalTitles: boolean): string {
  if (showsOriginal(originalTitles, original)) return original
  return ui || original || ''
}

const byVotes = (a: RawImage, b: RawImage): number => (b.vote_count ?? 0) - (a.vote_count ?? 0) || (b.vote_average ?? 0) - (a.vote_average ?? 0)

/**
 * The poster in `language` with the most votes; none in it → the most voted one without text; none of
 * those → the most voted of any language. Null when the list holds no picture at all.
 */
export function pickPoster(images: readonly RawImage[], language: string): string | null {
  const ranked = images.filter((i) => i.file_path).sort(byVotes)
  const best = ranked.find((i) => i.iso_639_1 === language) ?? ranked.find((i) => !i.iso_639_1) ?? ranked[0]
  return best?.file_path ?? null
}

/** Two-letter language of a TMDB locale: "fr-FR" → "fr". */
export const languageOf = (locale: string): string => locale.slice(0, 2).toLowerCase()
