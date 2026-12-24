// Search: one box for songs, albums and artists, run when the user presses Enter. Each list is a
// cleaned-up view of MusicBrainz ranked by ListenBrainz plays.
import { allowedTypos, numbersOf, typoCount } from '@shared/fuzzy'
import type { AlbumRow, ArtistRow, MusicSearch, SongRow } from '@shared/types'
import type { MusicHttp } from './client'
import { VERSION_WORDS, albumKinds, mainAlbumKind, pickRelease, versionKind, NOT_MUSIC_RELEASE } from './kinds'
import { popularity, topRecordings } from './listenbrainz'
import { albumMark, songMark, type HistoryIndex } from './marks'
import { MB, type Credit, type MbArtist, type RG, type Recording } from './musicbrainz'
import { artistPictureUrl, coverUrl } from './pictures'
import { baseTitle, creditName, lucene, nameGap, norm, sameName, significant, words } from './text'

// Release groups that are the artist's own main work.
const STUDIO_RG = '(primarytype:album OR primarytype:ep OR primarytype:single) AND -secondarytype:[* TO *] AND status:official'

// The artist's own albums and EPs: singles are songs here, and keeping them out leaves room for the
// popular albums of an artist with hundreds of singles inside MusicBrainz's 100-answer page.
const ALBUM_RG = '(primarytype:album OR primarytype:ep) AND -secondarytype:[* TO *] AND status:official'

export const SEARCH_ARTISTS = 5
export const SEARCH_ALBUMS = 5
export const SEARCH_SONGS = 10
export const MAX_QUERY_LENGTH = 200
/**
 * An artist whose name is the whole query is "the artist the user means" from this many plays up.
 * Below it the name is a look-alike: "hybrid theory" is Linkin Park's album long before it is a band
 * with 488 plays.
 */
export const DOMINANT_ARTIST_LISTENS = 10_000
/** How many of an artist's most played recordings are looked up to fill its song list. */
export const ARTIST_TOP_RECORDINGS = 50

/** "Rosalía", "ROSALIA " … one query as typed, trimmed and bounded. */
export const cleanQuery = (q: string): string => q.trim().replace(/\s+/g, ' ').slice(0, MAX_QUERY_LENGTH)

/**
 * How the words `have` spell a name's words, its short joining words aside: the words used and the
 * typos, as many as the name's length allows ("linkin parc" holds Linkin Park with one; "nums"
 * never holds Numb). Number words must be exact. Null when a word is missing.
 */
function holding(have: string[], name: string[]): { used: string[]; typos: number } | null {
  const budget = allowedTypos(name.join('').length)
  const used: string[] = []
  let typos = 0
  for (const w of significant(name)) {
    let best = ''
    let gap = Infinity
    for (const h of have) {
      const g = h === w ? 0 : numbersOf(h) || numbersOf(w) ? Infinity : typoCount(h, w)
      if (g < gap) {
        best = h
        gap = g
      }
    }
    typos += gap
    if (typos > budget) return null
    used.push(best)
  }
  return { used, typos }
}

/**
 * The query as MusicBrainz fuzzy terms ("bohemian~1 rapsody~1"), for one more try when the plain
 * lookup found nothing typed; null when the query is too short to carry a typo. Short and number
 * words stay exact.
 */
function fuzzyTerms(q: string): string | null {
  const ws = words(q)
  if (!allowedTypos(ws.join('').length) || !ws.some((w) => w.length > 3 && !numbersOf(w))) return null
  return ws.map((w) => (w.length > 3 && !numbersOf(w) ? `${lucene(w)}~1` : lucene(w))).join(' ')
}

/**
 * How many typos the query is from reading as "<title words> <artist name>" for this result, or
 * null when it does not. "blinding lights weeknd" + The Weeknd / "Blinding Lights" → 0.
 * "after hours" + the band After Hours / "Romantic After Hours" → null (nothing left for the title).
 */
export function artistAndTitleTypos(qWords: string[], artist: string, title: string): number | null {
  const artistWords = words(artist)
  const byArtist = artistWords.length > 0 ? holding(qWords, artistWords) : null
  if (!byArtist) return null
  // A version word ("numb live") is not part of the title: it picks which version goes first.
  const rest = qWords.filter((w) => !byArtist.used.includes(w) && !artistWords.includes(w) && !VERSION_WORDS.includes(w))
  // Short joining words need not match ("simon et garfunkel" names Simon & Garfunkel).
  const byTitle = rest.length > 0 ? holding(words(title), rest) : null
  return byTitle && byArtist.typos + byTitle.typos
}

