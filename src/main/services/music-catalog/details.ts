// Song and album pages.
import { AppError } from '@shared/errors'
import type { AlbumTrackRow, AlbumView, SongAlbumChoice, SongView } from '@shared/types'
import type { MusicHttp } from './client'
import { NON_STUDIO, NOT_MUSIC_RELEASE, albumKinds, isOtherVersion, mainAlbumKind, pickRelease, versionKind } from './kinds'
import { popularity } from './listenbrainz'
import { albumMark, songMark, type HistoryIndex } from './marks'
import { MB, type RG, type Recording, type Release } from './musicbrainz'
import { coverUrl } from './pictures'
import { creditBeforeGuests, creditName, lucene, norm } from './text'

/**
 * The song page. `onPartial` gets the page as soon as the recording itself is known (its own albums,
 * no plays yet); the promise resolves with the whole page: every album the same song is on, and its plays.
 */
export async function songDetails(http: MusicHttp, history: HistoryIndex, id: string, onPartial?: (song: SongView) => void): Promise<SongView> {
  const r = await http.json<Recording>(`${MB}/recording/${id}?fmt=json&inc=artist-credits+releases+release-groups`)
  if (!r) throw new AppError('NOT_FOUND', `No song ${id}`)
  const artistId = r['artist-credit']?.[0]?.artist.id ?? ''
  onPartial?.(songView(history, id, r, artistId, [r], {}))
  // The same song exists as several MusicBrainz recordings (album cut, single, remaster…).
  // Gather all of them by this artist, then keep one entry per album (release group), never per edition.
  const same = artistId
    ? await http.json<{ recordings?: Recording[] }>(`${MB}/recording?fmt=json&limit=100&query=${encodeURIComponent(`recording:"${lucene(r.title)}" AND arid:${artistId} AND status:official`)}`)
    : null
  const title = norm(r.title)
  const sameSong = (same?.recordings ?? []).filter((x) => x.id !== r.id && norm(x.title) === title)
  const recordings = [r, ...sameSong]
  const listens = await popularity(http, 'recording', studioOnly(recordings).map((x) => x.id))
  return songView(history, id, r, artistId, recordings, listens)
}

/** A live take opened from an old link still shows the albums the song is known from. */
function studioOnly(recordings: Recording[]): Recording[] {
  const studio = recordings.filter((x) => !isOtherVersion(x))
  return studio.length > 0 ? studio : recordings.slice(0, 1)
}

