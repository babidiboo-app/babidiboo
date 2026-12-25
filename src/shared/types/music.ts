// Music as the screens show it. Built by the music catalog service (src/main/services/music-catalog;
// see SPEC › Music), with marks from download history. Ids are MusicBrainz ids:
// a song id is a recording id, an album id is a release-group id, an artist id is an artist id.
import type { Mark } from './media'

export type SongKind = 'Original' | 'Live' | 'Remix' | 'Demo' | 'Other version'
export const SONG_KINDS: readonly SongKind[] = ['Original', 'Live', 'Remix', 'Demo', 'Other version']

export type AlbumKind =
  | 'Studio'
  | 'Live'
  | 'Remix'
  | 'DJ-mix'
  | 'Demo'
  | 'Mixtape'
  | 'Soundtrack'
  | 'Compilation'
  | 'Other'
export const ALBUM_KINDS: readonly AlbumKind[] = [
  'Studio',
  'Live',
  'Remix',
  'DJ-mix',
  'Demo',
  'Mixtape',
  'Soundtrack',
  'Compilation',
  'Other'
]

/** Artist-page tabs default: only originals; albums hide Live/Remix/Demo (SPEC L368-369). */
export const DEFAULT_HIDDEN_SONG_KINDS: readonly SongKind[] = ['Live', 'Remix', 'Demo', 'Other version']
export const DEFAULT_HIDDEN_ALBUM_KINDS: readonly AlbumKind[] = ['Live', 'Remix', 'Demo']

export type BrowseSort = 'popular' | 'newest' | 'oldest' | 'az'
export type ArtistTab = 'popular' | 'albums' | 'songs'

/**
 * URL of a small picture, served by the `babi-img:` protocol so the main process can fetch it
 * politely and cache it one day. Examples: `babi-img://music/cover/<albumId>`,
 * `babi-img://music/artist/<artistId>`. See src/main/app/protocol.ts.
 */
export type PictureUrl = string

export interface SongRow {
  id: string
  title: string
  kind: SongKind
  /** For a version row: id of the original row it sits under; null for originals. */
  versionOf: string | null
  artist: string
  artistId: string
  album: string
  albumId: string
  /** "Album", "EP", "Single". */
  albumType: string
  year: string
  lengthMs: number | null
  listens: number
  coverUrl: PictureUrl | null
  mark: Mark
}

export interface AlbumRow {
  id: string
  title: string
  artist: string
  artistId: string
  type: string
  kind: AlbumKind
  year: string
  listens: number
  coverUrl: PictureUrl | null
  mark: Mark
}

export interface ArtistRow {
  id: string
  name: string
  /** Short "about" line (MusicBrainz disambiguation, type, country). */
  about: string
  listens: number
  pictureUrl: PictureUrl | null
  mark: Mark
}

export interface MusicSearch {
  query: string
  songs: SongRow[]
  albums: AlbumRow[]
  artists: ArtistRow[]
  /** Bare title or bare artist: show the hint line asking to add the artist. */
  needsArtistHint: boolean
  /** The list the screen shows first: the one holding the exact answer (the artist when the query is an artist). */
  lead: 'songs' | 'albums' | 'artists'
}

/**
 * The Music tab before any search. 'history': albums by artists like the ones the user downloaded most,
 * and those artists; 'popular': this week's most played albums and artists on ListenBrainz.
 * `complete` is false while it is still arriving (music.recommendedProgress carries the earlier snapshots).
 */
export interface MusicRecommended {
  basis: 'history' | 'popular'
  albums: AlbumRow[]
  artists: ArtistRow[]
  complete: boolean
}

/**
 * An album page's "Albums from artists like this one": the most played albums of artists like the
 * album's artist (`artistId`). `complete` is false while it is still arriving (music.albumsLikeProgress).
 */
export interface AlbumsLike {
  artistId: string
  albums: AlbumRow[]
  complete: boolean
}

/** Another album of the same artist that holds many of an album's songs, and that Auto can get. */
export interface AlbumAlternative {
  albumId: string
  title: string
  artist: string
  year: string
  kind: AlbumKind
  coverUrl: PictureUrl | null
  /** Where Auto found a whole copy of it: torrents are looked at first, YouTube Music only when they have none. */
  source: 'torrent' | 'youtubeMusic'
  /** The songs it shares with the album asked for, as that album names them, in its order. */
  shared: string[]
  sharedCount: number
  /** The album asked for's distinct songs. */
  wantedCount: number
  /** Its other tracks, not on the album asked for. */
  extraCount: number
}

/**
 * Auto found no whole copy of album `albumId`: the artist's other albums holding at least half its songs that can be
 * got, most shared first. `complete` is false while more are being checked (grab.albumAlternativesProgress).
 * `reason` says why the list stopped short: 'unreachable' when MusicBrainz or the sites could not be asked.
 */
export interface AlbumAlternatives {
  albumId: string
  albums: AlbumAlternative[]
  complete: boolean
  reason: 'unreachable' | null
}

export interface ArtistView {
  id: string
  name: string
  about: string
  /** "1996" or "1996 – 2017". */
  active: string
  pictureUrl: PictureUrl | null
  mark: Mark
  /** Exactly the top 10 originals by plays (fewer if the artist has fewer). */
  popular: SongRow[]
  albumCount: number
  songCount: number
  /** The Albums tab is whole (the songs may still be filling in). */
  albumsComplete: boolean
  /** false while the first slow load is still filling in (progress events carry newer snapshots). */
  complete: boolean
}

export interface BrowseView {
  tab: 'albums' | 'songs'
  songs: SongRow[]
  albums: AlbumRow[]
  /** Items matching the current kind filter. */
  total: number
  hasMore: boolean
  nextOffset: number
  /** Count of every kind present, filter or not. */
  kindCounts: Record<string, number>
  hiddenKinds: string[]
}

export interface SongAlbumChoice {
  id: string
  title: string
  type: string
  kind: AlbumKind
  year: string
  coverUrl: PictureUrl | null
  /** The album the song is filed under (shown as "original" in the album picker). */
  original: boolean
  /** This song was already downloaded from this album. */
  downloaded: boolean
}

export interface SongView {
  id: string
  title: string
  kind: SongKind
  artist: string
  /** `artist` without its guests, the name copies are looked for under; absent when it names none. */
  mainArtist?: string
  artistId: string
  lengthMs: number | null
  firstReleased: string
  listens: number
  coverUrl: PictureUrl | null
  mark: Mark
  albums: SongAlbumChoice[]
}

export interface AlbumTrackRow {
  disc: number
  /** As printed: "1", "A1". */
  number: string
  position: number
  title: string
  lengthMs: number | null
  recordingId: string
  listens: number
  mark: Mark
}

export interface AlbumView {
  id: string
  title: string
  artist: string
  /** As on SongView. */
  mainArtist?: string
  artistId: string
  type: string
  kind: AlbumKind
  year: string
  listens: number
  coverUrl: PictureUrl | null
  mark: Mark
  tracks: AlbumTrackRow[]
}