export const artistAbout = (a: Pick<MbArtist, 'type' | 'country' | 'area' | 'disambiguation'>): string =>
  [a.type, a.area?.name ?? a.country, a.disambiguation].filter(Boolean).join(' · ')

/** An artist's names: its own and its aliases (BTS is "방탄소년단" in Korean, only an alias on MusicBrainz). */
const artistNames = (a: Pick<MbArtist, 'name' | 'aliases'>): string[] => [a.name, ...(a.aliases ?? []).map((alias) => alias.name)]

/** Every name each artist goes by, by id: a song credited "竹内まりや" is still Mariya Takeuchi's. */
export type ArtistNames = ReadonlyMap<string, string[]>

export const namesById = (artists: Pick<MbArtist, 'id' | 'name' | 'aliases'>[]): ArtistNames => new Map(artists.map((a) => [a.id, artistNames(a)]))

/** The names a result's artist goes by: as credited, plus every name of a credited artist the search knows. */
const creditNames = (credit: Credit | undefined, known: ArtistNames): string[] => [
  creditName(credit),
  ...(credit ?? []).flatMap((c) => known.get(c.artist.id) ?? [c.artist.name])
]

/**
 * How the artist fits the query: the typos to its closest name (the query itself, or a name the
 * query holds or that holds it), and whether that name is the query. Null when none fits.
 */
function artistFit(a: MbArtist, q: string, qWords: string[]): { typos: number; same: boolean } | null {
  let best: { typos: number; same: boolean } | null = null
  for (const name of artistNames(a)) {
    const nameWords = words(name)
    if (!nameWords.length) continue
    const gap = nameGap(name, q)
    const typos = gap ?? Math.min(holding(qWords, nameWords)?.typos ?? Infinity, holding(nameWords, qWords)?.typos ?? Infinity)
    if (typos === Infinity) continue
    if (!best || typos < best.typos || (typos === best.typos && gap !== null)) best = { typos, same: gap !== null }
  }
  return best
}

/**
 * The artists the query names, in MusicBrainz's order; `exact`: one is called that (by name or
 * alias, give or take a typo); `spelled`: one is called exactly that, no typo. One MusicBrainz
 * request, one more with fuzzy terms when none fits; their plays come next, in rankArtists.
 */
export async function matchArtists(http: MusicHttp, q: string): Promise<{ matched: MbArtist[]; exact: boolean; spelled: boolean }> {
  const qWords = words(q)
  // Keep artists whose name is the query, or is part of it ("blinding lights weeknd" → The Weeknd).
  // MusicBrainz's fuzzy scores alone put The Beatles first for "i'll be the one".
  const ask = async (query: string): Promise<{ a: MbArtist; fit: { typos: number; same: boolean } }[]> => {
    const data = await http.json<{ artists?: MbArtist[] }>(`${MB}/artist?fmt=json&limit=25&query=${encodeURIComponent(query)}`)
    return (data?.artists ?? []).flatMap((a) => {
      const fit = artistFit(a, q, qWords)
      return fit ? [{ a, fit }] : []
    })
  }
  let fits = await ask(lucene(q))
  const loose = fuzzyTerms(q)
  if (!fits.length && loose) fits = await ask(loose)
  return { matched: fits.map(({ a }) => a), exact: fits.some(({ fit }) => fit.same), spelled: fits.some(({ fit }) => fit.same && fit.typos === 0) }
}

/** The matched artists best first (fewest typos, the query's own name, then plays); `named`: the first one is called that. */
export async function rankArtists(http: MusicHttp, q: string, matched: MbArtist[]): Promise<{ artists: ArtistRow[]; named: boolean }> {
  const qWords = words(q)
  const listens = await popularity(http, 'artist', matched.map((a) => a.id))
  const ranked = matched
    .map((a) => ({ a, fit: artistFit(a, q, qWords)!, listens: listens[a.id] ?? 0 }))
    .sort((x, y) => x.fit.typos - y.fit.typos || Number(y.fit.same) - Number(x.fit.same) || y.listens - x.listens)
    .slice(0, SEARCH_ARTISTS)
  return {
    // An artist's mark needs its whole song list; it is shown on the artist page, not here.
    artists: ranked.map(({ a, listens }) => ({ id: a.id, name: a.name, about: artistAbout(a), listens, pictureUrl: artistPictureUrl(a.id), mark: 'none' as const })),
    named: ranked[0]?.fit.same ?? false
  }
}

