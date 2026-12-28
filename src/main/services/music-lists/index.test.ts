import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { createTestDb } from '@test/helpers/db'
import { AppError } from '@shared/errors'
import type { DownloadRow, GrabOutcome, GrabTarget, ImportItem, ImportLine, ImportMatch, LinkContents, ListLine, Note } from '@shared/types'
import type { Db } from '../../db/database'
import { createEventBus, type EventBus } from '../../app/events'
import type { Candidate, WantedTrack } from '../music-fetch'
import { createMusicLists, type MusicListsService } from '.'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const ALBUM = '99999999-9999-4999-8999-999999999999'
const rec = (n: number) => `${n}${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`

const song = (title: string): ImportItem => ({ key: `s:${title}`, kind: 'song', artist: 'Linkin Park', title, album: null, group: 'playlist', playlist: 'Mix' })
const found = (n: number, mark: 'none' | 'downloaded' = 'none'): ImportMatch => ({
  status: 'found',
  target: { kind: 'song', recordingId: rec(n), albumId: ALBUM },
  title: `Song ${n}`,
  artist: 'Linkin Park',
  album: 'Meteora',
  albumId: ALBUM,
  artistId: 'a',
  coverUrl: null,
  mark
})
const playlist = (...titles: string[]): { contents: LinkContents } => ({
  contents: { source: 'spotify', kind: 'playlist', name: 'Mix', items: titles.map(song) }
})

let db: Db
let events: EventBus
let answers: Record<string, ImportMatch | Error | 'hang'>
let matchImport: Mock<(line: ImportLine) => Promise<ImportMatch>>
let byName: Mock<(input: WantedTrack) => Promise<Candidate | null>>
let auto: Mock<(target: GrabTarget, choice?: 'again' | 'missing' | 'all', vpnAccepted?: boolean) => Promise<GrabOutcome>>
let rows: DownloadRow[]
let retryDownload: Mock<(id: number) => void>
let save: Mock<(name: string, songs: readonly { recordingId: string; seconds?: number | null }[]) => Promise<void>>
let notes: Note[]
let lists: MusicListsService

const make = (): MusicListsService =>
  createMusicLists({
    db,
    events,
    music: { matchImport },
    musicFetch: { byName },
    grab: { auto },
    downloads: { list: () => rows, retry: retryDownload },
    playlists: { save }
  })

/** Lets the job take every step that is due now. */
const settle = () => vi.advanceTimersByTimeAsync(0)
const line = (id: number, title: string): ListLine => lists.get(id).lines[`s:${title}`]!
const row = (id: number, state: DownloadRow['state']) => ({ id, state }) as DownloadRow

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 })
  db = createTestDb()
  events = createEventBus()
  answers = {}
  matchImport = vi.fn(async (l: ImportLine) => {
    const a = answers[l.title] ?? { status: 'notFound' }
    if (a === 'hang') return new Promise<ImportMatch>(() => {})
    if (a instanceof Error) throw a
    return a
  })
  byName = vi.fn(async () => null)
  auto = vi.fn(async () => ({ status: 'queued', title: 't', downloadIds: [7] }) as GrabOutcome)
  rows = []
  retryDownload = vi.fn()
  save = vi.fn(async () => {})
  notes = []
  events.subscribe((event, payload) => {
    if (event === 'notes.push') notes.push(payload as Note)
  })
  lists = make()
  lists.run()
})
afterEach(() => {
  lists.close()
  vi.useRealTimers()
})

