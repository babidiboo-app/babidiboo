// Music: torrents and YouTube Music, in the order the user's Music Auto setup sets (torrents first
// by default, SPEC Music — Auto setup). Torrents: an album or song copy, else the artist's discography
// (only the wanted files are fetched), else for an album the songs gathered from single-song copies.
import { ytmAlbumId } from '@shared/downloadTargets'
import { musicRankInEffect, type AlbumTrackRow, type AlbumView, type GrabTarget, type MusicSource, type ReleaseRow, type SongView } from '@shared/types'
import type { ChosenRelease, EnqueueItem, EnqueueRequest } from '../downloads/types'
import type { IndexerQuery, RawRelease } from '../indexers'
import { isArtistCollection, isMusicCopy, normalize } from './match'
import { bestPlan, downloadsOf, type Option, type Plan } from './plans'
import { chosenTorrent, mergeReleases, rankCandidates, releaseKey, searchAndRank, searchGroup, type Gather } from './search'
import type { AutoFormat, AutoResult, Candidate, Kit, Ranking } from './types'
import { singleResult } from './video'

const yearOf = (text: string): number | undefined => {
  const m = /^(\d{4})/.exec(text)
  return m ? Number(m[1]) : undefined
}

/** One wanted song and what the YouTube Music matcher needs to know about it. */
interface Track {
  item: EnqueueItem
  durationSeconds: number | null
  /** Already found on YouTube Music (a song the catalog does not list): taken as is, with no lookup. */
  video?: { videoId: string; title: string; durationSeconds: number }
}

/** Everything needed to look for one song or one album. */
export interface MusicCtx {
  target: GrabTarget
  /** "Numb", "Meteora": the list and outcome title. */
  title: string
  /** "Linkin Park — Numb": the Downloads row title. */
  queueTitle: string
  /** The name copies are looked for under: the credit without its guests. */
  artist: string
  album: string
  tracks: Track[]
  /** Torrent names must mention the artist and one of these. */
  names: string[]
  /** Asked in order; the next only when nothing fitting came from the one before. */
  queries: IndexerQuery[][]
  /** The YouTube Music row shows the Downloaded mark. */
  downloaded: boolean
  /** The whole album's length, songs not wanted included; null when one of them has no known length. */
  albumSeconds: number | null
  /** How many songs the album has. */
  albumSongs: number
}

const seconds = (ms: number | null): number | null => (ms === null ? null : Math.round(ms / 1000))

/** The whole album, for a copy that holds it. */
function wholeAlbum(album: AlbumView): Pick<MusicCtx, 'albumSeconds' | 'albumSongs'> {
  let total: number | null = 0
  for (const t of album.tracks) total = total === null || t.lengthMs === null ? null : total + t.lengthMs
  return { albumSeconds: seconds(total), albumSongs: album.tracks.length }
}

/** In a copy's normalized name, the titles we look for taken out: it holds more than the record, only part of it, or something else than plain sound. */
const OTHER_EXTENT =
  /\b(?:deluxe|expanded|bonus|extras|anniversary|box ?set|albums|singles|compilation|trilogy|(?:[2-9]|[1-9]\d) ?x? ?(?:cds?|discs?|lps?)|(?:cd|disc) ?[2-9]|(?:19|20)\d\d (?:19|20)\d\d|video(?:s|clips?)?|clips?|dvd\w*|blu ?ray|bd(?:rip|25|50)?|sacd|dsd\w*|dts|atmos|5 1)\b/

/**
 * How long the music in a copy of this name lasts (SPEC › Music — Auto setup › Working out the format), or null when
 * the name leaves room for doubt: an artist's collection, an extended edition, a name that fits both the song and
 * its album. `song`: the one song wanted; null when the album is.
 */
function copySeconds(name: string, ctx: MusicCtx, song: Track | null): number | null {
  if (isArtistCollection(name, ctx.artist) || name.includes('+')) return null
  const titles = [ctx.album, ...(song ? [song.item.title] : [])].map(normalize).sort((a, b) => b.length - a.length)
  let rest = ` ${normalize(name)} `
  for (const title of titles) if (title) rest = rest.replace(` ${title} `, ' ')
  if (OTHER_EXTENT.test(rest)) return null
  const single = /\bsingle\b/.test(rest)
  const holds = (title: string): boolean => isMusicCopy(name, ctx.artist, [title])
  if (!song) return single && ctx.albumSongs > 1 ? null : ctx.albumSeconds
  if (!holds(song.item.title)) return single || !holds(ctx.album) ? null : ctx.albumSeconds
  if (/\b(?:ep|lp|album)\b/.test(rest)) return null
  // The song names its album too ("Thriller"): only "single", or an album of that one song, tells which it is.
  if (holds(ctx.album) && ctx.albumSongs > 1 && !single) return null
  return song.durationSeconds
}

