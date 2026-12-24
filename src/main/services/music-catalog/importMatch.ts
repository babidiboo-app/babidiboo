// "Import from another service": the catalog's song or album for one line of another service's
// export. One MusicBrainz search per line (title + artist; a song named on an album is asked on that
// album first, then on its own only if missed; a song credited to several artists and still missed is
// asked again under its first artist; a song still missed gets the wider searches of widerPicks),
// then the same tolerances as the
// download matchers: artists agree give or take a typo, titles agree exactly ('found') or
// by a typo or an edition word ('close'), and another version (live, remix…) is never the song.
import { typoGap } from '@shared/fuzzy'
import type { ImportLine, ImportMatch } from '@shared/types'
import { artistNames, artistsAgree, normalize, versionWords } from '../music-fetch/matching'
import type { MusicHttp } from './client'
import { NON_STUDIO, NOT_MUSIC_RELEASE } from './kinds'
import { albumMark, songMark, type HistoryIndex } from './marks'
import { MB, type MbArtist, type RG, type Recording, type Release } from './musicbrainz'
import { coverUrl } from './pictures'
import { creditName, lucene, nameGap } from './text'

/** Answers read per line: the match is among the first few, and a small page answers fast. */
export const IMPORT_SEARCH_LIMIT = 25

/**
 * The name without what other services add to it: bracketed groups ("(Bonus Edition)", "[Remastered
 * 2020]", "(feat. X)"), a " - …" tail ("- Live", "- 2003 Remaster") and a trailing "feat. …".
 * Falls back to the whole name when nothing else is left ("(Untitled)").
 */
export function bareTitle(title: string, fold: (text: string) => string = normalize): string {
  const bare = fold(
    title
      .replace(/\s*[([{][^)\]}]*[)\]}]\s*/g, ' ')
      .replace(/\s+[-–—]\s+.*$/, '')
      .replace(/\s(feat|ft|featuring)\b\.?.*$/i, ' ')
  )
  return bare || fold(title)
}

/**
 * The bare name as asked of MusicBrainz: normalized, but an apostrophe inside a word stays, since its
 * search splits "l'enfant" and "don't" there and knows no word "lenfant" or "dont".
 */
