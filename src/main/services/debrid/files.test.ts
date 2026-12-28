import { describe, expect, it } from 'vitest'
import { MethodFailure, type JobItem } from '../downloads/types'
import { assignFiles, safeRelativePath } from './files'
import type { RemoteFile } from './provider'

const file = (index: number, path: string, bytes: number): RemoteFile => ({ index, path, bytes, key: String(index) })
const item = (itemId: number, fileIndex: number | null): JobItem => ({ itemId, kind: 'episode', title: 'Test', season: null, episode: null, fileIndex })
const episode = (itemId: number, season: number, number: number): JobItem => ({
  itemId,
  kind: 'episode',
  title: `Episode ${number}`,
  season,
  episode: number,
  fileIndex: null
})

const season = [
  file(0, 'S03/E01.mkv', 1000),
  file(1, 'S03/E02.mkv', 1200),
  file(2, 'S03/Sample/sample.mkv', 5000),
  file(3, 'S03/info.nfo', 2)
]

/** A season pack as a debrid service lists it. Episode 4 is the biggest file; episode 5 is absent. */
const pack = [
  file(0, 'Show.S02.1080p.WEB-DL/Show.S02E01.1080p.WEB-DL.mkv', 1500),
  file(1, 'Show.S02.1080p.WEB-DL/Show.S02E02.1080p.WEB-DL.mkv', 1600),
  file(2, 'Show.S02.1080p.WEB-DL/Show.S02E03.1080p.WEB-DL.mkv', 1550),
  file(3, 'Show.S02.1080p.WEB-DL/Show.S02E04.1080p.WEB-DL.mkv', 4000),
  file(4, 'Show.S02.1080p.WEB-DL/Sample/Show.S02E01.sample.mkv', 90),
  file(5, 'Show.S02.1080p.WEB-DL/Show.S02.nfo', 2)
]