function songItem(input: {
  title: string
  recordingId: string
  albumId: string
  artist: string
  album: string
  year?: number
  trackNumber?: number
}): EnqueueItem {
  return {
    kind: 'song',
    title: input.title,
    fileIndex: null,
    recordingId: input.recordingId,
    albumId: input.albumId,
    artist: input.artist,
    album: input.album,
    ...(input.year !== undefined ? { year: input.year } : {}),
    ...(input.trackNumber !== undefined ? { trackNumber: input.trackNumber } : {})
  }
}

export interface SongInfo {
  song: SongView
  album: AlbumView
}

export async function loadSong(kit: Kit, recordingId: string, albumId: string): Promise<SongInfo> {
  const [song, album] = await Promise.all([kit.services.music.song(recordingId), kit.services.music.album(albumId)])
  return { song, album }
}

export function songCtx(target: Extract<GrabTarget, { kind: 'song' }>, info: SongInfo, downloaded: boolean): MusicCtx {
  const { song, album } = info
  const track = album.tracks.find((t) => t.recordingId === target.recordingId)
  const artist = song.mainArtist ?? song.artist
  return {
    target,
    title: song.title,
    queueTitle: `${song.artist} — ${song.title}`,
    artist,
    album: album.title,
    tracks: [
      {
        item: songItem({
          title: song.title,
          recordingId: target.recordingId,
          albumId: target.albumId,
          artist: song.artist,
          album: album.title,
          year: yearOf(album.year),
          trackNumber: track?.position
        }),
        durationSeconds: seconds(song.lengthMs)
      }
    ],
    names: [album.title, song.title],
    queries: [
      [{ media: 'music', text: `${artist} ${album.title}`, artist, album: album.title }],
      [{ media: 'music', text: `${artist} ${song.title}`, artist }]
    ],
    downloaded,
    ...wholeAlbum(album)
  }
}

/** A song the catalog does not list, found on YouTube Music by its names: its one video, filed under ytmAlbumId. */
export function ytmSongCtx(target: Extract<GrabTarget, { kind: 'ytmSong' }>, downloaded: boolean): MusicCtx {
  const album = target.album ?? target.title
  return {
    target,
    title: target.title,
    queueTitle: `${target.artist} — ${target.title}`,
    artist: target.artist,
    album,
    tracks: [
      {
        item: songItem({ title: target.title, recordingId: target.videoId, albumId: ytmAlbumId(target.videoId), artist: target.artist, album }),
        durationSeconds: target.durationSeconds,
        video: { videoId: target.videoId, title: target.title, durationSeconds: target.durationSeconds ?? 0 }
      }
    ],
    names: [target.title],
    queries: [],
    downloaded,
    albumSeconds: null,
    albumSongs: 1
  }
}

/** `wanted`: the tracks to fetch (all of them, or only those not downloaded before). */
export function albumCtx(
  target: Extract<GrabTarget, { kind: 'album' }>,
  album: AlbumView,
  wanted: readonly AlbumTrackRow[],
  downloaded: boolean
): MusicCtx {
  const artist = album.mainArtist ?? album.artist
  return {
    target,
    title: album.title,
    queueTitle: `${album.artist} — ${album.title}`,
    artist,
    album: album.title,
    tracks: wanted.map((t) => ({
      item: songItem({
        title: t.title,
        recordingId: t.recordingId,
        albumId: album.id,
        artist: album.artist,
        album: album.title,
        year: yearOf(album.year),
        trackNumber: t.position
      }),
      durationSeconds: seconds(t.lengthMs)
    })),
    names: [album.title],
    queries: [[{ media: 'music', text: `${artist} ${album.title}`, artist, album: album.title }]],
    downloaded,
    ...wholeAlbum(album)
  }
}

type Stage = 'youtube' | 'torrent'

