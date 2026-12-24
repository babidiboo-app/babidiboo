import { describe, expect, it } from 'vitest'
import { canSend, countLines, lineSettled } from './musicLists'
import type { ListFound, ListLine } from './types'

const FOUND: ListFound = {
  status: 'found',
  target: { kind: 'song', recordingId: '11111111-1111-4111-8111-111111111111', albumId: '99999999-9999-4999-8999-999999999999' },
  title: 'Numb',
  artist: 'Linkin Park',
  album: 'Meteora',
  albumId: '99999999-9999-4999-8999-999999999999',
  artistId: 'a',
  coverUrl: null,
  mark: 'none'
}
const line = (part: Partial<ListLine>): ListLine => ({
  check: FOUND,
  busySince: null,
  againAt: null,
  ticked: true,
  outcome: null,
  ask: null,
  reply: null,
  downloads: [],
  ...part
})

describe('music list lines', () => {
  it('keeps a line whose first download failed open while another still downloads', () => {
    const half = line({ outcome: 'downloadFailed', downloads: [{ id: 1, state: 'failed' }, { id: 2, state: 'going' }] })
    expect(lineSettled(half)).toBe(false)
    expect(countLines({ lines: { a: half } }).downloading).toBe(1)

    const over = line({ outcome: 'downloadFailed', downloads: [{ id: 1, state: 'failed' }, { id: 2, state: 'done' }] })
    expect(lineSettled(over)).toBe(true)
    expect(countLines({ lines: { a: over } }).downloading).toBe(0)
  })

  it('sends a ticked, found line once, and again only when its add failed', () => {
    expect(canSend(line({}))).toBe(true)
    expect(canSend(line({ outcome: 'failed' }))).toBe(true)
    expect(canSend(line({ outcome: 'added' }))).toBe(false)
    expect(canSend(line({ ticked: false }))).toBe(false)
    expect(canSend(line({ check: { ...FOUND, mark: 'downloaded' } }))).toBe(false)
    expect(canSend(undefined)).toBe(false)
  })
})
