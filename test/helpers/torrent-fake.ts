// A stand-in for the librqbit helper: speaks the same line protocol, keeps its torrents in memory
// and writes real files when a torrent finishes, so the engine's disk checks see what a real
// helper would leave. Tests drive time by hand (finish, tick, crash, limitReached).
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { HelperProcess, LaunchHelper } from '../../src/main/services/torrent/process'
import type { HelperEvent, TorrentStatus } from '../../src/main/services/torrent/protocol'

export interface FakeTorrent {
  infohash: string
  name: string
  private?: boolean
  pieceLength?: number
  files: { path: string; size: number }[]
}

interface Live {
  torrent: FakeTorrent
  folder: string
  selected: Set<number>
  overrides: Map<number, string>
  paused: boolean
  progress: number
  uploaded: number
  limits: { stopAtUploadedBytes?: number; stopAtEpochMs?: number } | null
  errored: { code: string; message: string } | null
}

type Args = Record<string, unknown>

/** `handle` answers this when the answer comes later (a held `readHead`). */
const LATER = Symbol('later')

export class FakeHelper {
  readonly catalog = new Map<string, FakeTorrent>()
  /** Infohashes whose .torrent the helper keeps in its state folder; survives crashes. */
  readonly stored = new Set<string>()
  /** Every request seen, across restarts. */
  readonly requests: ({ id: number; cmd: string } & Args)[] = []
  /** Torrents of the running process. */
  live = new Map<string, Live>()
  launches = 0
  /** The arguments of every launch, oldest first. */
  launchArgs: string[][] = []
  /** Answer `add` with this error when it returns one. */
  addFailure: ((args: Args) => { code: string; message: string } | null) | null = null
  /** First N `status` calls on a paused torrent still say "checking". */
  checkingPolls = 0
  /** Bytes the disk check could not verify, per infohash. */
  unverified = new Map<string, number>()
  /** Protocol version the helper announces. */
  protocol = 3
  /** `readHead` waits (no one shares the head yet) until releaseHeads() or a `cancel`. */
  holdHeads = false
  private heldHeads = new Map<number, Args>()

  private process: FakeProcess | null = null

  add(torrent: FakeTorrent): FakeTorrent {
    this.catalog.set(torrent.infohash, torrent)
    return torrent
  }

  readonly launch: LaunchHelper = (args) => {
    this.launches++
    this.launchArgs.push(args)
    this.live = new Map()
    this.heldHeads.clear()
    this.process = new FakeProcess(this)
    return this.process
  }

  /** Requests of one kind, oldest first. */
  sent(cmd: string): ({ id: number; cmd: string } & Args)[] {
    return this.requests.filter((r) => r.cmd === cmd)
  }

  // ── what a test can make happen ───────────────────────────────────────────
  tick(): void {
    this.emit({ event: 'status', torrents: [...this.live.values()].map((l) => this.describe(l, false)) })
  }

  setProgress(infohash: string, progress: number): void {
    this.liveOf(infohash).progress = progress
    this.tick()
  }

  /** Completes the torrent: its selected files appear on disk and a status event says so. */
  finish(infohash: string, uploaded = 0): void {
    const live = this.liveOf(infohash)
    live.progress = 1
    live.uploaded += uploaded
    this.writeFiles(live)
    this.tick()
  }

  upload(infohash: string, bytes: number): void {
    this.liveOf(infohash).uploaded += bytes
  }

  fail(infohash: string, code: string, message: string): void {
    this.liveOf(infohash).errored = { code, message }
    this.tick()
  }

  limitReached(infohash: string, reason: 'ratio' | 'time'): void {
    this.live.delete(infohash)
    this.emit({ event: 'limitReached', infohash, reason })
  }

  crash(reason = 'killed by SIGSEGV'): void {
    this.process?.die(reason)
  }

  liveOf(infohash: string): Live {
    const live = this.live.get(infohash)
    if (!live) throw new Error(`the fake helper does not run ${infohash}`)
    return live
  }

  /** Answers the held `readHead` requests, writing their heads. */
  releaseHeads(): void {
    this.holdHeads = false
    for (const [id, args] of this.heldHeads) this.process?.emitLine(JSON.stringify({ id, ok: true, result: this.writeHead(args) }))
    this.heldHeads.clear()
  }

