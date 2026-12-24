// Last step before a torrent or debrid music file is placed in the music folder (SPEC "Music — Auto
// setup"): converts lossless audio to MP3 320 kbps, writes the details our search found and the
// full-size cover and drops every other tag of the uploader, or leaves the file alone when it already
// holds exactly those details.
// YouTube Music files are tagged by the fetcher itself and never come through here.
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, extname, join, parse } from 'node:path'
import type { PoliteClient } from '../../http/polite'
import { isAppError } from '@shared/errors'
import { MethodFailure } from '../downloads/types'
import { FfmpegUnavailable, locateFfmpeg } from './ffmpeg'
import { decideAction, canHoldCover, parseProbe, type AudioAction, type AudioProbe } from './probe'
import { abortError, isAbortError, runProcess, type RunProcess } from './process'
import { fetchFullCover, ffmpegTagArgs, type TrackTags } from './tagging'

export const MP3_KBPS = 320

export interface FinishRequest {
  /** The queue item (names the copy made next to a kept original). */
  itemId: number
  /** The fetched file. */
  source: string
  tags: TrackTags
  /** MusicBrainz release group of the album, for the cover; null = no cover can be fetched. */
  albumId: string | null
  /** Hidden folder of this download: the cover and any copy of a kept original go here. */
  workDir: string
  /** The source is a torrent file that must stay exactly as it is (it keeps seeding). */
  keepOriginal: boolean
  /** Settings → Music → Allow lossless (FLAC). */
  allowLossless: boolean
  signal?: AbortSignal
}

export interface FinishResult {
  /** Where the file to place now is. */
  path: string
  /** keep: untouched. tag: details written. convert: lossless turned into MP3. */
  action: AudioAction
}

export interface AudioFinisher {
  finish(request: FinishRequest): Promise<FinishResult>
}

export interface AudioFinisherOptions {
  http: PoliteClient
  /** AppPaths.bin. */
  binDir: string
  run?: RunProcess
  platform?: NodeJS.Platform
  arch?: string
  /** Replaces the lookup of the shipped ffmpeg (tests). */
  ffmpeg?: () => string
}

const failureOf = (error: unknown, what: string): Error => {
  if (error instanceof MethodFailure || isAbortError(error)) return error as Error
  if (isAppError(error) && (error.code === 'NETWORK' || error.code === 'SERVICE_BUSY'))
    return new MethodFailure('network', `${what}: ${error.message}`)
  const message = error instanceof Error ? error.message : String(error)
  return new MethodFailure(/no space left/i.test(message) ? 'diskFull' : 'unknown', `${what}: ${message}`)
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  )

export function createAudioFinisher(options: AudioFinisherOptions): AudioFinisher {
  const { http, binDir, run = runProcess, platform = process.platform, arch = process.arch } = options
  const ffmpegPath = options.ffmpeg ?? (() => locateFfmpeg(binDir, platform, arch))

  /** Runs ffmpeg; resolves with its output lines, rejects with a MethodFailure when it fails. */
  async function ffmpeg(args: string[], what: string, signal?: AbortSignal): Promise<{ stdout: string[]; stderr: string[] }> {
    let command: string
    try {
      command = ffmpegPath()
    } catch (error) {
      throw error instanceof FfmpegUnavailable ? new MethodFailure('converterMissing', error.message) : failureOf(error, what)
    }
    const stdout: string[] = []
    const stderr: string[] = []
    const code = await run({
      command,
      args,
      signal,
      onStdoutLine: (line) => stdout.push(line),
      onStderrLine: (line) => {
        stderr.push(line)
        if (stderr.length > 200) stderr.shift()
      }
    }).catch((error) => Promise.reject(isAbortError(error) ? error : failureOf(error, `${what}: ffmpeg could not start`)))
    if (code !== 0) throw failureOf(new Error(stderr.at(-1) ?? `exit code ${code}`), `${what}: ffmpeg failed`)
    return { stdout, stderr }
  }

  async function probe(path: string, signal?: AbortSignal): Promise<AudioProbe> {
    const { stdout, stderr } = await ffmpeg(['-hide_banner', '-i', path, '-fflags', '+bitexact', '-f', 'ffmetadata', '-'], 'Reading the file', signal)
    return parseProbe(stdout, stderr)
  }

  // One look for the cover per album and download; a missing cover is remembered too.
  const covers = new Map<string, Promise<string | null>>()
  async function coverFor(workDir: string, albumId: string): Promise<string | null> {
    const key = `${workDir}\0${albumId}`
    let found = covers.get(key)
    if (!found) {
      found = (async () => {
        const cover = await fetchFullCover(http, albumId).catch((error) => Promise.reject(failureOf(error, 'Fetching the cover')))
        if (!cover) return null
        await mkdir(workDir, { recursive: true })
        const path = join(workDir, `cover.${cover.extension}`)
        await writeFile(path, cover.bytes)
        return path
      })()
      covers.set(key, found)
      found.catch(() => covers.delete(key))
    }
    const path = await found
    // The download's folder was cleared since (a restart, a retry): look again.
    if (path !== null && !(await exists(path))) {
      covers.delete(key)
      return coverFor(workDir, albumId)
    }
    return path
  }

  async function finish(request: FinishRequest): Promise<FinishResult> {
    const { source, tags, albumId, workDir, keepOriginal, allowLossless, signal } = request
    if (signal?.aborted) throw abortError()
    const before = await probe(source, signal)
    const cover = albumId ? await coverFor(workDir, albumId) : null
    const action = decideAction({ path: source, probe: before, wanted: tags, coverAvailable: cover !== null, allowLossless })
    if (action === 'keep') return { path: source, action }

    const extension = action === 'convert' ? '.mp3' : extname(source)
    // A kept original stays where it is; the new file is made in this download's own folder. Otherwise
    // the new file takes the place of the original, in the same folder.
    await mkdir(workDir, { recursive: true })
    const target = keepOriginal ? join(workDir, `${request.itemId}${extension}`) : join(dirname(source), `${parse(source).name}${extension}`)
    const partial = join(dirname(target), `${parse(target).name}.babidiboo-tag${extension}`)
    try {
      await ffmpeg(
        ffmpegTagArgs({
          input: source,
          output: partial,
          cover: cover !== null && canHoldCover(partial) ? cover : null,
          tags,
          audio: action === 'convert' ? { mp3Kbps: MP3_KBPS } : 'copy',
          keepPicture: true
        }),
        action === 'convert' ? 'Converting to MP3' : 'Writing the details',
        signal
      )
      await rename(partial, target)
    } catch (error) {
      await rm(partial, { force: true })
      throw error
    }
    if (!keepOriginal && target !== source) await rm(source, { force: true })
    return { path: target, action }
  }

  return { finish }
}
