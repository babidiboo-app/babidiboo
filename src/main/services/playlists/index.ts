// Playlists downloaded from a link (SPEC › Music — links › Playlist file). Each song goes into its usual
// Artist/Album folder; next to them, <music folder>/Playlists/<name>.m3u lists, in the playlist's order,
// the songs already downloaded, with paths relative to the Playlists folder so the whole music folder
// can move. The file is written when the playlist is saved and rewritten whenever one of its songs finishes.
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'
import { transaction, type Db } from '../../db/database'
import type { EventMap } from '@shared/ipc/events'
import type { EventBus } from '../../app/events'
import { safeName } from '../files'
import { FfmpegUnavailable, locateFfmpeg } from '../audio/ffmpeg'
import { runProcess, type RunProcess } from '../audio/process'
import type { ItemNaming } from '../downloads/names'

export const PLAYLISTS_FOLDER = 'Playlists'

export interface PlaylistsService {
  /** Remembers the playlist (same file name, any capitals = replaced) and writes its file now. */
  save(name: string, songs: readonly { recordingId: string; /** The length the list knew; null = read from the file. */ seconds?: number | null }[]): Promise<void>
  /** Rewrites every saved playlist holding one of these songs. */
  refresh(recordingIds: readonly string[]): Promise<void>
  /** Stops listening to the downloads queue. */
  close(): void
}

export interface PlaylistsOptions {
  db: Db
  events: EventBus
  /** The music folder in Settings now: a change applies from the next write. */
  musicFolder: () => string
  /** Length of an audio file in seconds; null when it cannot be read. */
  durationOf: (path: string) => Promise<number | null>
}

