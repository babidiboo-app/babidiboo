// Shapes of the MusicBrainz (JSON web service v2) and ListenBrainz (API v1) fields we read, and the
// addresses we call.
export const MB = 'https://musicbrainz.org/ws/2'
export const LB = 'https://api.listenbrainz.org/1'
// TheAudioDB's public free key (published on its API page; 30 requests a minute).
export const AUDIODB = 'https://www.theaudiodb.com/api/v1/json/123'
export const COVER_ART = 'https://coverartarchive.org'
export const FANART = 'https://webservice.fanart.tv/v3/music'

export type Credit = { name: string; joinphrase?: string; artist: { id: string; name: string } }[]

export interface RG {
  id: string
  title: string
  score?: number
  'primary-type'?: string
  'secondary-types'?: string[]
  'first-release-date'?: string
  'artist-credit'?: Credit
  releases?: Release[]
}

export interface Track {
  number: string
  title: string
  length?: number | null
  recording?: Recording
  'artist-credit'?: Credit
}

export interface Release {
  id: string
  title: string
  status?: string
  date?: string
  'release-group'?: RG
  /** On a recording's releases, sent when the release is credited to someone else (a soundtrack's composer). */
  'artist-credit'?: Credit
  media?: { position: number; tracks?: Track[] }[]
}

export interface Recording {
  id: string
  title: string
  length?: number | null
  video?: boolean
  disambiguation?: string
  'artist-credit'?: Credit
  releases?: Release[]
  'first-release-date'?: string
}

export interface MbArtist {
  id: string
  name: string
  score: number
  disambiguation?: string
  country?: string
  type?: string
  area?: { name: string }
  'life-span'?: { begin?: string; end?: string; ended?: boolean }
  relations?: { type: string; url?: { resource: string } }[]
  /** Other names (other scripts, spellings); the artist search sends them. */
  aliases?: { name: string }[]
}

export interface LbCount {
  recording_mbid?: string
  release_group_mbid?: string
  artist_mbid?: string
  total_listen_count?: number | null
}

export interface LbTop {
  recording_mbid: string
  recording_name: string
  release_name?: string
  total_listen_count?: number
  /** Milliseconds. */
  length?: number
}