describe('assignFiles', () => {
  it('uses the index an item carries', () => {
    const got = assignFiles([item(10, 1), item(11, 0)], season)
    expect(got.get(10)?.[0]?.path).toBe('S03/E02.mkv')
    expect(got.get(11)?.[0]?.path).toBe('S03/E01.mkv')
  })

  it('never gives a song another song of a many-file copy just because it is the biggest', () => {
    const numb: JobItem = { itemId: 1, kind: 'song', title: 'Nubm', season: null, episode: null, fileIndex: null }
    const discography = [file(0, 'LP - Discography/Meteora/12 - Breaking the Habit.mp3', 9), file(1, 'LP - Discography/Hybrid Theory/08 - In the End.mp3', 8)]
    expect(() => assignFiles([numb], discography)).toThrow(MethodFailure)
    expect(assignFiles([numb], [file(0, 'track01.mp3', 9), file(1, 'cover.jpg', 1)]).get(1)?.[0]?.path).toBe('track01.mp3')
  })

  it.each<[string, JobItem]>([
    ['movie', { itemId: 1, kind: 'movie', title: 'Show', season: null, episode: null, fileIndex: null }],
    ['episode', episode(1, 2, 2)],
    ['song', { itemId: 1, kind: 'song', title: 'Show', season: null, episode: null, fileIndex: null }]
  ])('refuses a torrent that holds an archive or a program instead of the %s', (_kind, item) => {
    for (const name of ['Show.S02E02.1080p.WEB.zip', 'Show.S02E02.1080p.WEB.exe', 'Show.S02E02.1080p.WEB.mkv.exe'])
      expect(() => assignFiles([item], [file(0, name, 900), file(1, 'readme.txt', 1)])).toThrow(MethodFailure)
  })

  it('never gives a book the biggest file when no file is that volume', () => {
    const volume: JobItem = {
      itemId: 1,
      kind: 'book',
      title: 'One Piece',
      season: null,
      episode: null,
      fileIndex: null,
      book: { kind: 'manga', volume: 3, titles: ['One Piece'], authors: [] }
    }
    expect(() => assignFiles([volume], [file(0, 'One Piece/One Piece v01.cbz', 10), file(1, 'One Piece/One Piece v02.cbz', 30)])).toThrow(MethodFailure)
    expect(() => assignFiles([volume], [file(0, 'One Piece v01-10.zip', 10)])).toThrow(MethodFailure)
  })

  it('takes the one episode that was asked for from a season pack, not the biggest file', () => {
    const got = assignFiles([episode(1, 2, 2)], pack)
    expect([...got]).toHaveLength(1)
    expect(got.get(1)?.[0]?.path).toBe('Show.S02.1080p.WEB-DL/Show.S02E02.1080p.WEB-DL.mkv')
  })

  it('takes each wanted episode of one pack, and nothing else', () => {
    const got = assignFiles([episode(1, 2, 1), episode(2, 2, 3), episode(3, 2, 4)], pack)
    expect([...got.values()].flat().map((f) => f.index).sort()).toEqual([0, 2, 3])
    expect(got.get(2)?.[0]?.index).toBe(2)
  })

  it('never takes a sample, an extra or a file of another season', () => {
    const other = [...pack, file(6, 'Show.S01E02.mkv', 9000)]
    expect(assignFiles([episode(1, 2, 2)], other).get(1)?.[0]?.index).toBe(1)
  })

  it('fails with noSource naming the one missing episode, and only that one', () => {
    const error = (() => {
      try {
        assignFiles([episode(1, 2, 1), episode(2, 2, 5), episode(3, 2, 2)], pack)
      } catch (e) {
        return e
      }
    })()
    expect(error).toBeInstanceOf(MethodFailure)
    expect((error as MethodFailure).code).toBe('noSource')
    expect((error as MethodFailure).message).toBe('The torrent has no file for S02E05 "Episode 5"')
  })

  it('does not guess for an episode when the pack names no such episode', () => {
    expect(() => assignFiles([episode(1, 2, 9)], pack)).toThrow(/S02E09/)
  })

  it('fails with noSource for an index the torrent does not have', () => {
    expect(() => assignFiles([item(1, 9)], season)).toThrow(MethodFailure)
    try {
      assignFiles([item(1, 9)], season)
    } catch (error) {
      expect((error as MethodFailure).code).toBe('noSource')
    }
  })

  it('gives an audiobook all its files, in listening order', () => {
    const audiobook: JobItem = { ...item(1, null), kind: 'book', title: 'Dune', book: { kind: 'book', volume: null, titles: ['Dune'], authors: ['Frank Herbert'], audio: true } }
    const got = assignFiles([audiobook], [file(0, 'Dune/10.mp3', 900), file(1, 'Dune/cover.jpg', 5), file(2, 'Dune/2.mp3', 1000)])
    expect(got.get(1)?.map((f) => f.path)).toEqual(['Dune/2.mp3', 'Dune/10.mp3'])
  })

  it('fails with noSource when the torrent is empty', () => {
    expect(() => assignFiles([item(1, null)], [])).toThrow(MethodFailure)
  })
})

describe('safeRelativePath', () => {
  it('keeps folders, drops traversal and illegal characters', () => {
    expect(safeRelativePath('Show/S01/E01.mkv')).toBe('Show/S01/E01.mkv')
    expect(safeRelativePath('../../etc/passwd')).toBe('etc/passwd')
    expect(safeRelativePath('/abs\\win/a:b?.mkv')).toBe('abs/win/a_b_.mkv')
    expect(safeRelativePath('..')).toBe('file')
  })

  it('makes Windows device names creatable and keeps the extension', () => {
    expect(safeRelativePath('Show/aux.mkv')).toBe('Show/aux_.mkv')
    expect(safeRelativePath('CON/NUL')).toBe('CON_/NUL_')
    expect(safeRelativePath('Console/auxiliary.mkv')).toBe('Console/auxiliary.mkv')
  })
})