/**
 * The artists the query holds with something more ("numb linkin park", "mariya takeuchi plastic
 * love" for 竹内まりや by her alias). Only then is the lookup scoped to "title + artist" worth a
 * MusicBrainz request: a bare title cannot match it.
 */
export function artistsAndMore(qWords: string[], ids: string[], known: ArtistNames): string[] {
  return ids.filter((id) =>
    (known.get(id) ?? []).some((name) => {
      const artistWords = words(name)
      const held = artistWords.length > 0 ? holding(qWords, artistWords) : null
      return held !== null && qWords.some((w) => !held.used.includes(w) && !artistWords.includes(w) && !VERSION_WORDS.includes(w))
    })
  )
}

/** How few typos the query is from "<title> <artist>" under any of the artist's names, or null. */
const titleByTypos = (qWords: string[], names: string[], title: string): number | null =>
  names.reduce<number | null>((best, name) => {
    const typos = artistAndTitleTypos(qWords, name, title)
    return typos !== null && (best === null || typos < best) ? typos : best
  }, null)

/**
 * 0 for what the user typed: the title, the artist's name, or title + artist (short joining words
 * aside); 1 for the same off by a typo; 2 for the rest of what MusicBrainz matched on loose words
 * ("Linkin Park (medley)"). Rows rank by this first, then by plays.
 */
function relevance(qWords: string[], q: string, artists: string[], title: string): 0 | 1 | 2 {
  const typos = [nameGap(title, q), ...artists.map((a) => nameGap(a, q)), titleByTypos(qWords, artists, title)].filter((n): n is number => n !== null)
  return !typos.length ? 2 : Math.min(...typos) === 0 ? 0 : 1
}

async function albumRows(http: MusicHttp, history: HistoryIndex, groups: RG[], tier: (g: RG) => number): Promise<AlbumRow[]> {
  const listens = await popularity(http, 'release-group', groups.map((g) => g.id))
  return groups
    .map((g) => ({
      tier: tier(g),
      row: {
        id: g.id,
        title: g.title,
        artist: creditName(g['artist-credit']),
        artistId: g['artist-credit']?.[0]?.artist.id ?? '',
        type: g['primary-type'] ?? '',
        kind: mainAlbumKind(albumKinds(g['secondary-types'])),
        year: (g['first-release-date'] ?? '').slice(0, 4),
        listens: listens[g.id] ?? 0,
        coverUrl: coverUrl(g.id),
        // No track list here: any download from the album reads as partly.
        mark: albumMark(history, g.id, [])
      } satisfies AlbumRow
    }))
    .sort((a, b) => a.tier - b.tier || b.row.listens - a.row.listens)
    .slice(0, SEARCH_ALBUMS)
    .map(({ row }) => row)
}

/**
 * `scoped`: the artists the query holds with a title, whose works are tried first. `forgive`: when
 * nothing found is what was typed, MusicBrainz is asked once more with fuzzy terms.
 */
export async function searchAlbums(http: MusicHttp, history: HistoryIndex, q: string, known: ArtistNames, scoped: string[], forgive: boolean): Promise<AlbumRow[]> {
  const qWords = words(q)
  const t = lucene(q)
  const tier = (g: RG): number => relevance(qWords, q, creditNames(g['artist-credit'], known), g.title)
  let groups: RG[] = []
  // Step 1: query holds album + artist ("after hours weeknd"), by the artist's id: its name may be
  // in another script than the one typed.
  if (scoped.length) {
    const answer = await http.json<{ 'release-groups'?: RG[] }>(`${MB}/release-group?fmt=json&limit=100&query=${encodeURIComponent(`releasegroup:(${t}) AND arid:(${scoped.join(' OR ')}) AND ${STUDIO_RG}`)}`)
    groups = (answer?.['release-groups'] ?? []).filter((g) => titleByTypos(qWords, creditNames(g['artist-credit'], known), g.title) !== null)
  }
  // Step 2: exact title, or everything by an artist with exactly that name ("rosalia").
  if (!groups.length) {
    const plain = await http.json<{ 'release-groups'?: RG[] }>(`${MB}/release-group?fmt=json&limit=100&query=${encodeURIComponent(`(releasegroup:"${t}" OR artist:"${t}") AND ${STUDIO_RG}`)}`)
    groups = plain?.['release-groups'] ?? []
  }
  // Step 3: nothing found is what was typed, maybe for a typo ("hybrid theroy").
  const loose = forgive ? fuzzyTerms(q) : null
  if (loose && !groups.some((g) => tier(g) < 2)) {
    const retry = await http.json<{ 'release-groups'?: RG[] }>(`${MB}/release-group?fmt=json&limit=100&query=${encodeURIComponent(`(releasegroup:(${loose}) OR artist:(${loose})) AND ${STUDIO_RG}`)}`)
    const more = retry?.['release-groups'] ?? []
    if (more.some((g) => tier(g) < 2)) groups = more
  }
  return albumRows(http, history, groups, tier)
}