/** The setup's ranked kinds, folded into the order the two ways of getting music are tried. */
export function stageOrder(rank: readonly MusicSource[]): Stage[] {
  const out: Stage[] = []
  for (const s of rank) {
    const stage: Stage = s === 'youtubeMusic' ? 'youtube' : 'torrent'
    if (!out.includes(stage)) out.push(stage)
  }
  return out.length > 0 ? out : ['youtube', 'torrent']
}

/**
 * A YouTube Music copy needs every wanted track to pass the matcher's strict rules; one miss and
 * the whole thing is "no match there". A matcher that errors (rate limit, tool missing) counts
 * as no match too, so the torrent fallback still runs.
 */
export async function youtubeCandidate(kit: Kit, ctx: MusicCtx): Promise<Candidate | null> {
  const matches: { title: string; videoId: string; durationSeconds: number; recordingId: string }[] = []
  for (const t of ctx.tracks) {
    if (t.video) {
      matches.push({ ...t.video, recordingId: t.item.recordingId ?? '' })
      continue
    }
    let m
    try {
      m = await kit.services.musicFetch.match({
        artist: ctx.artist,
        title: t.item.title,
        album: ctx.album,
        durationSeconds: t.durationSeconds
      })
    } catch (error) {
      console.info(`[grab] YouTube Music "${ctx.queueTitle}": lookup failed at "${t.item.title}" (${String(error)}); trying torrents`)
      return null
    }
    if (!m) {
      console.info(`[grab] YouTube Music "${ctx.queueTitle}": no match for "${t.item.title}" (${matches.length} of ${ctx.tracks.length} matched before it)`)
      return null
    }
    matches.push({ ...m, recordingId: t.item.recordingId ?? '' })
  }
  const first = matches[0]
  if (!first) return null
  console.info(`[grab] YouTube Music "${ctx.queueTitle}": all ${matches.length} tracks matched`)
  const album = ctx.target.kind === 'album'
  const release: ChosenRelease = {
    source: 'youtubeMusic',
    videoId: first.videoId,
    title: album ? ctx.album : first.title,
    durationSeconds: matches.reduce((sum, m) => sum + m.durationSeconds, 0),
    ...(album
      ? {
          tracks: matches.map((m) => ({
            recordingId: m.recordingId,
            videoId: m.videoId,
            title: m.title,
            durationSeconds: m.durationSeconds
          }))
        }
      : {})
  }
  const row: ReleaseRow = {
    id: kit.newId(),
    media: 'music',
    source: 'youtubeMusic',
    qualityLabel: 'Best available',
    codec: null,
    guessedCodec: null,
    qualityPips: 4,
    smallerFile: false,
    becomesMp3: false,
    sizeBytes: null,
    languages: null,
    languageGuess: null,
    resolution: null,
    missingMust: [],
    trust: null,
    trustPips: 0,
    best: false,
    downloaded: ctx.downloaded,
    rawName: release.title,
    site: 'YouTube Music',
    version: null
  }
  const request: EnqueueRequest = {
    title: ctx.queueTitle,
    media: 'music',
    target: ctx.target,
    method: 'ytmusic',
    release,
    items: ctx.tracks.map((t) => t.item)
  }
  return { row, request, raw: null, askFirst: false, ok: true, missing: [], score: 0 }
}

/**
 * Torrent (or debrid) copies of the music, on the user's download method. Also the queue's fallback when YouTube Music fails.
 * After the album/song spellings, the artist's discography is asked: a discography or collection copy counts too, and the
 * download keeps only the wanted files (torrent/select.ts). Smaller copies rank first, so an album copy beats a discography.
 */
export function torrentRanking(kit: Kit, ctx: MusicCtx, lazy: boolean, gather?: Gather, only?: string): Promise<Ranking> {
  const song = ctx.target.kind === 'song' ? (ctx.tracks[0] ?? null) : null
  return searchAndRank(
    kit,
    {
      target: ctx.target,
      groups: [...ctx.queries, [{ media: 'music', text: `${ctx.artist} discography`, artist: ctx.artist }]],
      keep: (raw) => isMusicCopy(raw.title, ctx.artist, ctx.names) || isArtistCollection(raw.title, ctx.artist),
      runtimeMinutes: null,
      musicSeconds: (title) => copySeconds(title, ctx, song),
      lazy,
      ...(gather ? { gather } : {}),
      ...(only === undefined ? {} : { only })
    },
    (raw) => ({
      title: ctx.queueTitle,
      media: 'music',
      target: ctx.target,
      method: kit.settings().downloadMethod,
      release: chosenTorrent(raw),
      items: ctx.tracks.map((t) => t.item)
    })
  )
}

