// Which tracks of a downloaded video are ticked by default, which choices may be confirmed, which language an
// unlabelled track speaks and the clear name each kept track gets (SPEC › Keeping only some languages). Shared: main
// decides what to ask and writes the file; the window applies the same guard before it lets the person confirm.
import { AUDIO_LANGUAGES, type AudioLanguage, type AudioPreference, type Language, type LanguageRequest, type SpokenLanguage } from './types/settings'
import type { MediaTrack } from './types/tracks'

/** Codes that say "no language" or "not said": undetermined, no speech, several, uncoded, reserved. */
const UNSAID: Record<string, true> = { und: true, zxx: true, mul: true, mis: true, qaa: true }

/**
 * The two-letter code of a language as files write it ("jpn", "fre", "ger", "en-US" → "ja", "fr", "de", "en");
 * a code with no two-letter form stays as it is; null when the file does not say.
 */
export function normalLanguage(code: string | null | undefined): string | null {
  const raw = code?.trim().toLowerCase() ?? ''
  if (raw === '' || UNSAID[raw]) return null
  try {
    const canonical = Intl.getCanonicalLocales(raw)[0]
    return canonical ? canonical.split('-')[0]!.toLowerCase() : raw
  } catch {
    return raw
  }
}

/**
 * A request with 'original' put as the title's own language when it is one the app can name (TMDB's code, any
 * form). A language then listed twice is kept once, at its first place, as a must when either was one. Unknown or
 * unnamed originals stay 'original'.
 */
export function resolveLanguageRequest(request: LanguageRequest, originalLanguage: string | null): LanguageRequest {
  const code = normalLanguage(originalLanguage)
  const original = AUDIO_LANGUAGES.find((l) => l === code)
  if (!original) return request
  const as = (lang: AudioPreference): AudioPreference => (lang === 'original' ? original : lang)
  const audio: SpokenLanguage[] = []
  for (const spoken of request.audio) {
    const lang = as(spoken.lang)
    const had = audio.find((a) => a.lang === lang)
    if (!had) audio.push({ lang, need: spoken.need })
    else if (spoken.need === 'must') had.need = 'must'
  }
  return { audio, playsFirst: as(request.playsFirst), subtitles: [...request.subtitles] }
}

export interface WantedLanguages {
  /** The language players start with; null when it cannot be told (Original version of a film whose language is unknown). */
  audio: string | null
  /** The other spoken languages kept when the file has them (the request's other must and nice languages). */
  alsoAudio: string[]
  /** Some spoken language asked for is the original one and the title's language is unknown: no audio track can be judged. */
  unknownOriginal: boolean
  /** The subtitle languages to keep, preferred first; empty = none. */
  subtitles: AudioLanguage[]
}

/** What a download's language request keeps of a finished file: every spoken language it names, the one played first first. */
export function wantedLanguages(request: LanguageRequest, originalLanguage: string | null): WantedLanguages {
  const original = normalLanguage(originalLanguage)
  const as = (lang: AudioPreference): string | null => (lang === 'original' ? original : lang)
  const audio = as(request.playsFirst)
  const others = request.audio.flatMap((a) => {
    const lang = as(a.lang)
    return lang === null || lang === audio ? [] : [lang]
  })
  return {
    audio,
    alsoAudio: [...new Set(others)],
    unknownOriginal: original === null && request.audio.some((a) => a.lang === 'original'),
    subtitles: [...request.subtitles]
  }
}

const isChoosable = (t: MediaTrack): boolean => t.kind === 'audio' || t.kind === 'subtitle'

/**
 * The audio and subtitle tracks ticked by default. Nothing whose language the file does not say is unticked
 * (except subtitles when none are wanted), and when no audio track speaks a wanted language, or the original is
 * wanted but unknown, every audio track stays ticked: the app never proposes to drop what it cannot judge.
 *  - audio: the tracks in a wanted spoken language, and unnamed ones;
 *  - subtitles: the wanted languages, and forced subtitles in a kept spoken language (they translate the parts
 *    spoken in another language, and players show them by themselves).
 */
