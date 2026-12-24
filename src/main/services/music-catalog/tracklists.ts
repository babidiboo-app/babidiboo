// An artist's albums with every official release's tracklist: what "albums with these songs" compares an album
// against. The same pages as the artist page's (one request per 100 releases, cached a day), read in one go.
import { releasePageUrl, type ReleasePage } from './artist'
import type { MusicHttp } from './client'

/** One official release of one of the artist's albums or EPs. */
export interface ReleaseTracklist {
  releaseId: string
  /** The album (release group) it is a release of. */
  albumId: string
  albumTitle: string
  /** The album's first release year, "" when unknown. */
  year: string
  /** This release's date, "" when unknown. */
  date: string
  /** Track titles, discs in order. */
  tracks: string[]
}

/** A prolific artist's releases run to many pages; past this many the rest is left out (1000 releases, about 10 s). */
export const TRACKLIST_PAGES = 10

const KEPT_TYPES = ['Album', 'EP']

export async function artistTracklists(http: MusicHttp, artistId: string): Promise<ReleaseTracklist[]> {
  const out: ReleaseTracklist[] = []
  let offset = 0
  for (let page = 0; page < TRACKLIST_PAGES; page++) {
    const answer = await http.json<ReleasePage>(releasePageUrl(artistId, offset))
    const got = answer?.releases ?? []
    for (const release of got) {
      const group = release['release-group']
      if (!group || !KEPT_TYPES.includes(group['primary-type'] ?? '')) continue
      const tracks = (release.media ?? []).flatMap((m) => (m.tracks ?? []).map((t) => t.title))
      if (tracks.length === 0) continue
      out.push({
        releaseId: release.id,
        albumId: group.id,
        albumTitle: group.title,
        year: (group['first-release-date'] ?? '').slice(0, 4),
        date: release.date ?? '',
        tracks
      })
    }
    offset += got.length
    if (got.length === 0 || offset >= (answer?.['release-count'] ?? 0)) break
  }
  return out
}
