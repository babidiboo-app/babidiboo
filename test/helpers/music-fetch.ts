// Test kit for the music-fetch slice: a scripted stand-in for yt-dlp / ffmpeg and a database
// holding one YouTube Music download.
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Db } from '../../src/main/db/database'
import type { DownloadJob } from '../../src/main/services/downloads/types'
import { abortError, type RunProcess } from '../../src/main/services/audio/process'
import type { AlbumView } from '../../src/shared/types'

export interface RunCall {
  command: string
  args: string[]
  env: Record<string, string> | undefined
}

export interface ProcessScript {
  stdout?: string[]
  stderr?: string[]
  /** Exit code, default 0. */
  code?: number
  /** Side effect of the program (it writes its output file). Runs after the output lines. */
  effect?: () => Promise<void> | void
  /** The program cannot start. */
  fail?: Error
  /** After its output, the program runs until it is aborted. */
  hang?: boolean
}

export function fakeRunner(handler: (call: RunCall) => ProcessScript | Promise<ProcessScript>): { run: RunProcess; calls: RunCall[] } {
  const calls: RunCall[] = []
  const run: RunProcess = async (spec) => {
    const call = { command: spec.command, args: spec.args, env: spec.env }
    calls.push(call)
    const script = await handler(call)
    if (script.fail) throw script.fail
    for (const line of script.stdout ?? []) spec.onStdoutLine?.(line)
    for (const line of script.stderr ?? []) spec.onStderrLine?.(line)
    await script.effect?.()
    if (script.hang)
      await new Promise<never>((_resolve, reject) => {
        if (spec.signal?.aborted) reject(abortError())
        spec.signal?.addEventListener('abort', () => reject(abortError()), { once: true })
      })
    return script.code ?? 0
  }
  return { run, calls }
}

/** The value after a flag in an argument list. */
export const argAfter = (args: string[], flag: string): string | undefined => args[args.indexOf(flag) + 1]

export const progressLine = (downloaded: number, total: number): string => `babi-progress ${downloaded} ${total} 0`

export function meteora(tracks: { id: string; title: string; seconds: number; disc?: number }[]): AlbumView {
  return {
    id: 'rg-meteora',
    title: 'Meteora',
    artist: 'Linkin Park',
    artistId: 'artist-lp',
    type: 'Album',
    kind: 'Studio',
    year: '2003',
    listens: 0,
    coverUrl: null,
    mark: 'none',
    tracks: tracks.map((track, index) => ({
      disc: track.disc ?? 1,
      number: String(index + 1),
      position: index + 1,
      title: track.title,
      lengthMs: track.seconds * 1000,
      recordingId: track.id,
      listens: 0,
      mark: 'none'
    }))
  }
}

export interface QueuedDownload {
  downloadId: number
  itemIds: number[]
}

/** Inserts a music download with one song item per track and returns it as the queue would hand it over. */
export function queueDownload(
  db: Db,
  album: AlbumView,
  recordingIds: string[],
  release: DownloadJob['release'],
  methodState: unknown = null,
  workRoot = '/tmp/babidiboo-work'
): DownloadJob {
  const now = '2026-10-20T00:00:00.000Z'
  const target = recordingIds.length === 1 ? { kind: 'song', recordingId: recordingIds[0]!, albumId: album.id } : { kind: 'album', albumId: album.id }
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO downloads (title, media, target, method, release, state, position, created_at, updated_at)
       VALUES (?, 'music', ?, 'ytmusic', ?, 'downloading', 1, ?, ?)`
    )
    .run(`${album.artist} — ${album.title}`, JSON.stringify(target), JSON.stringify(release), now, now)
  const downloadId = Number(lastInsertRowid)
  const insert = db.prepare(
    `INSERT INTO download_items (download_id, item_kind, recording_id, album_id, title, state) VALUES (?, 'song', ?, ?, ?, 'pending')`
  )
  const items = recordingIds.map((recordingId) => {
    const track = album.tracks.find((candidate) => candidate.recordingId === recordingId)!
    return { itemId: Number(insert.run(downloadId, recordingId, album.id, track.title).lastInsertRowid), kind: 'song' as const, title: track.title, season: null, episode: null, fileIndex: null }
  })
  return {
    downloadId,
    title: `${album.artist} — ${album.title}`,
    media: 'music',
    target: target as DownloadJob['target'],
    release,
    items,
    methodState,
    workDir: join(workRoot, String(downloadId))
  }
}

/** A tiny JPEG header: enough for the picture check. */
export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46])

export const touch = (path: string): Promise<void> => writeFile(path, 'x')