export const searchTitle = (title: string): string =>
  bareTitle(title, (text) =>
    text
      .split(/(?<=\p{L})['’‘`´ʼ](?=\p{L})/u)
      .map(normalize)
      .join("'")
  )

type Grade = { status: 'found' | 'close'; gap: number }

/**
 * 'found' for the same name (or, for songs, the same name once the tail is cut: "Numb - 2003
 * Remaster" is Numb); 'close' for an edition word or a typo ("In teh End"); null for another name
 * ("Nums" is not Numb, "Part 2" not "Part 1").
 */
function grade(found: string, wanted: string, tailIsSame: boolean): Grade | null {
  if (nameGap(found, wanted) === 0 || normalize(found) === normalize(wanted)) return { status: 'found', gap: 0 }
  const gap = nameGap(bareTitle(found), bareTitle(wanted))
  if (gap === null) return null
  return gap === 0 ? { status: tailIsSame ? 'found' : 'close', gap: 0 } : { status: 'close', gap: gap + 1 }
}

/** Version words the wanted text lacks ("live" on a found live take of a wanted studio song): another song. */
const addsVersion = (found: Set<string>, wanted: Set<string>): boolean => [...found].some((w) => !wanted.has(w))
/** Version words the wanted text has and the found one lacks: a weaker answer, kept if nothing better. */
const missesVersion = (found: Set<string>, wanted: Set<string>): number => [...wanted].filter((w) => !found.has(w)).length

/** Album first, then EP, single, the rest. */
const typeRank = (type: string | undefined): number => (type === 'Album' ? 0 : type === 'EP' ? 1 : type === 'Single' ? 2 : 3)

const isStudio = (rg: RG): boolean => !(rg['secondary-types'] ?? []).some((t) => NON_STUDIO.includes(t))

/** Releases whose group is a version of its own ("Live", "Remix") make every song on them that version. */
function releaseVersions(rg: RG): string[] {
  const sec = rg['secondary-types'] ?? []
  return [...(sec.includes('Live') ? ['live'] : []), ...(sec.includes('Remix') ? ['remix'] : [])]
}

interface SongPick {
  recording: Recording
  rg: RG
  grade: Grade
  /** On the album the export names, give or take an edition word or a slip ("Meteora (Bonus Edition)"). */
  onExportAlbum: boolean
  /** Sort key, smallest first. */
  rank: (number | string)[]
}

/**
 * A line that names its album asks MusicBrainz for the song on that album first: a well-known song has
 * dozens of live takes and compilations, and the studio recording can fall outside one search page
 * ("In the End" by Linkin Park). Without a hit on that album, the song is searched on its own.
 * A line crediting several artists ("Frankie Manning, Count Basie & His Orchestra") is asked again under
 * the first one alone when that finds nothing: MusicBrainz often credits the song to fewer of them. The
 * credit check stays on the whole line, where one side naming fewer artists still agrees.
 */
async function matchSong(http: MusicHttp, history: HistoryIndex, line: ImportLine): Promise<ImportMatch> {
  const title = `recording:(${lucene(searchTitle(line.title))})`
  const byCredit = (r: Recording): boolean => artistsAgree(line.artist, creditName(r['artist-credit']))
  const asked = async (artist: string): Promise<SongPick[]> => {
    const base = `${title} AND artist:(${lucene(artist)}) AND status:official`
    const onAlbum = line.album ? await songPicks(http, line, `${base} AND release:(${lucene(searchTitle(line.album))})`, byCredit) : []
    return onAlbum.some((p) => p.onExportAlbum) ? onAlbum : [...onAlbum, ...(await songPicks(http, line, base, byCredit))]
  }
  let picks = await asked(line.artist)
  const [first, ...others] = artistNames(line.artist)
  if (!picks.length && first && others.length > 0) picks = await asked(first)
  if (!picks.length) picks = await widerPicks(http, line, title, byCredit)
  const best = picks.sort((a, b) => compareRanks(a.rank, b.rank))[0]
  if (!best) return { status: 'notFound' }
  const { recording, rg } = best
  return {
    status: best.grade.status,
    target: { kind: 'song', recordingId: recording.id, albumId: rg.id },
    title: recording.title,
    artist: creditName(recording['artist-credit']),
    album: rg.title,
    albumId: rg.id,
    artistId: recording['artist-credit']?.[0]?.artist.id ?? '',
    coverUrl: coverUrl(rg.id),
    mark: songMark(history, [recording.id])
  }
}

/**
 * For a song the usual search missed, wider searches, each only when the one before found nothing:
 * - any release status, since MusicBrainz leaves some singles without one ("Sgudi Snyc"), and the
 *   song on an album credited to the export's artist, as a soundtrack Spotify credits to its
 *   composer and MusicBrainz to its singers ("For the Dancing and the Dreaming", John Powell);
 * - the song by an artist MusicBrainz knows under the export's name as another name of theirs
 *   ("Jon Thor Birgisson" is Jónsi).
 */
async function widerPicks(http: MusicHttp, line: ImportLine, title: string, byCredit: (r: Recording) => boolean): Promise<SongPick[]> {
  const onAlbum = line.album ? ` OR release:(${lucene(searchTitle(line.album))})` : ''
  const picks = await songPicks(http, line, `${title} AND (artist:(${lucene(line.artist)})${onAlbum})`, (r, release) =>
    byCredit(r) || artistsAgree(line.artist, creditName(release['artist-credit']))
  )
  if (picks.length) return picks
  const answer = await http.json<{ artists?: MbArtist[] }>(`${MB}/artist?fmt=json&limit=5&query=${encodeURIComponent(lucene(line.artist))}`)
  // Artists named so already had their search; only another name of theirs brings someone new.
  const ids = (answer?.artists ?? [])
    .filter((a) => !artistsAgree(line.artist, a.name) && (a.aliases ?? []).some((alias) => artistsAgree(line.artist, alias.name)))
    .map((a) => a.id)
  if (!ids.length) return []
  return songPicks(http, line, `${title} AND (${ids.map((id) => `arid:${id}`).join(' OR ')})`, (r) =>
    (r['artist-credit'] ?? []).some((c) => ids.includes(c.artist.id))
  )
}

/** The fitting songs of one search; `credited`: the recording, on that release, is by the export's artist. */
async function songPicks(http: MusicHttp, line: ImportLine, query: string, credited: (r: Recording, release: Release) => boolean): Promise<SongPick[]> {
  const answer = await http.json<{ recordings?: Recording[] }>(`${MB}/recording?fmt=json&limit=${IMPORT_SEARCH_LIMIT}&query=${encodeURIComponent(query)}`)
  const wantedVersions = versionWords(line.title)
  const picks: SongPick[] = []
  for (const r of answer?.recordings ?? []) {
    if (r.video) continue
    const g = grade(r.title, line.title, true)
    if (!g) continue
    const own = versionWords(`${r.title} ${r.disambiguation ?? ''}`)
    for (const release of r.releases ?? []) {
      const rg = release['release-group']
      if (!rg || NOT_MUSIC_RELEASE.includes(rg['primary-type'] ?? '')) continue
      if (release.status && release.status !== 'Official') continue
      if (!credited(r, release)) continue
      const found = new Set([...own, ...releaseVersions(rg)])
      if (addsVersion(found, wantedVersions)) continue
      const onExportAlbum = line.album !== null && typoGap(bareTitle(rg.title), bareTitle(line.album)) !== null
      picks.push({ recording: r, rg, grade: g, onExportAlbum, rank: songRank(rg, release, g, missesVersion(found, wantedVersions), onExportAlbum) })
    }
  }
  return picks
}

/**
 * The version asked for first ("Numb - Live" → the live take), then the closest title, then the
 * export's own album, the artist's studio work, an album over a single, and the earliest release.
 */
function songRank(rg: RG, release: Release, g: Grade, missing: number, onExportAlbum: boolean): (number | string)[] {
  return [missing, g.status === 'found' ? 0 : 1, g.gap, onExportAlbum ? 0 : 1, isStudio(rg) ? 0 : 1, typeRank(rg['primary-type']), release.date || '9999']
}

const compareRanks = (a: (number | string)[], b: (number | string)[]): number => {
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!
    const y = b[i]!
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

async function matchAlbum(http: MusicHttp, history: HistoryIndex, line: ImportLine): Promise<ImportMatch> {
  const query = `releasegroup:(${lucene(searchTitle(line.title))}) AND artist:(${lucene(line.artist)})`
  const answer = await http.json<{ 'release-groups'?: RG[] }>(`${MB}/release-group?fmt=json&limit=${IMPORT_SEARCH_LIMIT}&query=${encodeURIComponent(query)}`)
  const wantedVersions = versionWords(line.title)
  const picks: { rg: RG; grade: Grade; rank: (number | string)[] }[] = []
  for (const rg of answer?.['release-groups'] ?? []) {
    if (NOT_MUSIC_RELEASE.includes(rg['primary-type'] ?? '') || !artistsAgree(line.artist, creditName(rg['artist-credit']))) continue
    // Album titles only: Reanimation is filed as a Remix album, and is still the album "Reanimation".
    const found = versionWords(rg.title)
    if (addsVersion(found, wantedVersions)) continue
    // An edition ("Reanimation (Bonus Edition)") is close, not the same: its track list differs.
    const g = grade(rg.title, line.title, false)
    if (!g) continue
    picks.push({ rg, grade: g, rank: [missesVersion(found, wantedVersions), g.status === 'found' ? 0 : 1, g.gap, typeRank(rg['primary-type']), isStudio(rg) ? 0 : 1, rg['first-release-date'] || '9999'] })
  }
  const best = picks.sort((a, b) => compareRanks(a.rank, b.rank))[0]
  if (!best) return { status: 'notFound' }
  const { rg } = best
  return {
    status: best.grade.status,
    target: { kind: 'album', albumId: rg.id },
    title: rg.title,
    artist: creditName(rg['artist-credit']),
    album: null,
    albumId: rg.id,
    artistId: rg['artist-credit']?.[0]?.artist.id ?? '',
    coverUrl: coverUrl(rg.id),
    mark: albumMark(history, rg.id, [])
  }
}

/** One line → its match. MusicBrainz errors (offline, busy) reject; only a search with no fitting answer is notFound. */
export function matchImport(http: MusicHttp, history: HistoryIndex, line: ImportLine): Promise<ImportMatch> {
  return line.kind === 'album' ? matchAlbum(http, history, line) : matchSong(http, history, line)
}
