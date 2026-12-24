// "Import from another service" (music only): a library exported from another music service is
// read on this computer (no account, no password), each line is matched to the music catalog, and
// the ticked ones go to Auto like any song or album.
import type { Mark } from './media'
import type { GrabTarget } from './releases'
import type { PictureUrl } from './music'

/** Services whose export file babidiboo reads; 'csv' = "Any other service" (Artist, Title, optional Album). */
export type ImportSource = 'spotify' | 'deezer' | 'amazon' | 'csv'

/** Where a line sits in the export: the saved albums, the liked songs, or one playlist. */
export type ImportGroup = 'albums' | 'liked' | 'playlist'

/** One line of the export, as the other service names it. */
export interface ImportItem {
  /** Stable within one file: same kind + artist + title + album → same key (a song in two playlists shares it). */
  key: string
  kind: 'album' | 'song'
  artist: string
  /** The album's title for an album; the song's title for a song. */
  title: string
  /** The song's album when the export says it; null for albums and when unknown. */
  album: string | null
  group: ImportGroup
  /** The playlist's name, for group 'playlist'; null otherwise. */
  playlist: string | null
  /** A song's length in seconds, when the link gave it (files do not). */
  durationSeconds?: number
}

export interface ImportFile {
  source: ImportSource
  /** In file order: albums, then liked songs, then each playlist's songs. Same song in two places = two items, one key. */
  items: ImportItem[]
}

/** Services whose song, album or playlist links the Music search box reads. */
export type LinkSource = 'spotify' | 'deezer' | 'youtubeMusic'

/**
 * What a pasted music link points at, read from the service. The link only names the music: it becomes a list
 * (`lists.start`) whose lines are matched to the catalog and fetched the usual way (torrents, then YouTube Music, per settings).
 * song: one 'song' item (album set when the service says it); album: one 'album' item; playlist: its songs in
 * playlist order, group 'playlist', `playlist` = `name`.
 */
export interface LinkContents {
  source: LinkSource
  kind: 'song' | 'album' | 'playlist'
  /** The song's, album's or playlist's name as the service shows it. */
  name: string
  items: ImportItem[]
  /** Playlist songs the service would not show without an account (Spotify lists the first 100 only); absent when none. */
  unread?: number
}

/** What the matcher needs of a line. */
export type ImportLine = Pick<ImportItem, 'kind' | 'artist' | 'title' | 'album'>

/** What the catalog found for one line. */
export type ImportMatch =
  | {
      /** 'found': same names; 'close': a name differs by a spelling slip or an edition word ("Reanimation (Bonus Edition)"). */
      status: 'found' | 'close'
      target: GrabTarget
      /** The catalog's names, shown under the service's for a close match. */
      title: string
      artist: string
      /** For a song: the album Auto takes it from. Null for an album. */
      album: string | null
      /** Album (release group) id, for "See the match" and the cover. */
      albumId: string
      /** The first credited artist's id, for a link to their page; empty when the catalog names none. */
      artistId: string
      coverUrl: PictureUrl | null
      /** Downloaded before (songs: that recording; albums: any of its songs = partly). */
      mark: Mark
    }
  /**
   * A song the catalog does not list, found on YouTube Music under the same names (and the same length when the
   * service gave one): Auto fetches that video, tagged with these names.
   */
  | {
      status: 'ytm'
      target: Extract<GrabTarget, { kind: 'ytmSong' }>
      title: string
      artist: string
      album: string | null
      /** Downloaded before, from that video. */
      mark: Mark
    }
  | { status: 'notFound' }
