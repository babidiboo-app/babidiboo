import { BOOK_LANGUAGES, languageRequestProblem, type BookLanguage, type GrabTarget, type LanguageRequest } from '@shared/types'

// The Interactive screen is opened with nav.go('interactive', params). The target rides as a JSON
// string so every kind (movie, season, episode, song, album, book, volume) uses one shape.
export interface InteractiveParams {
  target: string
  /** Shown above the list while it loads. */
  title?: string
  /** Screen that opened the list; names the Back button. */
  from?: string
  /** JSON LanguageRequest: the languages a run of Auto searched for; absent = the saved ones. */
  languages?: string
}

export function interactiveParams(target: GrabTarget, extra: { title?: string; from?: string; languages?: LanguageRequest } = {}): Record<string, string> {
  return {
    target: JSON.stringify(target),
    ...(extra.title ? { title: extra.title } : {}),
    ...(extra.from ? { from: extra.from } : {}),
    ...(extra.languages ? { languages: JSON.stringify(extra.languages) } : {})
  }
}

/** Reads the languages back from nav params; null when absent or not a request main would take (the saved ones then). */
export function parseLanguages(raw: unknown): LanguageRequest | null {
  if (typeof raw !== 'string') return null
  try {
    const value = JSON.parse(raw) as LanguageRequest
    return Array.isArray(value?.audio) && Array.isArray(value.subtitles) && languageRequestProblem(value) === null ? value : null
  } catch {
    return null
  }
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const isBookLanguage = (v: unknown): v is BookLanguage => (BOOK_LANGUAGES as readonly unknown[]).includes(v)

/** Reads a target back from nav params; null when it is missing or malformed. */
export function parseTarget(raw: unknown): GrabTarget | null {
  if (typeof raw !== 'string') return null
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const v = value as Record<string, unknown>
  switch (v.kind) {
    case 'movie':
    case 'show':
      return isId(v.tmdbId) ? { kind: v.kind, tmdbId: v.tmdbId } : null
    case 'season':
      return isId(v.tmdbId) && isId(v.season) ? { kind: 'season', tmdbId: v.tmdbId, season: v.season } : null
    case 'episode':
      return isId(v.tmdbId) && isId(v.season) && isId(v.episode)
        ? { kind: 'episode', tmdbId: v.tmdbId, season: v.season, episode: v.episode }
        : null
    case 'song':
      return isText(v.recordingId) && isText(v.albumId) ? { kind: 'song', recordingId: v.recordingId, albumId: v.albumId } : null
    case 'album':
      return isText(v.albumId) ? { kind: 'album', albumId: v.albumId } : null
    case 'book':
      return isText(v.bookId)
        ? {
            kind: 'book',
            bookId: v.bookId,
            ...(isBookLanguage(v.language) ? { language: v.language } : {}),
            ...(v.audio === true ? { audio: true } : {})
          }
        : null
    case 'bookSeries':
      return isText(v.bookId) ? { kind: 'bookSeries', bookId: v.bookId, ...(isBookLanguage(v.language) ? { language: v.language } : {}) } : null
    case 'bookVolume':
      // A series may start at volume 0.
      return isText(v.bookId) && (v.volume === 0 || isId(v.volume))
        ? { kind: 'bookVolume', bookId: v.bookId, volume: v.volume, ...(isBookLanguage(v.language) ? { language: v.language } : {}) }
        : null
    default:
      return null
  }
}
