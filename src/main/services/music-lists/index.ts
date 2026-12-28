// Music lists (SPEC › Music — links, Import from another service). A pasted link or an imported library file
// becomes a list that main runs by itself, whatever screen is open and across restarts: one job matches each
// line to the catalog (YouTube Music by name for a song the catalog lacks), waits and asks again while the
// catalog is busy, hands the ticked lines to Auto one at a time, and follows their downloads. Every change is
// stored line by line and sent to the screens as the changed lines (`lists.lines`) and the list's counts
// (`lists.changed`); a list that settles says so in the message bar.
import { AppError, isAppError } from '@shared/errors'
import { answers } from '@shared/downloadTargets'
import { canSend, canTick, isFound, lineSettled, pending, summarize, unique } from '@shared/musicLists'
import type {
  DownloadRow,
  GrabOutcome,
  ImportItem,
  ListAnswer,
  ListCheck,
  ListDownload,
  ListFound,
  ListKind,
  ListLine,
  ListStart,
  ListSummary,
  MusicList
} from '@shared/types'
import type { EventMap } from '@shared/ipc/events'
import type { EventBus } from '../../app/events'
import { transaction, type Db } from '../../db/database'
import type { DownloadsService } from '../downloads/types'
import type { GrabService } from '../grab'
import type { MusicCatalogService } from '../music-catalog'
import type { MusicFetcher } from '../music-fetch'
import type { PlaylistsService } from '../playlists'

export interface MusicListsService {
  /** Makes the list and starts matching it. Older lists from the same place (links, or files) that never sent anything go. */
  start(input: ListStart): MusicList
  /** Newest first. */
  all(): ListSummary[]
  /** Fails NOT_FOUND when the list is gone. */
  get(id: number): MusicList
  /** Ticks or unticks lines; only a line that can go to Auto is ticked. */
  tick(id: number, keys: readonly string[], on: boolean): void
  /** Sends the ticked lines to Auto, one at a time; a playlist's file is written as its songs finish. */
  download(id: number): void
  /** "Search by hand": the line is that song or album from now on. */
  choose(id: number, key: string, match: ListFound): void
  /** Answers Auto's question for a line (it goes to Auto again with the answer), or drops it from the download. */
  answer(id: number, key: string, answer: ListAnswer): void
  /** Asks the catalog again, or sends the line to Auto again, or retries its failed downloads. */
  retry(id: number, key: string): void
  /** Retry on every line that failed; with `failedOnly` false also on the lines nothing was found for. */
  retryAll(id: number, failedOnly: boolean): void
  /** "Try again later": Auto looks for a copy again each day by itself. */
  later(id: number, key: string): void
  remove(id: number): void
  /** Picks up where the lists were left (called once at startup, after the download queue started) and runs the job. */
  run(): void
  close(): void
}

