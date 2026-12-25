// What was downloaded before, read from the history table (SPEC Library model).
import type { Db } from '../../db/database'

export interface History {
  movieDownloaded(tmdbId: number): boolean
  /** "season:episode" keys of every downloaded episode of the show. */
  episodes(tmdbId: number): Set<string>
  songDownloaded(recordingId: string, albumId: string): boolean
  /** Recording ids downloaded from that album. */
  albumSongs(albumId: string): Set<string>
  /** The volumes downloaded of a series to read; null in it = the book itself, for one on its own. */
  bookVolumes(bookId: string): Set<number | null>
  audiobookDownloaded(bookId: string): boolean
}

export const episodeKey = (season: number, episode: number): string => `${season}:${episode}`

export function createHistory(db: Db): History {
  const movie = db.prepare("SELECT 1 AS x FROM history WHERE item_kind = 'movie' AND tmdb_id = ? LIMIT 1")
  const episodes = db.prepare("SELECT DISTINCT season, episode FROM history WHERE item_kind = 'episode' AND tmdb_id = ?")
  const song = db.prepare("SELECT 1 AS x FROM history WHERE item_kind = 'song' AND recording_id = ? AND album_id = ? LIMIT 1")
  const album = db.prepare("SELECT DISTINCT recording_id FROM history WHERE item_kind = 'song' AND album_id = ?")
  const book = db.prepare("SELECT DISTINCT volume FROM history WHERE item_kind = 'book' AND audio = 0 AND book_id = ?")
  const audiobook = db.prepare("SELECT 1 AS x FROM history WHERE item_kind = 'book' AND audio = 1 AND book_id = ? LIMIT 1")

  return {
    movieDownloaded: (tmdbId) => movie.get(tmdbId) !== undefined,
    episodes(tmdbId) {
      const rows = episodes.all(tmdbId) as { season: number; episode: number }[]
      return new Set(rows.map((r) => episodeKey(r.season, r.episode)))
    },
    songDownloaded: (recordingId, albumId) => song.get(recordingId, albumId) !== undefined,
    albumSongs(albumId) {
      const rows = album.all(albumId) as { recording_id: string }[]
      return new Set(rows.map((r) => r.recording_id))
    },
    bookVolumes(bookId) {
      const rows = book.all(bookId) as { volume: number | null }[]
      return new Set(rows.map((r) => r.volume))
    },
    audiobookDownloaded: (bookId) => audiobook.get(bookId) !== undefined
  }
}
