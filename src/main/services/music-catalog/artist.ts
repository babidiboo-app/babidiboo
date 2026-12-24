// The artist page. Goal (SPEC): list what YouTube Music would show for the artist, i.e. every
// officially published release (live albums, remixes, compilations, released demos included) and no
// bootlegs. The album list comes first, from the artist's release groups as MusicBrainz's own site
// lists them (a few calls even for the biggest artists). The songs need track lists, which only the
// artist's official releases carry (at most 100 per call, paged until all are in, hundreds of calls
// for the biggest artists): those fill the Songs tab, each release group kept once and the tracks
// folded into one row per song. Until they are in, Popular comes from ListenBrainz's top list.
import type { AlbumKind, AlbumRow, ArtistView, BrowseSort, BrowseView, SongKind, SongRow } from '@shared/types'
import { albumKinds, mainAlbumKind, versionKind } from './kinds'
import { albumMark, rollUp, songMark, type HistoryIndex } from './marks'
import { MB, type LbTop, type MbArtist, type RG, type Release } from './musicbrainz'
import { artistAbout } from './search'
import { artistPictureUrl, coverUrl } from './pictures'
import { baseTitle, norm, playsKey } from './text'

export const PAGE_SIZE = 10
export const POPULAR_COUNT = 10

/** One album (release group) of the artist. */
export interface AlbumEntry {
  id: string
  title: string
  /** "Album", "EP" or "Single". */
  type: string
  /** Every kind the release carries; a plain album is just Studio. */
  kinds: AlbumKind[]
  kind: AlbumKind
  year: string
  date: string
  listens: number
  /** Recordings on the earliest official release: the tracklist the album page shows. */
  trackIds: string[]
}

/** One song of the artist (one version of it). */
export interface SongEntry {
  id: string
  title: string
  kind: SongKind
  /** Id of the original row this version sits under. */
  versionOf: string | null
  albumId: string
  album: string
  albumType: string
  date: string
  year: string
  listens: number
  lengthMs: number | null
  /** Every MusicBrainz recording that is this song, for download marks. */
  recordingIds: string[]
}

export interface ArtistModel {
  id: string
  name: string
  about: string
  active: string
  albums: AlbumEntry[]
  songs: SongEntry[]
  /** The album list is whole (the songs may still be coming). */
  albumsComplete: boolean
  /** ListenBrainz's most played songs, for Popular while the songs are still coming; null if it named none. */
  topSongs: SongEntry[] | null
}

/** What has been fetched so far for one artist. */
export interface Gathered {
  artist: MbArtist
  releases: Release[]
  groups: Map<string, RG>
  top: LbTop[]
  /** `top` is ListenBrainz's own top list (not plays asked release by release). */
  topKnown: boolean
  albumsComplete: boolean
  groupListens: Record<string, number>
}

export const emptyGathered = (artist: MbArtist): Gathered => ({ artist, releases: [], groups: new Map(), top: [], topKnown: false, albumsComplete: false, groupListens: {} })

const LISTED_TYPES = ['Album', 'Single', 'EP']

/** Adds one page of the artist's release groups (each kept once). */
export function addGroups(g: Gathered, page: RG[]): void {
  for (const group of page) if (LISTED_TYPES.includes(group['primary-type'] ?? '') && !g.groups.has(group.id)) g.groups.set(group.id, group)
}

/** Adds one page of browsed releases: only albums, EPs and singles count; each group is kept once. */
export function addReleases(g: Gathered, page: Release[]): void {
  for (const r of page) {
    const group = r['release-group']
    if (!group || !LISTED_TYPES.includes(group['primary-type'] ?? '')) continue
    if (!g.groups.has(group.id)) g.groups.set(group.id, group)
    g.releases.push(r)
  }
}

export interface ReleasePage {
  releases?: Release[]
  'release-count'?: number
}

export const releasePageUrl = (artistId: string, offset: number): string =>
  `${MB}/release?fmt=json&limit=100&offset=${offset}&artist=${artistId}&status=official&inc=release-groups+recordings`