  pathOf(live: Live, index: number): string {
    return live.overrides.get(index) ?? join(live.folder, live.torrent.name, live.torrent.files[index]!.path)
  }

  // ── protocol ──────────────────────────────────────────────────────────────
  emit(event: HelperEvent): void {
    this.process?.emitLine(JSON.stringify(event))
  }

  handle(id: number, cmd: string, args: Args): unknown {
    switch (cmd) {
      case 'hello':
        return { protocol: this.protocol, version: 'fake', listenPort: 51413 }
      case 'add':
        return this.addTorrent(args)
      case 'list':
        return [...this.live.values()].map((l) => this.describe(l, true))
      case 'status':
        return this.describe(this.liveByHash(args.infohash), true)
      case 'pause':
        this.liveByHash(args.infohash).paused = true
        return {}
      case 'resume':
        this.liveByHash(args.infohash).paused = false
        return {}
      case 'remove': {
        const live = this.liveByHash(args.infohash)
        this.live.delete(live.torrent.infohash)
        return {}
      }
      case 'relocate': {
        const live = this.liveByHash(args.infohash)
        for (const f of args.files as { index: number; path: string }[]) live.overrides.set(f.index, f.path)
        return {}
      }
      case 'setLimits':
        this.liveByHash(args.infohash).limits = (args.limits as Live['limits']) ?? null
        return {}
      case 'readHead':
        this.liveByHash(args.infohash)
        if (!this.holdHeads) return this.writeHead(args)
        this.heldHeads.set(id, args)
        return LATER
      case 'cancel': {
        const held = this.heldHeads.delete(Number(args.target))
        if (held) queueMicrotask(() => this.process?.emitLine(JSON.stringify({ id: args.target, ok: false, error: { code: 'cancelled', message: 'cancelled' } })))
        return { cancelled: held }
      }
      case 'resolved':
      case 'shutdown':
        return {}
      default:
        throw new FakeError('bad_request', `unknown command ${cmd}`)
    }
  }

  private liveByHash(infohash: unknown): Live {
    const live = this.live.get(String(infohash))
    if (!live) throw new FakeError('not_found', `no torrent ${String(infohash)} here`)
    return live
  }

  /** Like writeFiles, at most 64 bytes stand for the content; the answer gives the real count. */
  private writeHead(args: Args): { bytes: number } {
    const live = this.liveByHash(args.infohash)
    const size = live.torrent.files[Number(args.fileIndex)]!.size
    const bytes = Math.min(size, Number(args.bytes))
    writeFileSync(String(args.path), 'h'.repeat(Math.min(bytes, 64)))
    return { bytes }
  }

  private addTorrent(args: Args): unknown {
    const injected = this.addFailure?.(args)
    if (injected) throw new FakeError(injected.code, injected.message)
    const source = args.source as { type: string; uri?: string; data?: string; infohash?: string }
    let infohash: string
    if (source.type === 'magnet') infohash = /btih:([0-9a-f]+)/i.exec(source.uri ?? '')?.[1]?.toLowerCase() ?? ''
    else if (source.type === 'torrentBase64') infohash = Buffer.from(source.data ?? '', 'base64').toString('utf8')
    else {
      infohash = source.infohash ?? ''
      if (!this.stored.has(infohash)) throw new FakeError('bad_source', `no stored copy of torrent ${infohash}`)
    }
    const torrent = this.catalog.get(infohash)
    if (!torrent) throw new FakeError('bad_source', `unknown torrent ${infohash}`)
    this.stored.add(infohash)

    const files = args.files as number[] | undefined
    const overrides = new Map((args.pathOverrides as { index: number; path: string }[] | undefined)?.map((o) => [o.index, o.path]))
    let live = this.live.get(infohash)
    const alreadyManaged = live !== undefined
    if (!live) {
      live = {
        torrent,
        folder: String(args.folder),
        selected: new Set(files ?? torrent.files.map((_, i) => i)),
        overrides,
        paused: args.paused === true,
        progress: 0,
        uploaded: 0,
        limits: (args.limits as Live['limits']) ?? null,
        errored: null
      }
      for (const index of live.selected) {
        // Restoring: the data is already there when every kept file exists.
        if (live.overrides.has(index) && !existsSync(live.overrides.get(index)!)) throw new FakeError('io', `missing ${live.overrides.get(index)}`)
      }
      this.live.set(infohash, live)
    } else {
      if (files) live.selected = new Set(files)
      for (const [index, path] of overrides) live.overrides.set(index, path)
      if (args.paused !== true) live.paused = false
      if (args.limits) live.limits = args.limits as Live['limits']
    }
    const selected = [...live.selected]
    return {
      infohash,
      name: torrent.name,
      private: torrent.private === true,
      totalBytes: selected.reduce((sum, i) => sum + torrent.files[i]!.size, 0),
      files: torrent.files.map((f, index) => ({ index, relativePath: join(torrent.name, f.path).replace(/\\/g, '/'), size: f.size })),
      alreadyManaged
    }
  }