/** An artist's own albums and EPs, most played first. */
export async function artistAlbums(http: MusicHttp, history: HistoryIndex, artist: ArtistRow): Promise<AlbumRow[]> {
  const answer = await http.json<{ 'release-groups'?: RG[] }>(`${MB}/release-group?fmt=json&limit=100&query=${encodeURIComponent(`arid:${artist.id} AND ${ALBUM_RG}`)}`)
  return albumRows(http, history, answer?.['release-groups'] ?? [], () => 0)
}

/** A song as the search ranks it, before it becomes a row. */
interface Candidate {
  id: string
  title: string
  artist: string
  artistId: string
  album: string
  albumId: string
  albumType: string
  year: string
  lengthMs: number | null
  listens: number
  kind: SongRow['kind']
}

function candidates(recordings: Recording[]): Candidate[] {
  const rows: Candidate[] = []
  for (const r of recordings) {
    if (r.video) continue
    const release = pickRelease(r.releases)
    const rg = release?.['release-group']
    if (!release || !rg || NOT_MUSIC_RELEASE.includes(rg['primary-type'] ?? '')) continue
    rows.push({
      id: r.id,
      title: r.title,
      artist: creditName(r['artist-credit']),
      artistId: r['artist-credit']?.[0]?.artist.id ?? '',
      album: rg.title,
      albumId: rg.id,
      albumType: rg['primary-type'] ?? '',
      year: (release.date ?? '').slice(0, 4),
      lengthMs: r.length ?? null,
      listens: 0,
      kind: versionKind(r, rg['secondary-types'])
    })
  }
  return rows
}

/**
 * Many MusicBrainz recordings are the same song (album cut, single, remaster…): keep one row each.
 * Versions merge per kind too, so every live take of Numb is one "Numb · Live" row.
 */
export function mergeSameSong(rows: Candidate[]): Candidate[] {
  const best = new Map<string, Candidate>()
  for (const row of rows) {
    const key = `${baseTitle(row.title)}|${row.artistId}|${row.kind}`
    const prev = best.get(key)
    if (!prev) {
      best.set(key, { ...row })
      continue
    }
    const preferNew = (row.albumType === 'Album' && prev.albumType !== 'Album') || (row.albumType === prev.albumType && row.year !== '' && row.year < (prev.year || '9999'))
    best.set(key, { ...(preferNew ? row : prev), listens: prev.listens + row.listens })
  }
  return [...best.values()]
}

/**
 * Top 10 songs (relevant ones first, then by plays), each followed by its other versions (most
 * played first), labelled. A version the user typed ("numb live") goes above the original.
 */
function songRows(history: HistoryIndex, rows: Candidate[], qWords: string[], tier: (r: Candidate) => number): SongRow[] {
  const merged = mergeSameSong(rows)
  const songKey = (r: Candidate) => `${baseTitle(r.title)}|${r.artistId}`
  const originals = merged
    .filter((r) => r.kind === 'Original')
    .sort((a, b) => tier(a) - tier(b) || b.listens - a.listens)
    .slice(0, SEARCH_SONGS)
  const typed = (r: Candidate) => qWords.some((w) => norm(r.kind).includes(w))
  const ordered = originals.flatMap((o) => {
    const versions = merged.filter((r) => r.kind !== 'Original' && songKey(r) === songKey(o)).sort((a, b) => Number(typed(b)) - Number(typed(a)) || b.listens - a.listens)
    return [...versions.filter(typed).map((v) => ({ v, original: o })), { v: o, original: null }, ...versions.filter((v) => !typed(v)).map((v) => ({ v, original: o }))]
  })
  return ordered.map(({ v, original }): SongRow => ({
    id: v.id,
    title: v.title,
    kind: v.kind,
    versionOf: original ? original.id : null,
    artist: v.artist,
    artistId: v.artistId,
    album: v.album,
    albumId: v.albumId,
    albumType: v.albumType,
    year: v.year,
    lengthMs: v.lengthMs,
    listens: v.listens,
    coverUrl: coverUrl(v.albumId),
    mark: songMark(history, [v.id])
  }))
}

