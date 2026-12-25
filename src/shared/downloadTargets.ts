// Which download stands for which button. A button asks for a GrabTarget; the queue may hold finer
// rows for it (Auto on a season queues one row per episode), so main and the screens both match
// through the same rules: the pressed target (`asked`), the target it contains, or the files it holds.
import type { DownloadItemRef, GrabTarget } from './types'

type BookTarget = Extract<GrabTarget, { kind: 'book' }>

export function targetKey(t: GrabTarget): string {
  switch (t.kind) {
    case 'movie':
    case 'show':
      return `${t.kind}:${t.tmdbId}`
    case 'season':
      return `season:${t.tmdbId}:${t.season}`
    case 'episode':
      return `episode:${t.tmdbId}:${t.season}:${t.episode}`
    case 'song':
      return `song:${t.recordingId}:${t.albumId}`
    case 'album':
      return `album:${t.albumId}`
    case 'ytmSong':
      return `ytmSong:${t.videoId}`
    case 'book':
      return `book:${t.bookId}:${t.language ?? ''}${t.audio ? ':audio' : ''}`
    case 'bookSeries':
      return `bookSeries:${t.bookId}:${t.language ?? ''}`
    case 'bookVolume':
      return `bookVolume:${t.bookId}:${t.volume}:${t.language ?? ''}`
  }
}

/**
 * The album a song found on YouTube Music by its names is filed under in the download history: the catalog
 * has none for it, and the history wants one. Never a catalog id, so nothing asks the catalog about it.
 */
export const ytmAlbumId = (videoId: string): string => `ytm:${videoId}`

/** A button names no language: it stands for the book in whichever one was asked for. */
const sameLanguage = (a: { language?: string }, b: { language?: string }): boolean => !a.language || !b.language || a.language === b.language

/** The same for reading and listening: a button stands for both, a search asks for one of them. */
const sameBook = (a: BookTarget, b: BookTarget): boolean =>
  a.bookId === b.bookId && sameLanguage(a, b) && (!a.language || !b.language || Boolean(a.audio) === Boolean(b.audio))

/** True when a download asked for `asked` is also a download of `target` (the same thing, or the part of a show/season it holds). */
export function covers(asked: GrabTarget, target: GrabTarget): boolean {
  if (targetKey(asked) === targetKey(target)) return true
  // A song is the same song on whichever album it was asked for.
  if (asked.kind === 'song') return target.kind === 'song' && target.recordingId === asked.recordingId
  if (asked.kind === 'show') return (target.kind === 'season' || target.kind === 'episode') && target.tmdbId === asked.tmdbId
  if (asked.kind === 'season') return target.kind === 'episode' && target.tmdbId === asked.tmdbId && target.season === asked.season
  if (asked.kind === 'book') return target.kind === 'book' && sameBook(asked, target)
  if (asked.kind === 'bookVolume')
    return target.kind === 'bookVolume' && target.bookId === asked.bookId && target.volume === asked.volume && sameLanguage(asked, target)
  if (asked.kind === 'bookSeries')
    return (target.kind === 'bookSeries' || target.kind === 'bookVolume') && target.bookId === asked.bookId && sameLanguage(asked, target)
  return false
}

function holds(items: readonly DownloadItemRef[], target: GrabTarget): boolean {
  switch (target.kind) {
    case 'movie':
      return items.some((i) => i.kind === 'movie' && i.tmdbId === target.tmdbId)
    case 'episode':
      return items.some((i) => i.kind === 'episode' && i.tmdbId === target.tmdbId && i.season === target.season && i.episode === target.episode)
    case 'song':
      return items.some((i) => i.kind === 'song' && i.recordingId === target.recordingId)
    // The files do not say their language, so they only answer a button, which names none.
    case 'book':
      return !target.language && items.some((i) => i.kind === 'book' && i.bookId === target.bookId && i.volume === null)
    case 'bookVolume':
      return !target.language && items.some((i) => i.kind === 'book' && i.bookId === target.bookId && i.volume === target.volume)
    default:
      return false
  }
}

/** Does this download answer a press on `target`'s button? */
export function answers(row: { target: GrabTarget; items: readonly DownloadItemRef[] }, target: GrabTarget): boolean {
  return covers(row.target, target) || holds(row.items, target)
}