  private writeFiles(live: Live): void {
    for (const index of live.selected) {
      const path = this.pathOf(live, index)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, 'x'.repeat(Math.min(live.torrent.files[index]!.size, 64)))
    }
  }

  private describe(live: Live, withFiles: boolean): TorrentStatus {
    const infohash = live.torrent.infohash
    const selectedBytes = [...live.selected].reduce((sum, i) => sum + live.torrent.files[i]!.size, 0)
    const everyKeptFileThere = [...live.selected].every((i) => existsSync(this.pathOf(live, i)))
    let state: TorrentStatus['state'] = live.paused ? 'paused' : live.progress >= 1 ? 'seeding' : 'downloading'
    if (live.errored) state = 'error'
    if (live.paused && this.checkingPolls > 0 && withFiles) {
      this.checkingPolls--
      state = 'checking'
    }
    // A torrent restored from disk is "finished" when its kept files are there and verify.
    const checkedFinished = live.paused && live.progress === 0 && everyKeptFileThere && (this.unverified.get(infohash) ?? 0) === 0
    const finished = live.progress >= 1 || checkedFinished
    const missing = this.unverified.get(infohash) ?? 0
    return {
      infohash,
      name: live.torrent.name,
      state,
      progress: finished ? 1 : live.progress,
      selectedBytes,
      doneBytes: live.paused && live.progress === 0 && everyKeptFileThere ? selectedBytes - missing : Math.round(selectedBytes * live.progress),
      uploadedBytes: live.uploaded,
      pieceLength: live.torrent.pieceLength ?? 1000,
      downBytesPerSec: 0,
      upBytesPerSec: 0,
      peers: 0,
      finished,
      error: live.errored ? { code: live.errored.code as never, message: live.errored.message } : null,
      ...(withFiles
        ? {
            files: live.torrent.files.map((f, index) => ({
              index,
              path: this.pathOf(live, index),
              size: f.size,
              haveBytes: live.selected.has(index) ? Math.round(f.size * live.progress) : 0,
              selected: live.selected.has(index)
            }))
          }
        : {})
    }
  }
}

class FakeError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}

class FakeProcess implements HelperProcess {
  private lineListeners: ((line: string) => void)[] = []
  private exitListeners: ((reason: string) => void)[] = []
  private dead = false

  constructor(private readonly helper: FakeHelper) {}

  write(line: string): void {
    if (this.dead) throw new Error('write after the helper died')
    const request = JSON.parse(line) as { id: number; cmd: string } & Args
    this.helper.requests.push(request)
    queueMicrotask(() => {
      if (this.dead) return
      try {
        const result = this.helper.handle(request.id, request.cmd, request)
        if (result !== LATER) this.emitLine(JSON.stringify({ id: request.id, ok: true, result }))
        if (request.cmd === 'shutdown') this.die('exit code 0')
      } catch (error) {
        if (!(error instanceof FakeError)) throw error
        this.emitLine(JSON.stringify({ id: request.id, ok: false, error: { code: error.code, message: error.message } }))
      }
    })
  }

  onLine(listener: (line: string) => void): void {
    this.lineListeners.push(listener)
  }

  onExit(listener: (reason: string) => void): void {
    this.exitListeners.push(listener)
  }

  closeInput(): void {
    queueMicrotask(() => this.die('exit code 0'))
  }

  kill(): void {
    this.die('killed')
  }

  emitLine(line: string): void {
    if (this.dead) return
    for (const listener of this.lineListeners) listener(line)
  }

  die(reason: string): void {
    if (this.dead) return
    this.dead = true
    for (const listener of this.exitListeners) listener(reason)
  }
}