/** How many next copies a queued song copy carries, should the first one fail. */
const FALLBACKS = 4

/** Past this many wanted songs, an album is not asked of the sites song by song: a box set would cost a search per song. */
const MAX_TRACK_SEARCHES = 20

/**
 * Asks the sites for one song of an album, then the backup sites when none has it, keeping what they said in `gather`. A rerun for one site (`only`)
 * gets that site's copies together with everything gathered before, as if it had answered in time.
 */
async function askTrack(kit: Kit, queries: readonly IndexerQuery[], holds: (title: string) => boolean, gather: Gather | undefined, only: string | undefined): Promise<RawRelease[]> {
  const look = { ...(gather ? { gather } : {}), ...(only === undefined ? {} : { only }), accept: holds }
  let found = await searchGroup(kit, queries, look)
  if (only === undefined && !gather?.settled && !found.some((r) => holds(r.title))) {
    found = mergeReleases(found, await searchGroup(kit, queries, { ...look, backups: true }))
  }
  if (!gather) return found
  gather.pool = mergeReleases(gather.pool, found)
  return only === undefined && !gather.settled ? found : gather.pool
}

/** The usable copies (best first) that hold each wanted song of an album and state their format, keyed by recording id, and every row found. */
interface TrackOptions {
  ok: Map<string, Option<Candidate>[]>
  rows: Candidate[]
}

/**
 * Each wanted song of an album on its own: the single-song copies already gathered that hold it, else the sites asked
 * for "artist song". Ranked as that song, so a copy found here is queued for that song alone.
 */
async function trackOptions(kit: Kit, ctx: MusicCtx, gather: Gather | undefined, only: string | undefined): Promise<TrackOptions> {
  const out: TrackOptions = { ok: new Map(), rows: [] }
  const method = kit.settings().downloadMethod
  for (const t of ctx.tracks) {
    const recordingId = t.item.recordingId ?? ''
    const albumId = t.item.albumId ?? ''
    const holdsTitle = (title: string): boolean => isMusicCopy(title, ctx.artist, [t.item.title])
    const holds = (raw: RawRelease): boolean => holdsTitle(raw.title)
    let releases = (gather?.pool ?? []).filter(holds)
    if (releases.length === 0 && ctx.tracks.length <= MAX_TRACK_SEARCHES) {
      const query: IndexerQuery = { media: 'music', text: `${ctx.artist} ${t.item.title}`, artist: ctx.artist }
      releases = (await askTrack(kit, [query], holdsTitle, gather, only)).filter(holds)
    }
    const target: GrabTarget = { kind: 'song', recordingId, albumId }
    const ranking = rankCandidates(
      kit,
      { target, releases, runtimeMinutes: null, musicSeconds: (title) => copySeconds(title, ctx, t), ...(gather ? { ids: gather.ids } : {}) },
      (raw) => ({ title: `${ctx.artist} — ${t.item.title}`, media: 'music', target, method, release: chosenTorrent(raw), items: [t.item] })
    )
    out.rows.push(...ranking.candidates)
    out.ok.set(
      recordingId,
      ranking.candidates.flatMap((c) => (c.ok && !c.askFirst && c.raw ? [{ key: releaseKey(c.raw), score: c.score, askFirst: false, copy: c }] : []))
    )
  }
  return out
}

/**
 * The album gathered from single-song copies: each copy once, asked for just the wanted songs it brings, with the
 * next copies holding those same songs as fallbacks. `complete` when every wanted song has a copy.
 */
function mixRequests(kit: Kit, ctx: MusicCtx, options: Map<string, Option<Candidate>[]>): { requests: EnqueueRequest[]; complete: boolean } {
  const keys = ctx.tracks.map((t) => t.item.recordingId ?? '')
  const plan: Plan<Candidate> | null = bestPlan(keys, options)
  if (!plan) return { requests: [], complete: false }
  const byKey = new Map(ctx.tracks.map((t) => [t.item.recordingId ?? '', t]))
  const requests = downloadsOf(plan, keys).flatMap(({ copy, episodes: songs }): EnqueueRequest[] => {
    if (!copy.raw) return []
    const taken = releaseKey(copy.raw)
    const holders = songs.map((k) => new Set((options.get(k) ?? []).map((o) => o.key)))
    const fallbacks = (options.get(songs[0]!) ?? [])
      .filter((o) => o.key !== taken && o.copy.raw && holders.every((h) => h.has(o.key)))
      .slice(0, FALLBACKS)
      .map((o) => chosenTorrent(o.copy.raw!))
    const request: EnqueueRequest =
      songs.length === 1
        ? copy.request
        : { ...copy.request, title: ctx.queueTitle, target: ctx.target, items: songs.map((k) => byKey.get(k)!.item) }
    return [fallbacks.length > 0 ? { ...request, fallbacks } : request]
  })
  return { requests, complete: plan.size === keys.length }
}