/**
 * `scoped`: the artists the query holds with a title, whose songs are tried first. `forgive`: when
 * nothing found is what was typed, MusicBrainz is asked once more with fuzzy terms.
 */
export async function searchSongs(http: MusicHttp, history: HistoryIndex, q: string, known: ArtistNames, scoped: string[], forgive: boolean): Promise<{ songs: SongRow[]; needsArtistHint: boolean }> {
  const qWords = words(q)
  const t = lucene(q)
  const names = (r: Pick<Candidate, 'artist' | 'artistId'>): string[] => [r.artist, ...(known.get(r.artistId) ?? [])]
  const tier = (r: Candidate): number => relevance(qWords, q, names(r), r.title)
  let found: Recording[] = []
  // Step 1: the query may hold both song and artist ("blinding lights weeknd"), by the artist's id:
  // Plastic Love is credited "竹内まりや" when typed "mariya takeuchi plastic love".
  if (scoped.length) {
    const answer = await http.json<{ recordings?: Recording[] }>(`${MB}/recording?fmt=json&limit=100&query=${encodeURIComponent(`recording:(${t}) AND arid:(${scoped.join(' OR ')}) AND status:official`)}`)
    found = (answer?.recordings ?? []).filter((r) => titleByTypos(qWords, creditNames(r['artist-credit'], known), r.title) !== null)
  }
  const artistAndTitle = found.length > 0

  // Step 2: exact title, or songs by an artist with exactly that name ("rosalia"), ranked by plays.
  // A bare title ("blinding lights") brings covers first: the page then hints to add the artist.
  if (!artistAndTitle) {
    const plain = await http.json<{ recordings?: Recording[] }>(`${MB}/recording?fmt=json&limit=100&query=${encodeURIComponent(`(recording:"${t}" OR artist:"${t}") AND status:official`)}`)
    found = plain?.recordings ?? []
  }

  let rows = candidates(found)
  // Step 3: nothing found is what was typed, maybe for a typo ("bohemian rapsody").
  const loose = forgive ? fuzzyTerms(q) : null
  if (loose && !rows.some((r) => tier(r) < 2)) {
    const retry = await http.json<{ recordings?: Recording[] }>(`${MB}/recording?fmt=json&limit=100&query=${encodeURIComponent(`(recording:(${loose}) OR artist:(${loose})) AND status:official`)}`)
    const more = candidates(retry?.recordings ?? [])
    if (more.some((r) => tier(r) < 2)) rows = more
  }
  const listens = await popularity(http, 'recording', rows.map((r) => r.id))
  for (const row of rows) row.listens = listens[row.id] ?? 0
  const songs = songRows(history, rows, qWords, tier)
  const needsArtistHint = !artistAndTitle && !songs.some((s) => names(s).some((n) => sameName(n, q)))
  return { songs, needsArtistHint }
}

/**
 * An artist's most played songs. ListenBrainz already ranks the artist's recordings by plays; one
 * MusicBrainz lookup by id gives each its albums. No title search, so a song merely named after the
 * artist ("Linkin Park (medley)") never shows up. When ListenBrainz will not rank them, the artist's
 * official recordings are ranked by their own plays instead.
 */
async function artistSongs(http: MusicHttp, history: HistoryIndex, artist: ArtistRow): Promise<SongRow[]> {
  const top = await topRecordings(http, artist.id)
  if (!top) {
    const answer = await http.json<{ recordings?: Recording[] }>(`${MB}/recording?fmt=json&limit=100&query=${encodeURIComponent(`arid:${artist.id} AND status:official`)}`)
    const rows = candidates(answer?.recordings ?? [])
    const listens = await popularity(http, 'recording', rows.map((r) => r.id))
    for (const row of rows) row.listens = listens[row.id] ?? 0
    return songRows(history, rows, [], () => 0)
  }
  const ids = top.slice(0, ARTIST_TOP_RECORDINGS).map((t) => t.recording_mbid)
  if (!ids.length) return []
  const answer = await http.json<{ recordings?: Recording[] }>(`${MB}/recording?fmt=json&limit=${ids.length}&query=${encodeURIComponent(`rid:(${ids.join(' OR ')})`)}`)
  const plays = new Map(top.map((t) => [t.recording_mbid, t.total_listen_count ?? 0]))
  const rows = candidates(answer?.recordings ?? [])
  for (const row of rows) row.listens = plays.get(row.id) ?? 0
  return songRows(history, rows, [], () => 0)
}