/** "  Duration: 00:03:05.12, start: …" from ffmpeg's banner → 185. */
export function parseDuration(line: string): number | null {
  const m = /Duration: (\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(line)
  return m ? Math.round(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) : null
}

/** Reads a file's length with the shipped ffmpeg (`ffmpeg -i file` prints it, then exits). */
export function ffmpegDuration(binDir: string, run: RunProcess = runProcess): (path: string) => Promise<number | null> {
  return async (path) => {
    let seconds: number | null = null
    try {
      await run({
        command: locateFfmpeg(binDir),
        args: ['-hide_banner', '-nostdin', '-i', path],
        onStderrLine: (line) => {
          seconds ??= parseDuration(line)
        }
      })
    } catch (error) {
      // No length is fine in a playlist file (-1 = unknown); a missing ffmpeg is reported where music is tagged.
      if (!(error instanceof FfmpegUnavailable)) console.error(`[playlists] could not read the length of ${path}`, error)
    }
    return seconds
  }
}

/** The playlist's file name, which is also what makes two names the same playlist. */
export function playlistFileName(name: string): string {
  return `${safeName(name)}.m3u`
}

interface SongRow {
  recording_id: string
  seconds: number | null
}

interface HistoryRow {
  dest_path: string
  title: string
  naming: string | null
}

const oneLine = (text: string) => text.replace(/[\r\n]+/g, ' ').trim()

export function createPlaylists(options: PlaylistsOptions): PlaylistsService {
  const { db, events, musicFolder, durationOf } = options

  const upsert = db.prepare(
    `INSERT INTO playlists (name, folded, saved_at) VALUES (?, ?, ?)
     ON CONFLICT (folded) DO UPDATE SET name = excluded.name, saved_at = excluded.saved_at
     RETURNING id`
  )
  const dropSongs = db.prepare('DELETE FROM playlist_songs WHERE playlist_id = ?')
  const addSong = db.prepare('INSERT INTO playlist_songs (playlist_id, position, recording_id, seconds) VALUES (?, ?, ?, ?)')
  const nameOf = db.prepare('SELECT name FROM playlists WHERE id = ?')
  const previous = db.prepare('SELECT name FROM playlists WHERE folded = ?')
  const songsOf = db.prepare('SELECT recording_id, seconds FROM playlist_songs WHERE playlist_id = ? ORDER BY position')
  const remember = db.prepare('UPDATE playlist_songs SET seconds = ? WHERE recording_id = ?')
  const holding = db.prepare(
    'SELECT DISTINCT playlist_id AS id FROM playlist_songs WHERE recording_id IN (SELECT value FROM json_each(?)) ORDER BY playlist_id'
  )
  // Newest first: a song downloaded again is listed at its latest place.
  const copies = db.prepare(
    `SELECT h.dest_path, h.title, i.naming FROM history h
     LEFT JOIN download_items i ON i.download_id = h.download_id AND i.recording_id = h.recording_id
     WHERE h.item_kind = 'song' AND h.recording_id = ? ORDER BY h.id DESC`
  )
  const finishedSince = db.prepare("SELECT id, recording_id FROM history WHERE id > ? AND item_kind = 'song' ORDER BY id")
  let lastSeen = (db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM history').get() as { id: number }).id

  // One write at a time: two refreshes of the same playlist never race on its file.
  let chain: Promise<void> = Promise.resolve()
  const queued = (job: () => Promise<void>): Promise<void> => {
    const next = chain.then(job)
    chain = next.catch(() => {})
    return next
  }

  /** The newest downloaded copy still on disk, or null when the song is not downloaded (yet). */
  const downloaded = (recordingId: string): HistoryRow | null => {
    for (const row of copies.all(recordingId) as unknown as HistoryRow[]) if (existsSync(row.dest_path)) return row
    return null
  }

  const write = async (id: number): Promise<void> => {
    const playlist = nameOf.get(id) as { name: string } | undefined
    if (!playlist) return
    const folder = join(musicFolder(), PLAYLISTS_FOLDER)
    const lines = ['#EXTM3U']
    for (const song of songsOf.all(id) as unknown as SongRow[]) {
      const copy = downloaded(song.recording_id)
      if (!copy) continue
      let seconds = song.seconds
      if (seconds === null) {
        seconds = await durationOf(copy.dest_path)
        if (seconds !== null) remember.run(seconds, song.recording_id)
      }
      const naming = copy.naming ? (JSON.parse(copy.naming) as ItemNaming) : {}
      // Artist/Album/Song: a copy whose queue row is gone still names its artist through its folder.
      const artist = naming.artist ?? basename(dirname(dirname(copy.dest_path)))
      lines.push(`#EXTINF:${seconds ?? -1},${oneLine(artist)} - ${oneLine(copy.title)}`)
      lines.push(relative(folder, copy.dest_path).split(sep).join('/'))
    }
    await mkdir(folder, { recursive: true })
    const target = join(folder, playlistFileName(playlist.name))
    const temp = join(folder, `.${randomBytes(6).toString('hex')}.m3u.tmp`)
    try {
      await writeFile(temp, `${lines.join('\n')}\n`, 'utf8')
      await rename(temp, target)
    } catch (error) {
      await rm(temp, { force: true })
      throw error
    }
  }

  const refresh = async (recordingIds: readonly string[]): Promise<void> => {
    if (recordingIds.length === 0) return
    const ids = (holding.all(JSON.stringify(recordingIds)) as { id: number }[]).map((r) => r.id)
    for (const id of ids) await queued(() => write(id))
  }

  // A song finished = a new history row; the queue sends its row on every step after that.
  const unsubscribe = events.subscribe((event, payload) => {
    if (event !== 'downloads.updated') return
    // The generic listener does not narrow the payload by its event name; this event carries a DownloadRow.
    const row = payload as EventMap['downloads.updated']
    if (row.media !== 'music') return
    const fresh = finishedSince.all(lastSeen) as { id: number; recording_id: string | null }[]
    if (fresh.length === 0) return
    lastSeen = fresh[fresh.length - 1]!.id
    const songs = fresh.flatMap((r) => (r.recording_id ? [r.recording_id] : []))
    refresh(songs).catch((error) => console.error('[playlists] could not rewrite a playlist file', error))
  })

  return {
    async save(name, songs) {
      const shown = oneLine(name)
      const file = playlistFileName(shown)
      const { id, before } = transaction(db, () => {
        const before = (previous.get(file.toLowerCase()) as { name: string } | undefined)?.name
        const { id } = upsert.get(shown, file.toLowerCase(), new Date().toISOString()) as { id: number }
        dropSongs.run(id)
        songs.forEach((song, position) => addSong.run(id, position, song.recordingId, song.seconds ?? null))
        return { id, before }
      })
      await queued(async () => {
        // "Road Trip" saved again as "road trip": the old spelling's file goes, or a case-sensitive disk keeps both.
        if (before !== undefined && playlistFileName(before) !== file) await rm(join(musicFolder(), PLAYLISTS_FOLDER, playlistFileName(before)), { force: true })
        await write(id)
      })
    },
    refresh,
    close: unsubscribe
  }
}