export interface GroupPage {
  'release-groups'?: RG[]
  'release-group-count'?: number
}

/**
 * The artist's albums, EPs and singles as MusicBrainz's site lists them ("website-default": groups with
 * an official release). Matches what the official releases give within a live single or two (Linkin
 * Park: 139 vs 137) for a few calls instead of hundreds (The Beatles: 4 instead of 23+).
 */
export const groupPageUrl = (artistId: string, offset: number): string =>
  `${MB}/release-group?fmt=json&limit=100&offset=${offset}&artist=${artistId}&release-group-status=website-default&type=album|ep|single`

export function buildModel(g: Gathered): ArtistModel {
  const groupDate = (grp: RG) => grp['first-release-date'] ?? ''
  // Tracklist of each group: its earliest release (the one the album page opens).
  const tracklist = new Map<string, { date: string; ids: string[] }>()
  for (const rel of g.releases) {
    const id = rel['release-group']!.id
    const date = rel.date || '9999'
    const prev = tracklist.get(id)
    if (!prev || date < prev.date) tracklist.set(id, { date, ids: (rel.media ?? []).flatMap((m) => m.tracks ?? []).flatMap((t) => (t.recording ? [t.recording.id] : [])) })
  }

  const albums: AlbumEntry[] = [...g.groups.values()]
    .sort((x, y) => groupDate(y).localeCompare(groupDate(x)))
    .map((grp) => {
      const kinds = albumKinds(grp['secondary-types'])
      return {
        id: grp.id,
        title: grp.title,
        type: grp['primary-type'] ?? '',
        kinds,
        kind: mainAlbumKind(kinds),
        year: groupDate(grp).slice(0, 4),
        date: groupDate(grp),
        listens: g.groupListens[grp.id] ?? 0,
        trackIds: tracklist.get(grp.id)?.ids ?? []
      }
    })
  const albumById = new Map(albums.map((a) => [a.id, a]))

  // Plays of a song wherever it was played: ListenBrainz counts per recording, and one song has many
  // recordings (album, single, compilation…), so the song's number is its most-played recording.
  // Known quirk: ListenBrainz sometimes files a song's plays under a live take, so that version row
  // shows the song's count.
  const playsByTitle = new Map<string, number>()
  const playsById = new Map<string, number>()
  for (const s of g.top) {
    const n = s.total_listen_count ?? 0
    playsById.set(s.recording_mbid, Math.max(n, playsById.get(s.recording_mbid) ?? 0))
    if (n > (playsByTitle.get(playsKey(s.recording_name)) ?? 0)) playsByTitle.set(playsKey(s.recording_name), n)
  }

  // Songs tab: one row per song, however many releases carry it. A live take, a remix or a demo is a
  // different version and gets its own row, labelled, so the Filter can hide it.
  const songs = new Map<string, SongEntry & { onAlbum: boolean }>()
  for (const rel of g.releases) {
    const grp = rel['release-group']!
    const album = albumById.get(grp.id)!
    for (const track of (rel.media ?? []).flatMap((m) => m.tracks ?? [])) {
      const r = track.recording
      if (!r || r.video) continue
      const kind = versionKind(r, grp['secondary-types'])
      // Every live take of Numb is one "Numb · Live" row.
      const key = `${norm(r.title).replace(/\s+/g, '')}|${kind}`
      const plays = kind === 'Original' ? (playsByTitle.get(playsKey(r.title)) ?? 0) : (playsById.get(r.id) ?? 0)
      // File each song under the first studio album it came out on; else the first release of any kind.
      const isAlbum = album.type === 'Album' && album.kinds.length === 1 && album.kind === 'Studio'
      const prev = songs.get(key)
      const better = !prev || (isAlbum && !prev.onAlbum) || (isAlbum === prev.onAlbum && (album.date || '9999') < (prev.date || '9999'))
      const recordingIds = prev ? (prev.recordingIds.includes(r.id) ? prev.recordingIds : [...prev.recordingIds, r.id]) : [r.id]
      if (better || !prev) {
        songs.set(key, {
          id: r.id,
          title: r.title,
          kind,
          versionOf: null,
          albumId: album.id,
          album: album.title,
          albumType: album.type,
          date: album.date,
          year: album.year,
          listens: Math.max(plays, prev?.listens ?? 0),
          lengthMs: track.length ?? r.length ?? null,
          recordingIds,
          onAlbum: isAlbum
        })
      } else {
        prev.recordingIds = recordingIds
        if (plays > prev.listens) prev.listens = plays
      }
    }
  }
  const list = [...songs.values()].map(({ onAlbum: _onAlbum, ...song }): SongEntry => song).sort((x, y) => y.listens - x.listens || x.title.localeCompare(y.title))
  // A version row points at the original it sits under.
  const originalOf = new Map<string, string>()
  for (const s of list) if (s.kind === 'Original' && !originalOf.has(baseTitle(s.title))) originalOf.set(baseTitle(s.title), s.id)
  for (const s of list) if (s.kind !== 'Original') s.versionOf = originalOf.get(baseTitle(s.title)) ?? null
  const life = g.artist['life-span']
  return {
    id: g.artist.id,
    name: g.artist.name,
    about: artistAbout(g.artist),
    active: [life?.begin, life?.ended ? life.end : ''].filter(Boolean).join(' – '),
    albums,
    songs: list,
    albumsComplete: g.albumsComplete,
    topSongs: g.topKnown ? topSongs(g.top, list, albums) : null
  }
}