/** The page for recording `r`, from the recordings of the same song known so far and their plays. */
function songView(history: HistoryIndex, id: string, r: Recording, artistId: string, known: Recording[], listens: Record<string, number>): SongView {
  const recordings = studioOnly(known)
  interface Choice {
    id: string
    title: string
    type: string
    secondary: string[]
    year: string
    rank: number
  }
  const choices = new Map<string, Choice>()
  for (const rec of recordings) {
    for (const rel of rec.releases ?? []) {
      const rg = rel['release-group']
      if (!rg || (rel.status && rel.status !== 'Official') || NOT_MUSIC_RELEASE.includes(rg['primary-type'] ?? '')) continue
      const sec = rg['secondary-types'] ?? []
      if (sec.some((t) => t !== 'Compilation' && t !== 'Soundtrack' && NON_STUDIO.includes(t))) continue
      // Studio album first, then single/EP, then soundtrack, then compilations.
      const rank = sec.includes('Compilation') ? 3 : sec.includes('Soundtrack') ? 2 : rg['primary-type'] === 'Album' ? 0 : 1
      const year = (rel.date ?? '').slice(0, 4)
      const prev = choices.get(rg.id)
      if (!prev || (year && (!prev.year || year < prev.year))) {
        choices.set(rg.id, { id: rg.id, title: rg.title, type: rg['primary-type'] ?? '', secondary: sec, year: year || prev?.year || '', rank })
      }
    }
  }
  const sorted = [...choices.values()].sort((a, b) => a.rank - b.rank || (a.year || '9999').localeCompare(b.year || '9999'))
  const recordingIds = recordings.map((x) => x.id)
  const downloadedFrom = (albumId: string) => recordingIds.some((rid) => history.byAlbum.get(albumId)?.has(rid))
  const albums: SongAlbumChoice[] = sorted.map((c, index) => ({
    id: c.id,
    title: c.title,
    type: c.type,
    kind: mainAlbumKind(albumKinds(c.secondary)),
    year: c.year,
    coverUrl: coverUrl(c.id),
    // First entry = the default home for a single-song download (original studio album).
    original: index === 0,
    downloaded: downloadedFrom(c.id)
  }))
  const home = pickRelease(r.releases)?.['release-group']
  return {
    id,
    title: r.title,
    kind: versionKind(r, home?.['secondary-types']),
    artist: creditName(r['artist-credit']),
    mainArtist: creditBeforeGuests(r['artist-credit']),
    artistId,
    lengthMs: r.length ?? null,
    // Earliest date across the studio recordings, not the one opened (a 2010 live take of a 2003 song).
    firstReleased: recordings.map((x) => x['first-release-date'] ?? '').filter(Boolean).sort()[0] ?? '',
    listens: recordings.reduce((sum, x) => sum + (listens[x.id] ?? 0), 0),
    coverUrl: albums[0]?.coverUrl ?? null,
    mark: songMark(history, recordingIds),
    albums
  }
}

export async function albumDetails(http: MusicHttp, history: HistoryIndex, id: string): Promise<AlbumView> {
  const rg = await http.json<RG>(`${MB}/release-group/${id}?fmt=json&inc=artist-credits+releases`)
  if (!rg) throw new AppError('NOT_FOUND', `No album ${id}`)
  // The album's own plays need only its id: asked while MusicBrainz sends the tracklist (another host),
  // so ListenBrainz's one-a-second pace does not hold the track plays after it.
  const albumPlays = popularity(http, 'release-group', [id])
  // Awaited below; this only keeps a failure from counting as unhandled meanwhile.
  albumPlays.catch(() => undefined)
  // The tracklist comes from one concrete release: the earliest official one.
  const official = (rg.releases ?? []).filter((r: Release) => r.status === 'Official')
  official.sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999'))
  const pick = official[0] ?? rg.releases?.[0]
  const rel = pick ? await http.json<Release>(`${MB}/release/${pick.id}?fmt=json&inc=recordings+artist-credits`) : null
  const tracks = (rel?.media ?? []).flatMap((m) =>
    (m.tracks ?? []).map((t) => ({ disc: m.position, number: t.number, title: t.title, lengthMs: t.length ?? null, recordingId: t.recording?.id ?? '' }))
  )
  const recordingIds = tracks.map((t) => t.recordingId).filter(Boolean)
  const [trackListens, albumListens] = await Promise.all([popularity(http, 'recording', recordingIds), albumPlays])
  const rows: AlbumTrackRow[] = tracks.map((t, index) => ({
    ...t,
    position: index + 1,
    listens: trackListens[t.recordingId] ?? 0,
    mark: t.recordingId && history.recordings.has(t.recordingId) ? 'downloaded' : 'none'
  }))
  const kinds = albumKinds(rg['secondary-types'])
  return {
    id,
    title: rg.title,
    artist: creditName(rg['artist-credit']),
    mainArtist: creditBeforeGuests(rg['artist-credit']),
    artistId: rg['artist-credit']?.[0]?.artist.id ?? '',
    type: rg['primary-type'] ?? '',
    kind: mainAlbumKind(kinds),
    year: (rg['first-release-date'] ?? '').slice(0, 4),
    listens: albumListens[id] ?? 0,
    coverUrl: coverUrl(id),
    mark: albumMark(history, id, recordingIds),
    tracks: rows
  }
}
