// What kind of song or album a MusicBrainz entry is, in the words the screens use.
import type { AlbumKind, SongKind } from '@shared/types'
import { ALBUM_KINDS } from '@shared/types'
import { norm } from './text'
import type { Recording, Release } from './musicbrainz'

// Song versions nobody means unless they typed the word.
export const VERSION_WORDS = ['live', 'remix', 'instrumental', 'acapella', 'a cappella', 'karaoke', 'demo', 'sped up', 'slowed', 'acoustic', 'edit', 'mix', 'version', 'cover']
// Release kinds that are not the artist's own studio work (soundtrack is kept: film songs live there).
export const NON_STUDIO = ['Compilation', 'Live', 'Remix', 'DJ-mix', 'Mixtape/Street', 'Demo', 'Interview', 'Spokenword', 'Audiobook', 'Audio drama', 'Field recording']
// Release kinds that never hold the song as people know it (music videos, radio/TV broadcasts).
export const NOT_MUSIC_RELEASE = ['Other', 'Broadcast']

const SECONDARY_TO_KIND: Record<string, AlbumKind> = {
  live: 'Live',
  remix: 'Remix',
  'dj-mix': 'DJ-mix',
  demo: 'Demo',
  'mixtape/street': 'Mixtape',
  soundtrack: 'Soundtrack',
  compilation: 'Compilation'
}

/** Every kind a release group carries ("Live" + "Compilation"); a plain album is just Studio. */
export function albumKinds(secondaryTypes: string[] = []): AlbumKind[] {
  if (secondaryTypes.length === 0) return ['Studio']
  const kinds = new Set(secondaryTypes.map((t) => SECONDARY_TO_KIND[t.toLowerCase()] ?? 'Other'))
  return ALBUM_KINDS.filter((k) => kinds.has(k))
}

/** The one kind shown on a row: the first non-studio kind in the screens' order. */
export const mainAlbumKind = (kinds: AlbumKind[]): AlbumKind => kinds[0] ?? 'Studio'

/** "Original" for the song as people know it, else which other version it is. */
export function versionKind(r: Pick<Recording, 'title' | 'disambiguation'>, releaseKinds: string[] = []): SongKind {
  const text = norm(`${r.title} ${r.disambiguation ?? ''}`)
  if (/\b(original|album) version\b/.test(text)) return 'Original'
  if (/\blive\b/.test(text) || releaseKinds.includes('Live')) return 'Live'
  if (/\b(remix|mix|reanimation)\b/.test(text)) return 'Remix'
  if (/\bdemo\b/.test(text)) return 'Demo'
  if (/\b(instrumental|acapella|a cappella|karaoke|acoustic|edit|version|intro|sped up|slowed)\b/.test(text)) return 'Other version'
  return 'Original'
}

/**
 * MusicBrainz files a concert take under the album it was bonus on, with the hint only in the
 * note ("live, 2010-11-07: MTV EMA…"), and music videos as separate recordings. The song page
 * drops both when gathering the albums a song is on.
 */
export function isOtherVersion(r: Recording): boolean {
  if (r.video) return true
  const text = norm(`${r.title} ${r.disambiguation ?? ''}`)
  return VERSION_WORDS.some((v) => text.includes(v)) && !/\b(original|album) version\b/.test(text)
}

/** Best home for a song: earliest official studio album, else single/EP, else soundtrack. */
export function pickRelease(releases: Release[] = []): Release | null {
  const rank = (r: Release) => {
    const rg = r['release-group']
    const sec = rg?.['secondary-types'] ?? []
    if (r.status && r.status !== 'Official') return 9
    if (sec.some((t) => NON_STUDIO.includes(t))) return 9
    if (rg?.['primary-type'] === 'Album' && sec.length === 0) return 0
    if (rg?.['primary-type'] === 'Single' || rg?.['primary-type'] === 'EP') return 1
    if (sec.includes('Soundtrack')) return 2
    return 3
  }
  const sorted = [...releases].sort((a, b) => rank(a) - rank(b) || (a.date ?? '9999').localeCompare(b.date ?? '9999'))
  const best = sorted[0]
  return best && rank(best) < 9 ? best : null
}