/**
 * Popular straight from ListenBrainz's top list: originals only, one per title, most played first. A
 * song already gathered is taken as is; else its album is found by the name ListenBrainz gives.
 */
function topSongs(top: LbTop[], songs: SongEntry[], albums: AlbumEntry[]): SongEntry[] {
  const gathered = new Map<string, SongEntry>()
  for (const s of songs) if (s.kind === 'Original' && !gathered.has(playsKey(s.title))) gathered.set(playsKey(s.title), s)
  const albumByTitle = new Map<string, AlbumEntry>()
  // A title shared by several releases (an album and its single) names the oldest one.
  for (const a of [...albums].sort((x, y) => (x.date || '9999').localeCompare(y.date || '9999'))) if (!albumByTitle.has(norm(a.title))) albumByTitle.set(norm(a.title), a)
  const seen = new Set<string>()
  const rows: SongEntry[] = []
  for (const t of [...top].sort((x, y) => (y.total_listen_count ?? 0) - (x.total_listen_count ?? 0))) {
    const key = playsKey(t.recording_name)
    if (seen.has(key) || versionKind({ title: t.recording_name }) !== 'Original') continue
    seen.add(key)
    const listens = t.total_listen_count ?? 0
    const known = gathered.get(key)
    if (known) {
      rows.push({ ...known, listens: Math.max(known.listens, listens) })
      continue
    }
    const album = t.release_name ? albumByTitle.get(norm(t.release_name)) : undefined
    rows.push({
      id: t.recording_mbid,
      title: t.recording_name,
      kind: 'Original',
      versionOf: null,
      albumId: album?.id ?? '',
      album: album?.title ?? t.release_name ?? '',
      albumType: album?.type ?? '',
      date: album?.date ?? '',
      year: album?.year ?? '',
      listens,
      lengthMs: t.length ?? null,
      recordingIds: [t.recording_mbid]
    })
  }
  return rows
}

// ── Views ───────────────────────────────────────────────────────────────

export function songRow(model: ArtistModel, s: SongEntry, history: HistoryIndex): SongRow {
  return {
    id: s.id,
    title: s.title,
    kind: s.kind,
    versionOf: s.versionOf,
    artist: model.name,
    artistId: model.id,
    album: s.album,
    albumId: s.albumId,
    albumType: s.albumType,
    year: s.year,
    lengthMs: s.lengthMs,
    listens: s.listens,
    // A top song whose album is not known yet has no cover to show.
    coverUrl: s.albumId ? coverUrl(s.albumId) : null,
    mark: songMark(history, s.recordingIds)
  }
}

