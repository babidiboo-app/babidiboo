import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDb } from '@test/helpers/db'
import type { DownloadRow } from '@shared/types'
import type { Db } from '../../db/database'
import { createEventBus, type EventBus } from '../../app/events'
import { createPlaylists, parseDuration, type PlaylistsService } from '.'

const NUMB = '11111111-1111-4111-8111-111111111111'
const CLOCKS = '22222222-2222-4222-8222-222222222222'
const YELLOW = '33333333-3333-4333-8333-333333333333'
const ALBUM = '99999999-9999-4999-8999-999999999999'

let root: string
let music: string
let db: Db
let events: EventBus
let playlists: PlaylistsService

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'babidiboo-playlists-'))
  music = join(root, 'Music')
  db = createTestDb()
  events = createEventBus()
  playlists = createPlaylists({ db, events, musicFolder: () => music, durationOf: async (path) => (path.includes('Numb') ? 185 : null) })
})
afterEach(async () => {
  playlists.close()
  await rm(root, { recursive: true, force: true })
})

/** A song the queue finished: its file in the music folder, its history row, and (unless gone) its queue row. */
async function finished(recordingId: string, relativePath: string, title: string, artist: string | null): Promise<void> {
  const path = join(music, relativePath)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, 'audio')
  const now = new Date().toISOString()
  let downloadId: number | null = null
  if (artist !== null) {
    downloadId = Number(
      db
        .prepare(
          `INSERT INTO downloads (title, media, target, method, state, position, created_at, updated_at)
           VALUES (?, 'music', '{}', 'torrent', 'done', 0, ?, ?)`
        )
        .run(title, now, now).lastInsertRowid
    )
    db.prepare(
      `INSERT INTO download_items (download_id, item_kind, recording_id, album_id, title, state, naming)
       VALUES (?, 'song', ?, ?, ?, 'done', ?)`
    ).run(downloadId, recordingId, ALBUM, title, JSON.stringify({ artist, album: 'x' }))
  }
  db.prepare(
    `INSERT INTO history (item_kind, recording_id, album_id, title, method, dest_path, download_id, downloaded_at)
     VALUES ('song', ?, ?, ?, 'torrent', ?, ?, ?)`
  ).run(recordingId, ALBUM, title, path, downloadId, now)
}

const playlistFile = (name: string) => readFile(join(music, 'Playlists', name), 'utf8')

describe('playlists', () => {
  it('lists the downloaded songs in the playlist order, relative to the Playlists folder, leaving out the rest', async () => {
    await finished(NUMB, 'Linkin Park/Meteora (2003)/13 - Numb.mp3', 'Numb', 'Linkin Park')
    // Its queue row was cleared: the artist comes from the Artist/Album/Song folders.
    await finished(YELLOW, 'Coldplay/Parachutes (2000)/05 - Yellow.mp3', 'Yellow', null)

    await playlists.save('Road Trip', [{ recordingId: YELLOW }, { recordingId: CLOCKS }, { recordingId: NUMB }])

    expect(await playlistFile('Road Trip.m3u')).toBe(
      [
        '#EXTM3U',
        '#EXTINF:-1,Coldplay - Yellow',
        '../Coldplay/Parachutes (2000)/05 - Yellow.mp3',
        '#EXTINF:185,Linkin Park - Numb',
        '../Linkin Park/Meteora (2003)/13 - Numb.mp3',
        ''
      ].join('\n')
    )
  })

  it('takes the length the list gave over reading the file', async () => {
    await finished(YELLOW, 'Coldplay/Parachutes (2000)/05 - Yellow.mp3', 'Yellow', null)
    await finished(NUMB, 'Linkin Park/Meteora (2003)/13 - Numb.mp3', 'Numb', 'Linkin Park')

    await playlists.save('Road Trip', [{ recordingId: YELLOW, seconds: 269 }, { recordingId: NUMB, seconds: null }])

    const file = await playlistFile('Road Trip.m3u')
    expect(file).toContain('#EXTINF:269,Coldplay - Yellow')
    expect(file).toContain('#EXTINF:185,Linkin Park - Numb')
  })

  it('rewrites the file when one of its songs finishes, under the music folder in use then', async () => {
    await playlists.save('Road Trip', [{ recordingId: CLOCKS }, { recordingId: NUMB }])
    expect(await playlistFile('Road Trip.m3u')).toBe('#EXTM3U\n')

    music = join(root, 'Elsewhere')
    await finished(CLOCKS, 'Coldplay/A Rush of Blood to the Head (2002)/05 - Clocks.mp3', 'Clocks', 'Coldplay')
    events.emit('downloads.updated', { id: 1, media: 'music' } as DownloadRow)

    await vi.waitFor(() => expect(existsSync(join(music, 'Playlists', 'Road Trip.m3u'))).toBe(true))
    expect(await playlistFile('Road Trip.m3u')).toBe(
      ['#EXTM3U', '#EXTINF:-1,Coldplay - Clocks', '../Coldplay/A Rush of Blood to the Head (2002)/05 - Clocks.mp3', ''].join('\n')
    )
    expect(await readdir(join(music, 'Playlists'))).toEqual(['Road Trip.m3u'])
  })

  it('replaces the songs of a playlist saved again under the same name, whatever its capitals', async () => {
    await finished(NUMB, 'Linkin Park/Meteora (2003)/13 - Numb.mp3', 'Numb', 'Linkin Park')
    await finished(YELLOW, 'Coldplay/Parachutes (2000)/05 - Yellow.mp3', 'Yellow', 'Coldplay')
    await playlists.save('Road Trip', [{ recordingId: NUMB }])
    await playlists.save('road trip', [{ recordingId: YELLOW }])

    expect(await readdir(join(music, 'Playlists'))).toEqual(['road trip.m3u'])
    expect(await playlistFile('road trip.m3u')).toBe(['#EXTM3U', '#EXTINF:-1,Coldplay - Yellow', '../Coldplay/Parachutes (2000)/05 - Yellow.mp3', ''].join('\n'))
    // The old list no longer counts: Numb finishing again does not bring it back.
    expect(db.prepare('SELECT COUNT(*) AS n FROM playlist_songs').get()).toEqual({ n: 1 })
  })

  it('names the file the way album folders are named', async () => {
    await playlists.save('AC/DC: Best of? <Live>', [{ recordingId: NUMB }])
    expect(await readdir(join(music, 'Playlists'))).toEqual(['ACDC Best of Live.m3u'])
  })

  it('reads the length from ffmpeg', () => {
    expect(parseDuration('  Duration: 00:03:05.12, start: 0.025057, bitrate: 320 kb/s')).toBe(185)
    expect(parseDuration('  Duration: N/A, start: 0.000000, bitrate: N/A')).toBeNull()
  })
})
