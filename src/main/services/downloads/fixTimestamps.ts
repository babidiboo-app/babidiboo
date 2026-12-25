// Fixing the picture of a placed film or episode whose video timestamps are broken (SPEC › Copies with broken
// timestamps): players stutter on them. Every placed video file is read again from disk; a broken one is re-encoded
// with fresh, evenly spaced timestamps next to itself, read back and checked, and only then replaces the original.
// A file that cannot be fixed stays as it was.
import { rm } from 'node:fs/promises'
import type { Db } from '../../db/database'
import { isAbortError, type RunProcess } from '../audio/process'
import { ffmpegRunner, isVideoFile, replaceFile, tempPathOf, withoutData, type TrackKeeperOptions } from './keepTracks'
import { parseTracks } from './streams'
import { parseFrameRate, readTimestampHealth, reencodeArgs, type TimestampHealth } from './timestamps'

export interface PictureFixerOptions {
  db: Db
  run: RunProcess
  ffmpeg: () => string
  sharing?: TrackKeeperOptions['sharing']
}

export interface FixProgress {
  signal?: AbortSignal
  /** A broken file was found: the row moves to Fixing the picture. */
  fixing: () => void
  /** Share of the row's fixing done, 0–1. */
  report: (done: number) => void
}

export interface PictureFixer {
  /** The timestamps of a file's first minute; null when they cannot be read (no ffmpeg): nothing is judged then. */
  health(path: string, signal?: AbortSignal): Promise<TimestampHealth | null>
  /** Checks the row's placed, not yet checked video files, and re-encodes the broken ones. */
  fixPlaced(downloadId: number, progress: FixProgress): Promise<void>
  /** Drops the half-written copies a quit left behind. */
  recover(): Promise<void>
}

export function createPictureFixer(options: PictureFixerOptions): PictureFixer {
  const { db, run, sharing } = options
  const ffmpeg = ffmpegRunner(run, options.ffmpeg)

  async function health(path: string, signal?: AbortSignal): Promise<TimestampHealth | null> {
    try {
      return await readTimestampHealth(path, { run, ffmpeg: options.ffmpeg(), signal })
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) throw error
      console.error(`[downloads] could not read the video timestamps of ${path}`, error)
      return null
    }
  }

  async function fixFile(downloadId: number, path: string, signal: AbortSignal | undefined, report: (done: number) => void): Promise<void> {
    const { stderr } = await ffmpeg(['-hide_banner', '-nostdin', '-i', path], { signal })
    const before = parseTracks(stderr)
    const rate = parseFrameRate(stderr)
    if (before.tracks.length === 0 || rate === null) throw new Error(`ffmpeg found no video frame rate in ${path}: ${stderr.at(-1) ?? ''}`)
    const args = reencodeArgs(rate)
    await replaceFile({
      path,
      ffmpeg,
      input: args.input,
      output: ['-map', '0', '-c', 'copy', ...args.output, '-map_metadata', '0', '-map_chapters', '0'],
      before,
      report,
      signal,
      check: async (after, temp) => {
        // Only the picture is re-encoded: every other track must come through as it was.
        const original = withoutData(before.tracks)
        const copied = withoutData(after.tracks)
        const whole =
          copied.length === original.length &&
          copied.every((t, i) => {
            const b = original[i]!
            return t.kind === b.kind && t.language === b.language && (t.kind === 'video' || t.codec === b.codec)
          })
        if (!whole) throw new Error(`The re-encoded copy of ${path} does not hold the same tracks`)
        if ((await readTimestampHealth(temp, { run, ffmpeg: options.ffmpeg(), signal })).damaged) throw new Error(`The re-encoded copy of ${path} still has broken timestamps`)
      },
      replacing: async () => {
        if (sharing?.sharesFile(downloadId, path)) await sharing.stopSeeding(downloadId)
      }
    })
  }

  return {
    health,

    async fixPlaced(downloadId, { signal, fixing, report }) {
      const items = db
        .prepare(
          "SELECT id, dest_path FROM download_items WHERE download_id = ? AND state = 'done' AND timing_checked = 0 AND item_kind IN ('movie', 'episode') AND dest_path IS NOT NULL ORDER BY id"
        )
        .all(downloadId) as { id: number; dest_path: string }[]
      const checked = db.prepare('UPDATE download_items SET timing_checked = 1 WHERE id = ?')
      const broken: { id: number; dest_path: string; health: TimestampHealth }[] = []
      for (const item of items) {
        const found = isVideoFile(item.dest_path) ? await health(item.dest_path, signal) : null
        if (found?.damaged) broken.push({ ...item, health: found })
        else {
          console.info(`[downloads] #${downloadId} ${item.dest_path}: ${found ? `video timestamps fine (${found.collapsedGaps} of ${found.gaps} gaps collapsed)` : 'video timestamps not read'}`)
          checked.run(item.id)
        }
      }
      if (broken.length === 0) return
      fixing()
      for (const [n, item] of broken.entries()) {
        console.warn(
          `[downloads] #${downloadId} ${item.dest_path} has broken video timestamps (${item.health.collapsedGaps} of ${item.health.gaps} gaps collapsed); re-encoding its picture`
        )
        try {
          await fixFile(downloadId, item.dest_path, signal, (done) => report((n + done) / broken.length))
        } catch (error) {
          if (isAbortError(error) || signal?.aborted) throw error
          console.error(`[downloads] #${downloadId} the picture of ${item.dest_path} could not be fixed; the file is unchanged`, error)
          db.prepare("UPDATE downloads SET timing_state = 'fixFailed' WHERE id = ?").run(downloadId)
        }
        checked.run(item.id)
        report((n + 1) / broken.length)
      }
    },

    async recover() {
      // Files of rows that were not complete yet: the only ones a fix can have been cut short on.
      const items = db
        .prepare(
          `SELECT i.dest_path FROM download_items i JOIN downloads d ON d.id = i.download_id
           WHERE d.state != 'done' AND i.state = 'done' AND i.timing_checked = 0 AND i.item_kind IN ('movie', 'episode') AND i.dest_path IS NOT NULL`
        )
        .all() as { dest_path: string }[]
      for (const { dest_path } of items) if (isVideoFile(dest_path)) await rm(tempPathOf(dest_path), { force: true })
    }
  }
}