export interface MusicListsOptions {
  db: Db
  events: EventBus
  music: Pick<MusicCatalogService, 'matchImport'>
  musicFetch: Pick<MusicFetcher, 'byName'>
  grab: Pick<GrabService, 'auto'>
  downloads: Pick<DownloadsService, 'list' | 'retry'>
  playlists: Pick<PlaylistsService, 'save'>
  now?: () => number
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** A busy catalog is asked again after as long as it has been busy, at least this long… */
const BUSY_MIN_WAIT = MINUTE
/** …and at most this long… */
const BUSY_MAX_WAIT = 10 * MINUTE
/** …until it has been busy this long: the line then shows as failed. */
const BUSY_GIVE_UP = HOUR
/** "Try again later" looks for a copy again this often. */
const LATER_EVERY = 24 * HOUR

const BLANK: ListLine = { check: { status: 'waiting' }, busySince: null, againAt: null, ticked: false, outcome: null, ask: null, reply: null, downloads: [] }

interface Held {
  list: MusicList
  /** The first item of each key: what the line is matched as. */
  firsts: Map<string, ImportItem>
  noticed: boolean
}

interface ListRow {
  id: number
  kind: ListKind
  source: MusicList['source']
  name: string
  unread: number | null
  items: string
  noticed: number
  created_at: number
}

const downloadState = (state: DownloadRow['state']): ListDownload['state'] => (state === 'done' ? 'done' : state === 'failed' ? 'failed' : 'going')

/** A busy service or a lost connection: worth asking again a little later. */
const transient = (error: unknown): boolean => isAppError(error) && (error.code === 'SERVICE_BUSY' || error.code === 'NETWORK')

/** When a service busy since `since` is asked again: after as long as it has been busy, within bounds; null once it has been busy too long. */
const busyWait = (since: number, t: number): number | null =>
  t - since >= BUSY_GIVE_UP ? null : t + Math.min(BUSY_MAX_WAIT, Math.max(BUSY_MIN_WAIT, t - since))

/** The line's outcome as its downloads stand: any failed download shows. */
const addedOutcome = (downloads: readonly ListDownload[]): 'added' | 'downloadFailed' => (downloads.some((d) => d.state === 'failed') ? 'downloadFailed' : 'added')

export function createMusicLists(options: MusicListsOptions): MusicListsService {
  const { db, events, music, musicFetch, grab, downloads, playlists } = options
  const now = options.now ?? Date.now

  const insertList = db.prepare('INSERT INTO music_lists (kind, source, name, unread, items, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
  const putLine = db.prepare('INSERT INTO music_list_lines (list_id, key, data) VALUES (?, ?, ?) ON CONFLICT (list_id, key) DO UPDATE SET data = excluded.data')
  const setNoticed = db.prepare('UPDATE music_lists SET noticed = ? WHERE id = ?')
  const dropLines = db.prepare('DELETE FROM music_list_lines WHERE list_id = ?')
  const dropList = db.prepare('DELETE FROM music_lists WHERE id = ?')
  const downloadedVideo = db.prepare("SELECT 1 FROM history WHERE item_kind = 'song' AND recording_id = ? LIMIT 1")

  const held = new Map<number, Held>()
  /** Download id → the line it was added for. */
  const tracked = new Map<number, { id: number; key: string }>()

  const hold = (list: MusicList, noticed: boolean): Held => {
    const firsts = new Map<string, ImportItem>()
    for (const item of list.items) if (!firsts.has(item.key)) firsts.set(item.key, item)
    const h = { list, firsts, noticed }
    held.set(list.id, h)
    for (const [key, line] of Object.entries(list.lines)) for (const d of line.downloads) tracked.set(d.id, { id: list.id, key })
    return h
  }

  for (const row of db.prepare('SELECT * FROM music_lists ORDER BY id').all() as unknown as ListRow[]) {
    const lines: Record<string, ListLine> = {}
    for (const l of db.prepare('SELECT key, data FROM music_list_lines WHERE list_id = ?').all(row.id) as { key: string; data: string }[]) lines[l.key] = JSON.parse(l.data) as ListLine
    const list: MusicList = { id: row.id, kind: row.kind, source: row.source, name: row.name, createdAt: row.created_at, items: JSON.parse(row.items) as ImportItem[], lines }
    if (row.unread !== null) list.unread = row.unread
    hold(list, row.noticed === 1)
  }

  const find = (id: number): Held => {
    const h = held.get(id)
    if (!h) throw new AppError('NOT_FOUND', `No music list ${id}`)
    return h
  }

  /** After any change: the counts go to the screens, and a list that just settled says so once. */
  const changed = (h: Held): void => {
    const summary = summarize(h.list)
    events.emit('lists.changed', summary)
    if (!summary.settled) {
      if (h.noticed) {
        h.noticed = false
        setNoticed.run(0, h.list.id)
      }
      return
    }
    if (h.noticed) return
    h.noticed = true
    setNoticed.run(1, h.list.id)
    notify(h.list, summary)
  }

  const notify = (list: MusicList, { counts }: ListSummary): void => {
    const base = { list: list.id, screen: list.kind === 'file' ? 'import' : 'music', name: list.name }
    const sent = Object.values(list.lines).some((l) => l.outcome !== null)
    if (!sent) {
      // A song or an album checked on screen is no news; a long list checked while the person was elsewhere is.
      if (list.kind === 'song' || list.kind === 'album') return
      events.emit('notes.push', { id: `list-done-${list.id}`, level: 'info', key: 'import:listChecked', params: { ...base, count: counts.found, total: Object.keys(list.lines).length }, action: 'list' })
      return
    }
    const left = counts.needsYou + counts.noCopy + counts.later + counts.notAdded
    events.emit('notes.push', {
      id: `list-done-${list.id}`,
      level: 'done',
      key: left === 0 ? 'import:listDone' : 'import:listDoneLeft',
      params: left === 0 ? { ...base, added: counts.added } : { ...base, added: counts.added, left },
      action: 'list'
    })
  }

  /** Stores and sends the lines that changed. Nothing happens for a list that was removed meanwhile. */
  const put = (h: Held, change: Record<string, ListLine>): void => {
    if (held.get(h.list.id) !== h) return
    const keys = Object.keys(change)
    if (keys.length === 0) return
    transaction(db, () => {
      for (const key of keys) putLine.run(h.list.id, key, JSON.stringify(change[key]))
    })
    Object.assign(h.list.lines, change)
    events.emit('lists.lines', { id: h.list.id, lines: change })
    changed(h)
  }

  const patch = (h: Held, key: string, part: Partial<ListLine>): void => {
    const line = h.list.lines[key]
    if (line) put(h, { [key]: { ...line, ...part } })
  }

  const lineOf = (h: Held, key: string): ListLine => {
    const line = h.list.lines[key]
    if (!line) throw new AppError('NOT_FOUND', `No line ${key} in music list ${h.list.id}`)
    return line
  }

  // —— the job ——

  let running = false
  let closed = false
  let timer: NodeJS.Timeout | undefined
  /** The catalog said it was busy: no line is matched before this (epoch ms). */
  let restUntil = 0
  /** Auto could not reach its services: no line is sent before this (epoch ms). */
  let sendRestUntil = 0

  /** The next step to take, or null when nothing is due now. */
  const next = (): (() => Promise<void>) | null => {
    const t = now()
    for (const h of held.values()) {
      const lines = Object.entries(h.list.lines)
      if (t >= sendRestUntil) {
        const queued = lines.find(([, l]) => l.outcome === 'queued' && (l.againAt === null || l.againAt <= t))
        if (queued) return () => send(h, queued[0])
        const later = lines.find(([, l]) => l.outcome === 'later' && l.againAt !== null && l.againAt <= t)
        if (later) return () => send(h, later[0])
      }
      if (t < restUntil) continue
      const waiting = lines.find(([, l]) => l.check.status === 'waiting' && (l.againAt === null || l.againAt <= t))
      if (waiting) return () => match(h, waiting[0])
    }
    return null
  }

  /** Wakes the job when the first line waiting for a time is due. */
  const schedule = (): void => {
    clearTimeout(timer)
    timer = undefined
    let at = Infinity
    for (const h of held.values()) {
      for (const l of Object.values(h.list.lines)) {
        if (l.againAt === null) continue
        if (l.outcome === 'later' || l.outcome === 'queued') at = Math.min(at, Math.max(l.againAt, sendRestUntil))
        else if (l.check.status === 'waiting') at = Math.min(at, Math.max(l.againAt, restUntil))
      }
    }
    if (at !== Infinity) timer = setTimeout(kick, Math.max(0, at - now()))
  }

  const kick = (): void => {
    if (running || closed) return
    running = true
    void (async () => {
      for (;;) {
        const step = closed ? null : next()
        if (!step) {
          // Set before anything else runs, so a kick that comes now starts the job again.
          running = false
          if (!closed) schedule()
          return
        }
        try {
          await step()
        } catch (error) {
          console.error('[lists] a step failed', error)
        }
      }
    })()
  }

  /** A song the catalog lacks, looked for on YouTube Music. Busy or unreachable: thrown, so the line waits as for a busy catalog. */
  const viaYoutubeMusic = async (item: ImportItem): Promise<ListCheck | null> => {
    try {
      const hit = await musicFetch.byName({ artist: item.artist, title: item.title, album: item.album ?? '', durationSeconds: item.durationSeconds ?? null })
      if (!hit) return null
      // The song is tagged with the names the list gave; YouTube Music's stand in only where the list has none.
      const artist = item.artist || hit.artist
      const album = item.album ?? (hit.album || null)
      return {
        status: 'ytm',
        target: { kind: 'ytmSong', videoId: hit.videoId, title: item.title, artist, album, durationSeconds: hit.durationSeconds },
        title: item.title,
        artist,
        album,
        mark: downloadedVideo.get(hit.videoId) ? 'downloaded' : 'none'
      }
    } catch (error) {
      if (transient(error)) throw error
      console.error('[lists] YouTube Music could not be searched by name', error)
      return null
    }
  }

  const match = async (h: Held, key: string): Promise<void> => {
    const item = h.firsts.get(key)
    if (!item) return
    patch(h, key, { check: { status: 'matching' } })
    let check: ListCheck
    try {
      check = await music.matchImport({ kind: item.kind, artist: item.artist, title: item.title, album: item.album })
      if (check.status === 'notFound' && item.kind === 'song') check = (await viaYoutubeMusic(item)) ?? check
    } catch (error) {
      const line = h.list.lines[key]
      if (!line) return
      if (transient(error)) {
        const t = now()
        const since = line.busySince ?? t
        const againAt = busyWait(since, t)
        if (againAt === null) {
          patch(h, key, { check: { status: 'failed' }, busySince: null, againAt: null })
          return
        }
        restUntil = againAt
        patch(h, key, { check: { status: 'waiting' }, busySince: since, againAt })
        return
      }
      console.error('[lists] the catalog could not match a line', error)
      patch(h, key, { check: { status: 'failed' }, busySince: null, againAt: null })
      return
    }
    patch(h, key, { check, busySince: null, againAt: null, ticked: canTick(check) })
  }

  const follow = (h: Held, key: string, list: readonly ListDownload[]): void => {
    for (const d of list) tracked.set(d.id, { id: h.list.id, key })
  }

  const unfollow = (line: ListLine): void => {
    for (const d of line.downloads) tracked.delete(d.id)
  }

  const send = async (h: Held, key: string): Promise<void> => {
    const line = lineOf(h, key)
    const check = line.check
    if (!isFound(check)) {
      patch(h, key, { outcome: null })
      return
    }
    const wasLater = line.outcome === 'later'
    patch(h, key, { outcome: 'sending' })
    let outcome: GrabOutcome
    try {
      outcome = await grab.auto(check.target, line.reply?.choice, line.reply?.vpnAccepted, line.reply?.format)
    } catch (error) {
      const t = now()
      if (transient(error)) {
        // Asked again after a while, as a busy catalog is; the line stays where it was meanwhile.
        const since = line.busySince ?? t
        const againAt = busyWait(since, t)
        if (againAt !== null) {
          sendRestUntil = againAt
          patch(h, key, { outcome: wasLater ? 'later' : 'queued', busySince: since, againAt })
          return
        }
      } else console.error('[lists] Auto could not be asked', error)
      // A line on the daily recheck stays on it; any other line shows as failed.
      if (wasLater) patch(h, key, { outcome: 'later', busySince: null, againAt: t + LATER_EVERY, reply: null })
      else patch(h, key, { outcome: 'failed', busySince: null, againAt: null, reply: null })
      return
    }
    const done = { ask: null, reply: null, againAt: null, busySince: null }
    switch (outcome.status) {
      case 'queued': {
        const rows = new Map(downloads.list().map((r) => [r.id, r]))
        const list = outcome.downloadIds.map((id): ListDownload => {
          const row = rows.get(id)
          return { id, state: row ? downloadState(row.state) : 'going' }
        })
        follow(h, key, list)
        patch(h, key, { ...done, outcome: addedOutcome(list), downloads: list })
        return
      }
      case 'alreadyQueued': {
        const list = downloads
          .list()
          .filter((r) => r.state !== 'done' && answers(r, check.target))
          .map((r): ListDownload => ({ id: r.id, state: downloadState(r.state) }))
        follow(h, key, list)
        patch(h, key, { ...done, outcome: addedOutcome(list), downloads: list })
        return
      }
      case 'noMatch':
        if (wasLater) patch(h, key, { ...done, outcome: 'later', againAt: now() + LATER_EVERY })
        else patch(h, key, { ...done, outcome: 'noCopy' })
        return
      default:
        // A question: the list goes on without this line. The answers given so far stay for the next ask.
        patch(h, key, { outcome: 'needsYou', ask: outcome, againAt: null, busySince: null })
    }
  }

  // —— downloads ——

  const onDownload = (id: number, state: ListDownload['state'] | 'removed'): void => {
    const at = tracked.get(id)
    if (!at) return
    const h = held.get(at.id)
    const line = h?.list.lines[at.key]
    if (!h || !line) {
      tracked.delete(id)
      return
    }
    const before = line.downloads.find((d) => d.id === id)
    if (!before) return
    const after = state === 'removed' ? (before.state === 'going' ? 'failed' : before.state) : state
    if (state === 'removed') tracked.delete(id)
    if (after === before.state) return
    const list = line.downloads.map((d) => (d.id === id ? { id, state: after } : d))
    patch(h, at.key, { downloads: list, outcome: line.outcome === 'added' || line.outcome === 'downloadFailed' ? addedOutcome(list) : line.outcome })
  }

  const unsubscribe = events.subscribe((event, payload) => {
    // The generic listener does not narrow the payload by its event name.
    if (event === 'downloads.updated') {
      const row = payload as EventMap['downloads.updated']
      onDownload(row.id, downloadState(row.state))
    } else if (event === 'downloads.removed') onDownload((payload as EventMap['downloads.removed']).id, 'removed')
  })

  // —— actions ——

  const remove = (id: number): void => {
    const h = held.get(id)
    if (!h) return
    for (const line of Object.values(h.list.lines)) unfollow(line)
    transaction(db, () => {
      dropLines.run(id)
      dropList.run(id)
    })
    held.delete(id)
    events.emit('lists.removed', { id })
  }

  /** What Retry does for one line; null when Retry does not apply to it. */
  const retried = (line: ListLine): ListLine | null => {
    if (line.check.status === 'failed' || line.check.status === 'notFound') {
      return { ...line, check: { status: 'waiting' }, busySince: null, againAt: null }
    }
    if (line.outcome === 'downloadFailed') {
      const rows = new Set(downloads.list().map((r) => r.id))
      const failed = line.downloads.filter((d) => d.state === 'failed')
      if (failed.some((d) => rows.has(d.id))) {
        for (const d of failed) if (rows.has(d.id)) downloads.retry(d.id)
        const list = line.downloads.filter((d) => d.state !== 'failed' || rows.has(d.id)).map((d) => (d.state === 'failed' ? { id: d.id, state: 'going' as const } : d))
        return { ...line, outcome: addedOutcome(list), downloads: list }
      }
      // The failed rows were cleared from Downloads: Auto is asked again.
      unfollow(line)
      return { ...line, outcome: 'queued', downloads: [] }
    }
    if (line.outcome === 'failed' || line.outcome === 'noCopy' || line.outcome === 'later' || line.outcome === 'needsYou') {
      return { ...line, outcome: 'queued', againAt: null, busySince: null }
    }
    return null
  }

  return {
    start(input) {
      const { kind, source, name, items, unread } =
        'contents' in input ? input.contents : { kind: 'file' as const, source: input.file.source, name: input.name, items: input.file.items, unread: undefined }
      // Lists from the same place that never sent anything are left behind by a new one.
      const fromFile = kind === 'file'
      for (const h of [...held.values()]) {
        if ((h.list.kind === 'file') === fromFile && Object.values(h.list.lines).every((l) => l.outcome === null)) remove(h.list.id)
      }
      const createdAt = now()
      const lines: Record<string, ListLine> = {}
      for (const item of unique(items)) lines[item.key] = BLANK
      const id = transaction(db, () => {
        const { id } = insertList.get(kind, source, name, unread ?? null, JSON.stringify(items), createdAt) as { id: number }
        for (const key of Object.keys(lines)) putLine.run(id, key, JSON.stringify(BLANK))
        return id
      })
      const list: MusicList = { id, kind, source, name, createdAt, items, lines }
      if (unread !== undefined) list.unread = unread
      const h = hold(list, false)
      changed(h)
      kick()
      return list
    },

    all: () => [...held.values()].map((h) => summarize(h.list)).reverse(),

    get: (id) => find(id).list,

    tick(id, keys, on) {
      const h = find(id)
      const change: Record<string, ListLine> = {}
      for (const key of keys) {
        const line = h.list.lines[key]
        if (!line || line.ticked === on || (on && !canTick(line.check))) continue
        change[key] = { ...line, ticked: on }
      }
      put(h, change)
    },

    download(id) {
      const h = find(id)
      const change: Record<string, ListLine> = {}
      for (const [key, line] of Object.entries(h.list.lines)) {
        if (canSend(line)) change[key] = { ...line, outcome: 'queued' }
      }
      put(h, change)
      if (h.list.kind === 'playlist') {
        const lines = h.list.lines
        const songs = h.list.items.flatMap((item) => {
          const line = lines[item.key]
          if (!line || !isFound(line.check)) return []
          if (!line.ticked && line.check.mark !== 'downloaded' && line.outcome === null) return []
          const target = line.check.target
          // The link's length first: the file's own is read only when the link gave none.
          if (target.kind === 'song') return [{ recordingId: target.recordingId, seconds: item.durationSeconds ?? null }]
          if (target.kind === 'ytmSong') return [{ recordingId: target.videoId, seconds: item.durationSeconds ?? target.durationSeconds }]
          return []
        })
        // The songs download all the same when the file cannot be written.
        playlists.save(h.list.name, songs).catch((error) => console.error('[lists] could not save the playlist', error))
      }
      kick()
    },

    choose(id, key, match) {
      const h = find(id)
      const line = lineOf(h, key)
      unfollow(line)
      put(h, { [key]: { ...BLANK, check: match, ticked: canTick(match) } })
    },

    answer(id, key, { skip, ...reply }) {
      const h = find(id)
      const line = lineOf(h, key)
      if (line.outcome !== 'needsYou') return
      if (skip) {
        patch(h, key, { outcome: null, ticked: false, ask: null, reply: null })
        return
      }
      patch(h, key, { outcome: 'queued', ask: null, reply: { ...line.reply, ...reply } })
      kick()
    },

    retry(id, key) {
      const h = find(id)
      const line = retried(lineOf(h, key))
      if (!line) return
      put(h, { [key]: line })
      kick()
    },

    retryAll(id, failedOnly) {
      const h = find(id)
      const change: Record<string, ListLine> = {}
      for (const [key, line] of Object.entries(h.list.lines)) {
        const failed = line.check.status === 'failed' || line.outcome === 'failed' || line.outcome === 'downloadFailed'
        const missed = line.check.status === 'notFound' || line.outcome === 'noCopy' || line.outcome === 'later'
        if (!failed && (failedOnly || !missed)) continue
        const after = retried(line)
        if (after) change[key] = after
      }
      put(h, change)
      kick()
    },

    later(id, key) {
      const h = find(id)
      const line = lineOf(h, key)
      if (!isFound(line.check) || line.outcome === null || line.outcome === 'queued' || line.outcome === 'sending' || line.outcome === 'added') return
      patch(h, key, { outcome: 'later', ask: null, againAt: now() + LATER_EVERY })
      schedule()
    },

    remove,

    run() {
      const rows = new Map(downloads.list().map((r) => [r.id, r]))
      for (const h of held.values()) {
        const change: Record<string, ListLine> = {}
        for (const [key, line] of Object.entries(h.list.lines)) {
          let after = line
          // Cut short by the last quit: asked again.
          if (pending(line.check) && line.check.status === 'matching') after = { ...after, check: { status: 'waiting' } }
          if (line.outcome === 'sending') after = { ...after, outcome: 'queued' }
          // A service that was busy before the quit gets its full hour again from now.
          if (line.busySince !== null) after = { ...after, busySince: null }
          if (line.downloads.length > 0) {
            const list = line.downloads.map((d): ListDownload => {
              const row = rows.get(d.id)
              const state = row ? downloadState(row.state) : d.state === 'going' ? 'failed' : d.state
              return state === d.state ? d : { id: d.id, state }
            })
            if (list.some((d, i) => d !== line.downloads[i])) {
              after = { ...after, downloads: list, outcome: line.outcome === 'added' || line.outcome === 'downloadFailed' ? addedOutcome(list) : line.outcome }
            }
          }
          if (after !== line) change[key] = after
        }
        put(h, change)
      }
      kick()
    },

    close() {
      closed = true
      clearTimeout(timer)
      timer = undefined
      unsubscribe()
    }
  }
}