/**
 * Auto for an album (SPEC Music — where it comes from): each way in the user's order. Torrents: an album copy or a
 * discography first; failing those, the album gathered from single-song copies. When no way brings the whole album
 * from copies that state their format, a whole copy whose format we work out is asked about; a gathering that misses
 * songs is queued only when there is none.
 */
export async function autoAlbum(kit: Kit, ctx: MusicCtx, gather?: Gather, format?: AutoFormat, only?: string): Promise<AutoResult> {
  let partial: EnqueueRequest[] = []
  let guessed: Ranking | null = null
  for (const stage of stageOrder(musicRankInEffect(kit.settings().quality.music))) {
    if (stage === 'youtube') {
      const c = gather?.youtube !== undefined ? gather.youtube : await youtubeCandidate(kit, ctx)
      if (gather) gather.youtube = c
      if (c) return { requests: [c.request], ask: null }
      continue
    }
    const ranking = await torrentRanking(kit, ctx, true, gather, only)
    if (ranking.safeId) return singleResult(ranking, undefined)
    const mix = mixRequests(kit, ctx, (await trackOptions(kit, ctx, gather, only)).ok)
    if (mix.complete) return { requests: mix.requests, ask: null }
    partial = mix.requests
    if (ranking.bestId) guessed = ranking
  }
  if (guessed) {
    const whole = singleResult(guessed, format)
    if (whole.requests.length > 0 || whole.ask) return whole
  }
  return { requests: partial, ask: null }
}

/**
 * Rows of every way of getting this music. The best match is the best row that states its format, of the first way
 * (in the user's order) that has one; failing that, the best copy whose format we work out, unless the album can be
 * gathered whole from its songs. `lazy` (Auto) stops asking once a stated one is found. The full list
 * (Interactive) of an album no whole copy brings also shows the single-song copies of its songs.
 */
export async function musicRanking(kit: Kit, ctx: MusicCtx, lazy: boolean, gather?: Gather, only?: string): Promise<Ranking> {
  const parts: Ranking[] = []
  let gathered = false
  for (const stage of stageOrder(musicRankInEffect(kit.settings().quality.music))) {
    let part: Ranking
    if (stage === 'youtube') {
      // A join only asks one more torrent site: the YouTube row it joins is the one already found.
      const c = gather?.youtube !== undefined ? gather.youtube : await youtubeCandidate(kit, ctx)
      if (gather) gather.youtube = c
      part = c
        ? { candidates: [c], bestId: c.row.id, safeId: c.row.id, nearMiss: null }
        : { candidates: [], bestId: null, safeId: null, nearMiss: null }
    } else {
      part = await torrentRanking(kit, ctx, lazy, gather, only)
      if (!lazy && !part.safeId && ctx.target.kind === 'album') {
        const seen = new Set(part.candidates.map((c) => c.row.id))
        const options = await trackOptions(kit, ctx, gather, only)
        gathered = mixRequests(kit, ctx, options.ok).complete
        const extra = options.rows.filter((c) => !seen.has(c.row.id) && seen.add(c.row.id))
        part = { ...part, candidates: [...part.candidates, ...extra] }
      }
    }
    parts.push(part)
    if (lazy && part.safeId) break
  }
  const safeId = parts.find((p) => p.safeId)?.safeId ?? null
  const bestId = safeId ?? (gathered ? null : (parts.find((p) => p.bestId)?.bestId ?? null))
  const all = parts.flatMap((p) => p.candidates).map((c): Candidate => ({ ...c, row: { ...c.row, best: c.row.id === bestId } }))
  const best = all.find((c) => c.row.id === bestId)
  // Music is never judged on its language.
  return { candidates: best ? [best, ...all.filter((c) => c !== best)] : all, bestId, safeId, nearMiss: null }
}