export function defaultKeep(tracks: readonly MediaTrack[], wanted: WantedLanguages): number[] {
  const audio = tracks.filter((t) => t.kind === 'audio')
  const spokenWanted = new Set([...(wanted.audio ? [wanted.audio] : []), ...wanted.alsoAudio])
  const speaksWanted = !wanted.unknownOriginal && audio.some((t) => t.language !== null && spokenWanted.has(t.language))
  const keptAudio = speaksWanted ? audio.filter((t) => t.language === null || spokenWanted.has(t.language)) : audio
  const spoken = new Set(keptAudio.flatMap((t) => (t.language ? [t.language] : [])))
  const subtitles = new Set<string>(wanted.subtitles)
  const keptSubtitles = tracks.filter(
    (t) =>
      t.kind === 'subtitle' &&
      (t.language === null ? subtitles.size > 0 : subtitles.has(t.language) || (t.forced && spoken.has(t.language)))
  )
  const kept = new Set([...keptAudio, ...keptSubtitles].map((t) => t.index))
  return tracks.filter((t) => kept.has(t.index)).map((t) => t.index)
}

/** Some audio or subtitle track would go with this choice. */
export function dropsSomething(tracks: readonly MediaTrack[], keep: readonly number[]): boolean {
  return tracks.some((t) => isChoosable(t) && !keep.includes(t.index))
}

/**
 * A choice that may be confirmed: it names only audio and subtitle tracks of this file, keeps at least one audio
 * track when the file has any, and changes something: drops a track, or (`renames`) gives the tracks clear names.
 */
export function canKeep(tracks: readonly MediaTrack[], keep: readonly number[], renames = false): boolean {
  const byIndex = new Map(tracks.map((t) => [t.index, t]))
  if (keep.some((i) => !byIndex.has(i) || !isChoosable(byIndex.get(i)!))) return false
  const hasAudio = tracks.some((t) => t.kind === 'audio')
  if (hasAudio && !keep.some((i) => byIndex.get(i)!.kind === 'audio')) return false
  return renames || dropsSomething(tracks, keep)
}

/** Every track the rewritten file holds, in file order: video and attached fonts always, plus the kept audio and subtitles. */
export function keptTracks(tracks: readonly MediaTrack[], keep: readonly number[]): MediaTrack[] {
  return tracks.filter((t) => t.kind === 'video' || t.kind === 'attachment' || (isChoosable(t) && keep.includes(t.index)))
}

/** Two files with the very same tracks (a season's episodes usually are): one choice fits both. */
export function sameTracks(a: readonly MediaTrack[], b: readonly MediaTrack[]): boolean {
  return (
    a.length === b.length &&
    a.every((t, i) => {
      const u = b[i]!
      return t.index === u.index && t.kind === u.kind && t.language === u.language && t.codec === u.codec && t.forced === u.forced
    })
  )
}

/**
 * Fills in the language of spoken tracks the file leaves unlabelled, from what the copy's release says it speaks
 * (its name, "[FR-JA]", or its page, in that order). Only when it cannot be a guess: the languages the release
 * names that no labelled track already speaks are exactly as many as the unlabelled tracks, and are given to them
 * in order. Anything else leaves the tracks as they are. `inferred` marks a language filled in here.
 */
export function inferLanguages(tracks: readonly MediaTrack[], releaseAudio: readonly string[] | null): MediaTrack[] {
  const audio = tracks.filter((t) => t.kind === 'audio')
  const unlabelled = audio.filter((t) => t.language === null)
  if (!releaseAudio || unlabelled.length === 0) return [...tracks]
  const labelled = new Set(audio.flatMap((t) => (t.language ? [t.language] : [])))
  const left = [...new Set(releaseAudio.map((l) => normalLanguage(l)).filter((l): l is string => l !== null && !labelled.has(l)))]
  if (left.length !== unlabelled.length) return [...tracks]
  const given = new Map(unlabelled.map((t, i) => [t.index, left[i]!]))
  return tracks.map((t) => (given.has(t.index) ? { ...t, language: given.get(t.index)!, inferred: true } : t))
}