describe('music lists', () => {
  it('matches every line, ticks what was found, and finds a missing song on YouTube Music by name', async () => {
    answers = { One: found(1), Two: found(2, 'downloaded') }
    byName.mockImplementation(async (w) =>
      w.title === 'Three' ? { videoId: 'abcdefghijk', title: 'Three', artist: '', album: null, durationSeconds: 200, isSong: true } : null
    )
    const { id } = lists.start(playlist('One', 'Two', 'Three', 'Four'))
    await settle()
    expect(line(id, 'One')).toMatchObject({ check: { status: 'found' }, ticked: true })
    expect(line(id, 'Two')).toMatchObject({ check: { status: 'found', mark: 'downloaded' }, ticked: false })
    expect(line(id, 'Three')).toMatchObject({
      check: { status: 'ytm', artist: 'Linkin Park', target: { kind: 'ytmSong', videoId: 'abcdefghijk', artist: 'Linkin Park' } },
      ticked: true
    })
    expect(line(id, 'Four').check).toEqual({ status: 'notFound' })
    expect(lists.all()[0]!.counts).toMatchObject({ total: 4, found: 2, ytm: 1, have: 1, notFound: 1 })
  })

  it("searches YouTube Music with the link's length, tags the song with the link's names, and keeps the length for the playlist file", async () => {
    const item: ImportItem = { ...song('Numb'), album: 'Meteora', durationSeconds: 185 }
    byName.mockResolvedValue({ videoId: 'abcdefghijk', title: 'Numb (Official Video)', artist: 'Linkin Park - Topic', album: 'Numb / Encore', durationSeconds: 207, isSong: true })
    const { id } = lists.start({ contents: { source: 'spotify', kind: 'playlist', name: 'Mix', items: [item] } })
    await settle()
    expect(byName).toHaveBeenCalledWith({ artist: 'Linkin Park', title: 'Numb', album: 'Meteora', durationSeconds: 185 })
    expect(line(id, 'Numb').check).toMatchObject({
      status: 'ytm',
      title: 'Numb',
      artist: 'Linkin Park',
      album: 'Meteora',
      target: { kind: 'ytmSong', videoId: 'abcdefghijk', title: 'Numb', artist: 'Linkin Park', album: 'Meteora', durationSeconds: 207 }
    })
    lists.download(id)
    await settle()
    expect(save).toHaveBeenCalledWith('Mix', [{ recordingId: 'abcdefghijk', seconds: 185 }])
  })

  it('waits for a busy YouTube Music instead of saying the song is not there', async () => {
    byName.mockRejectedValueOnce(new AppError('NETWORK', 'offline'))
    byName.mockResolvedValue({ videoId: 'abcdefghijk', title: 'Numb', artist: 'Linkin Park', album: null, durationSeconds: 185, isSong: true })
    const { id } = lists.start(playlist('Numb'))
    await settle()
    expect(line(id, 'Numb')).toMatchObject({ check: { status: 'waiting' }, busySince: 1_000_000, againAt: 1_000_000 + MINUTE })
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(line(id, 'Numb')).toMatchObject({ check: { status: 'ytm' }, busySince: null, againAt: null })
  })

  it('sends a line again after a while when Auto cannot reach its services', async () => {
    answers = { One: found(1) }
    auto.mockRejectedValueOnce(new AppError('SERVICE_BUSY', 'busy'))
    const { id } = lists.start(playlist('One'))
    await settle()
    lists.download(id)
    await settle()
    expect(line(id, 'One')).toMatchObject({ outcome: 'queued', busySince: 1_000_000, againAt: 1_000_000 + MINUTE })
    expect(lists.all()[0]!.settled).toBe(false)
    await vi.advanceTimersByTimeAsync(MINUTE - 1)
    expect(auto).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(line(id, 'One')).toMatchObject({ outcome: 'added', busySince: null, againAt: null, downloads: [{ id: 7, state: 'going' }] })
  })

  it('keeps a line on the daily recheck when Auto fails on it', async () => {
    answers = { One: found(1) }
    auto.mockResolvedValue({ status: 'noMatch', title: 't', waiting: [] })
    const { id } = lists.start(playlist('One'))
    await settle()
    lists.download(id)
    await settle()
    lists.later(id, 's:One')
    auto.mockRejectedValue(new Error('broken'))
    await vi.advanceTimersByTimeAsync(24 * HOUR)
    expect(auto).toHaveBeenCalledTimes(2)
    expect(line(id, 'One')).toMatchObject({ outcome: 'later', againAt: Date.now() + 24 * HOUR })
  })

  it('gives a catalog that was busy before a restart its full hour again', async () => {
    answers = { One: new AppError('SERVICE_BUSY', 'busy') }
    const { id } = lists.start(playlist('One'))
    await vi.advanceTimersByTimeAsync(50 * MINUTE)
    expect(line(id, 'One').busySince).toBe(1_000_000)
    lists.close()

    lists = make()
    lists.run()
    const restarted = Date.now()
    expect(line(id, 'One').busySince).toBeNull()
    await vi.advanceTimersByTimeAsync(30 * MINUTE)
    // Eighty minutes busy in all, but only thirty since the restart: still waiting.
    expect(line(id, 'One').check).toEqual({ status: 'waiting' })
    expect(line(id, 'One').busySince).toBeGreaterThanOrEqual(restarted)
  })

  it('waits longer each time the catalog is busy, and shows the line failed after an hour of it', async () => {
    answers = { One: new AppError('SERVICE_BUSY', 'busy') }
    const { id } = lists.start(playlist('One'))
    await settle()
    expect(line(id, 'One')).toMatchObject({ check: { status: 'waiting' }, busySince: 1_000_000, againAt: 1_000_000 + MINUTE })
    expect(lists.all()[0]!.counts.busy).toBe(1)
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(matchImport).toHaveBeenCalledTimes(2)
    // Asked again after as long as it has been busy: two minutes in all.
    expect(line(id, 'One').againAt).toBe(1_000_000 + 2 * MINUTE)

    await vi.advanceTimersByTimeAsync(2 * HOUR)
    expect(line(id, 'One').check).toEqual({ status: 'failed' })
    // 1, 2, 4, 8 minutes, then every 10 until the hour is out.
    expect(matchImport.mock.calls.length).toBeLessThan(15)

    answers = { One: found(1) }
    lists.retry(id, 's:One')
    await settle()
    expect(line(id, 'One')).toMatchObject({ check: { status: 'found' }, busySince: null })
  })

  it('hands ticked lines to Auto, follows their downloads, and retries a failed one', async () => {
    answers = { One: found(1), Two: found(2) }
    const { id } = lists.start(playlist('One', 'Two'))
    await settle()
    lists.tick(id, ['s:Two'], false)
    lists.download(id)
    await settle()
    expect(auto).toHaveBeenCalledOnce()
    expect(auto.mock.calls[0]![0]).toEqual({ kind: 'song', recordingId: rec(1), albumId: ALBUM })
    expect(line(id, 'One')).toMatchObject({ outcome: 'added', downloads: [{ id: 7, state: 'going' }] })
    expect(save).toHaveBeenCalledWith('Mix', [{ recordingId: rec(1), seconds: null }])

    events.emit('downloads.updated', row(7, 'failed'))
    expect(line(id, 'One').outcome).toBe('downloadFailed')
    expect(notes.at(-1)).toMatchObject({ key: 'import:listDoneLeft', params: { added: 0, left: 1 } })
    rows = [row(7, 'failed')]
    lists.retryAll(id, true)
    expect(retryDownload).toHaveBeenCalledWith(7)
    expect(line(id, 'One')).toMatchObject({ outcome: 'added', downloads: [{ id: 7, state: 'going' }] })

    notes = []
    events.emit('downloads.updated', row(7, 'done'))
    expect(notes).toEqual([
      expect.objectContaining({ id: `list-done-${id}`, key: 'import:listDone', level: 'done', action: 'list', params: { list: id, screen: 'music', name: 'Mix', added: 1 } })
    ])
  })

  it('asks Auto again each day for a line with no copy yet', async () => {
    answers = { One: found(1) }
    auto.mockResolvedValue({ status: 'noMatch', title: 't', waiting: [] })
    const { id } = lists.start(playlist('One'))
    await settle()
    lists.download(id)
    await settle()
    expect(line(id, 'One').outcome).toBe('noCopy')
    lists.later(id, 's:One')
    expect(line(id, 'One').outcome).toBe('later')
    await vi.advanceTimersByTimeAsync(23 * HOUR)
    expect(auto).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(auto).toHaveBeenCalledTimes(2)
    expect(line(id, 'One')).toMatchObject({ outcome: 'later', againAt: Date.now() + 24 * HOUR })

    auto.mockResolvedValue({ status: 'queued', title: 't', downloadIds: [9] })
    await vi.advanceTimersByTimeAsync(24 * HOUR)
    expect(line(id, 'One')).toMatchObject({ outcome: 'added', downloads: [{ id: 9, state: 'going' }] })
  })

  it('keeps going past a question and sends the line again with the answer', async () => {
    answers = { One: found(1), Two: found(2) }
    auto.mockImplementation(async (target) =>
      target.kind === 'song' && target.recordingId === rec(1)
        ? { status: 'needsChoice', title: 't', prompt: { kind: 'again' } }
        : { status: 'queued', title: 't', downloadIds: [8] }
    )
    const { id } = lists.start(playlist('One', 'Two'))
    await settle()
    lists.download(id)
    await settle()
    expect(line(id, 'One')).toMatchObject({ outcome: 'needsYou', ask: { status: 'needsChoice' } })
    expect(line(id, 'Two').outcome).toBe('added')
    expect(lists.all()[0]!.counts.needsYou).toBe(1)

    auto.mockResolvedValue({ status: 'queued', title: 't', downloadIds: [10] })
    lists.answer(id, 's:One', { choice: 'again' })
    await settle()
    expect(auto).toHaveBeenLastCalledWith(expect.anything(), 'again', undefined, undefined)
    expect(line(id, 'One')).toMatchObject({ outcome: 'added', ask: null, reply: null })
  })

  it('leaves a line whose copy has a guessed format waiting, and takes that copy once the person says so', async () => {
    answers = { One: found(1) }
    const unsure = { qualityLabel: '', sizeBytes: 9.5e6, trust: 'popular', trustPips: 2, codec: null, guessedCodec: null, guessedMusic: 'mp3_320', languages: null, languageGuess: null, site: 'S' } as const
    auto.mockResolvedValue({ status: 'needsConfirm', title: 't', unsure, confirmed: null, more: 0 })
    const { id } = lists.start(playlist('One'))
    await settle()
    lists.download(id)
    await settle()
    expect(line(id, 'One')).toMatchObject({ outcome: 'needsYou', ask: { status: 'needsConfirm' } })

    auto.mockResolvedValue({ status: 'queued', title: 't', downloadIds: [10] })
    lists.answer(id, 's:One', { format: 'best' })
    await settle()
    expect(auto).toHaveBeenLastCalledWith(expect.anything(), undefined, undefined, 'best')
    expect(line(id, 'One').outcome).toBe('added')
  })

  it('picks up after a restart: a match cut short is asked again, a download gone while closed failed', async () => {
    answers = { One: found(1), Two: 'hang' }
    const sent = lists.start(playlist('One'))
    await settle()
    lists.download(sent.id)
    await settle()
    expect(line(sent.id, 'One').outcome).toBe('added')
    const cut = lists.start(playlist('Two'))
    await settle()
    expect(line(cut.id, 'Two').check.status).toBe('matching')
    lists.close()

    answers = { Two: found(2) }
    rows = []
    lists = make()
    lists.run()
    await settle()
    expect(line(cut.id, 'Two').check.status).toBe('found')
    expect(line(sent.id, 'One')).toMatchObject({ outcome: 'downloadFailed', downloads: [{ id: 7, state: 'failed' }] })
  })

  it('says a long list was checked, and drops an untouched list when another link is read', async () => {
    answers = { One: found(1) }
    const old = lists.start(playlist('One'))
    await settle()
    expect(notes).toEqual([expect.objectContaining({ key: 'import:listChecked', level: 'info', params: expect.objectContaining({ count: 1 }) })])
    const removed: unknown[] = []
    events.subscribe((event, payload) => event === 'lists.removed' && removed.push(payload))
    const next = lists.start(playlist('One'))
    expect(removed).toEqual([{ id: old.id }])
    expect(lists.all().map((l) => l.id)).toEqual([next.id])
    expect(() => lists.get(old.id)).toThrow(AppError)
  })
})