export function albumRow(model: ArtistModel, a: AlbumEntry, history: HistoryIndex): AlbumRow {
  return {
    id: a.id,
    title: a.title,
    artist: model.name,
    artistId: model.id,
    type: a.type,
    kind: a.kind,
    year: a.year,
    listens: a.listens,
    coverUrl: coverUrl(a.id),
    mark: albumMark(history, a.id, a.trackIds)
  }
}

/** The albums tab holds albums and EPs; a single's songs are in Songs. */
export const albumsTab = (model: ArtistModel): AlbumEntry[] => model.albums.filter((a) => a.type !== 'Single')

export function artistView(model: ArtistModel, history: HistoryIndex, complete: boolean): ArtistView {
  // Popular songs = the top 10 originals of the Songs tab, so both tabs always agree. While the songs
  // are still coming, ListenBrainz's own top list stands in (the Songs tab is not open yet).
  const originals = model.songs.filter((s) => s.kind === 'Original')
  const popular = !complete && model.topSongs?.length ? model.topSongs : originals
  return {
    id: model.id,
    name: model.name,
    about: model.about,
    active: model.active,
    pictureUrl: artistPictureUrl(model.id),
    mark: rollUp(originals.map((s) => songMark(history, s.recordingIds))),
    popular: popular.slice(0, POPULAR_COUNT).map((s) => songRow(model, s, history)),
    albumCount: albumsTab(model).length,
    songCount: model.songs.length,
    albumsComplete: complete || model.albumsComplete,
    complete
  }
}

// ── Browse ──────────────────────────────────────────────────────────────

type Sortable = { title: string; date: string; listens: number }

/** Items with no known date go last when sorting by date. */
function compare(sort: BrowseSort): (a: Sortable, b: Sortable) => number {
  const byTitle = (a: Sortable, b: Sortable) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true })
  const byListens = (a: Sortable, b: Sortable) => b.listens - a.listens
  const dated = (dir: 1 | -1) => (a: Sortable, b: Sortable) => {
    if (!a.date !== !b.date) return a.date ? -1 : 1
    return dir * a.date.localeCompare(b.date) || byListens(a, b) || byTitle(a, b)
  }
  switch (sort) {
    case 'newest':
      return dated(-1)
    case 'oldest':
      return dated(1)
    case 'az':
      return (a, b) => byTitle(a, b) || byListens(a, b)
    case 'popular':
      return (a, b) => byListens(a, b) || b.date.localeCompare(a.date) || byTitle(a, b)
  }
}

export interface BrowseInput {
  tab: 'albums' | 'songs'
  sort: BrowseSort
  hiddenKinds: string[]
  offset: number
}

export function browse(model: ArtistModel, history: HistoryIndex, input: BrowseInput): BrowseView {
  const hidden = new Set(input.hiddenKinds)
  const items: { item: SongEntry | AlbumEntry; kinds: string[] }[] =
    input.tab === 'songs' ? model.songs.map((item) => ({ item, kinds: [item.kind] })) : albumsTab(model).map((item) => ({ item, kinds: item.kinds }))
  // One count per kind present in the tab, filter or not; a release carrying two kinds counts in both.
  const kindCounts: Record<string, number> = {}
  for (const { kinds } of items) for (const k of kinds) kindCounts[k] = (kindCounts[k] ?? 0) + 1
  // Unticking a kind hides every release carrying it.
  const visible = items.filter(({ kinds }) => !kinds.some((k) => hidden.has(k))).map(({ item }) => item)
  visible.sort(compare(input.sort))
  const page = visible.slice(input.offset, input.offset + PAGE_SIZE)
  return {
    tab: input.tab,
    songs: input.tab === 'songs' ? (page as SongEntry[]).map((s) => songRow(model, s, history)) : [],
    albums: input.tab === 'albums' ? (page as AlbumEntry[]).map((a) => albumRow(model, a, history)) : [],
    total: visible.length,
    hasMore: input.offset + page.length < visible.length,
    nextOffset: input.offset + page.length,
    kindCounts,
    hiddenKinds: input.hiddenKinds
  }
}