/** Words a track's own name may carry that say what it is, kept in the clear name. */
const EXTRAS = {
  commentary: /\b(commentar(y|ies)|commentaire|kommentar|commentaar)\b/i,
  sdh: /\b(sdh|hearing[ -]impaired|cc|malentendants?)\b/i,
  signs: /\bsigns?\b/i,
  description: /\b(audio[ -]?descri\w*|descriptive|visually[ -]impaired|\bAD\b)\b/i
} as const
type Extra = keyof typeof EXTRAS | 'forced'

const EXTRA_WORDS: Record<Language, Record<Extra, string>> = {
  en: { commentary: 'Commentary', sdh: 'SDH', signs: 'Signs & Songs', description: 'Audio description', forced: 'Forced' },
  fr: { commentary: 'Commentaire', sdh: 'SDH', signs: 'Signs & Songs', description: 'Audiodescription', forced: 'Forcés' },
  de: { commentary: 'Kommentar', sdh: 'SDH', signs: 'Signs & Songs', description: 'Audiodeskription', forced: 'Erzwungen' },
  nl: { commentary: 'Commentaar', sdh: 'SDH', signs: 'Signs & Songs', description: 'Audiodescriptie', forced: 'Geforceerd' }
}

/** A language's own name in the app's language ("ja" in English → "Japanese"). */
export function languageLabel(code: string, appLanguage: Language): string {
  try {
    const name = new Intl.DisplayNames([appLanguage], { type: 'language' }).of(code)
    return name ? name.charAt(0).toLocaleUpperCase(appLanguage) + name.slice(1) : code.toUpperCase()
  } catch {
    return code.toUpperCase()
  }
}

/** "5.1(side)" → "5.1", "stereo" → "2.0", "mono" → "1.0"; null for anything else. */
function channelLabel(channels: string | null): string | null {
  if (!channels) return null
  if (channels === 'mono') return '1.0'
  if (channels === 'stereo') return '2.0'
  return /^(\d\.\d)/.exec(channels)?.[1] ?? null
}

/**
 * The clear name a kept track gets: its language in the app's language, the sound's channels, and what its old
 * name said it is ("English 5.1 – Commentary", "French – Forced"). Null when its language is unknown: such a
 * track keeps the name it has.
 */
export function clearName(track: MediaTrack, appLanguage: Language): string | null {
  if (!track.language || !isChoosable(track)) return null
  const words = EXTRA_WORDS[appLanguage]
  const extras: Extra[] = (Object.keys(EXTRAS) as (keyof typeof EXTRAS)[]).filter((k) => track.title !== null && EXTRAS[k].test(track.title))
  if (track.forced) extras.push('forced')
  const channels = track.kind === 'audio' ? channelLabel(track.channels) : null
  const head = [languageLabel(track.language, appLanguage), channels].filter(Boolean).join(' ')
  return [head, ...extras.map((e) => words[e])].join(' – ')
}

/** A track name made of release jargon, a site or a group ("AC3 5.1 @ 640 Kbps", "www.site.com", "x264-GRP"). */
const JARGON = /\b(x26[45]|h\.?26[45]|hevc|avc|aac|e?-?ac-?3|dd\+?|dts(-hd)?|truehd|atmos|flac|opus|mp3|kbps|\d{3,4}p|web-?(dl|rip)|blu-?ray|bdrip|remux)\b|@|www\.|\.(com|org|net|to)\b|-[A-Z0-9]{2,}$/i

/**
 * The file's tracks are worth naming again: a spoken language was only found from the release, or an audio or
 * subtitle track is named with release jargon.
 */
export function needsClearNames(tracks: readonly MediaTrack[]): boolean {
  return tracks.some((t) => isChoosable(t) && (t.inferred === true || (t.language !== null && t.title !== null && JARGON.test(t.title))))
}

/**
 * The spoken track players start with once only `kept` remain: the first in the language to hear that is not a
 * commentary, else the first kept one.
 */
export function firstAudio(kept: readonly MediaTrack[], audioLanguage: string | null): MediaTrack | null {
  const audio = kept.filter((t) => t.kind === 'audio')
  const plain = (t: MediaTrack) => !(t.title && EXTRAS.commentary.test(t.title)) && !(t.title && EXTRAS.description.test(t.title))
  return audio.find((t) => t.language === audioLanguage && plain(t)) ?? audio.find((t) => t.default) ?? audio[0] ?? null
}