type Lead = MusicSearch['lead']

/**
 * What the screen shows first: the list holding the answer to what was typed (give or take a typo).
 * Among those answers (an artist named so, a song or album titled so, "title artist"), the most
 * played leads, so "hybrid theory" opens on the album, not on a band of 488 plays. None: songs.
 */
export function leadSection(q: string, found: Pick<MusicSearch, 'songs' | 'albums' | 'artists'>, known: ArtistNames = new Map()): Lead {
  const qWords = words(q)
  const artist = found.artists.find((a) => (known.get(a.id) ?? [a.name]).some((n) => sameName(n, q)))
  const song = found.songs.find((s) => relevance(qWords, q, [s.artist, ...(known.get(s.artistId) ?? [])], s.title) < 2)
  const album = found.albums.find((a) => relevance(qWords, q, [a.artist, ...(known.get(a.artistId) ?? [])], a.title) < 2)
  let lead: Lead | null = null
  let most = -1
  for (const [section, listens] of [['artists', artist?.listens], ['songs', song?.listens], ['albums', album?.listens]] as const) {
    if (listens !== undefined && listens > most) {
      lead = section
      most = listens
    }
  }
  return lead ?? (found.songs.length ? 'songs' : found.albums.length ? 'albums' : 'artists')
}

/**
 * `onPartial` gets what has come so far each time a section arrives (the screen shows it at once);
 * the promise resolves with the whole answer.
 */
export async function search(http: MusicHttp, history: HistoryIndex, query: string, onPartial?: (partial: MusicSearch) => void): Promise<MusicSearch> {
  const q = cleanQuery(query)
  const found: MusicSearch = { query: q, songs: [], albums: [], artists: [], needsArtistHint: false, lead: 'songs' }
  if (!q) return found
  let lead: Lead | null = null
  const show = (): void => onPartial?.({ ...found, lead: lead ?? leadSection(q, found, known) })
  // Artists first: who the query names decides which lookups are worth a MusicBrainz request.
  const { matched, exact, spelled } = await matchArtists(http, q)
  const known = namesById(matched)
  const ranked = rankArtists(http, q, matched).then((answer) => {
    found.artists = answer.artists
    show()
    return answer
  })
  // Albums and songs for the words typed; independent of each other, the per-host queues keep the requests polite.
  const byWords = async (artists: Pick<ArtistRow, 'id'>[]): Promise<void> => {
    const scoped = artistsAndMore(words(q), artists.map((a) => a.id), known)
    await Promise.all([
      searchAlbums(http, history, q, known, scoped, !spelled).then((albums) => {
        found.albums = albums
        show()
      }),
      searchSongs(http, history, q, known, scoped, !spelled).then((songs) => {
        found.songs = songs.songs
        found.needsArtistHint = songs.needsArtistHint
        show()
      })
    ])
  }
  if (!exact) {
    // No artist is called exactly that: the songs and albums go to MusicBrainz now, while
    // ListenBrainz counts the artists' plays, instead of after.
    // Their plays are not in yet: the first artists MusicBrainz matched stand in for the shown ones.
    await Promise.all([ranked, byWords(matched.slice(0, SEARCH_ARTISTS))])
    return { ...found, lead: leadSection(q, found, known) }
  }
  const { artists, named } = await ranked
  const top = artists[0]
  if (top && named && top.listens >= DOMINANT_ARTIST_LISTENS) {
    // The query is an artist: its songs and albums, not whatever else MusicBrainz matched on the words.
    lead = 'artists'
    await Promise.all([
      artistSongs(http, history, top).then((songs) => {
        found.songs = songs
        show()
      }),
      artistAlbums(http, history, top).then((albums) => {
        found.albums = albums
        show()
      })
    ])
    return { ...found, lead }
  }
  await byWords(artists)
  return { ...found, lead: leadSection(q, found, known) }
}
