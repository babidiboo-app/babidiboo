import { describe, expect, it, vi } from 'vitest'
import { AppError } from '@shared/errors'
import { createDispatch, type Handlers } from './registry'

const handlers = (overrides: Partial<Handlers>) => overrides as Handlers

describe('createDispatch', () => {
  it('logs every failed call with its method: app errors, bugs and refused requests', async () => {
    const log = vi.fn()
    const bug = new TypeError('x is undefined')
    const dispatch = createDispatch(
      handlers({
        'music.artist': () => {
          throw new AppError('NETWORK', 'MusicBrainz did not answer')
        },
        'music.song': () => {
          throw bug
        }
      }),
      log
    )
    const id = '00000000-0000-0000-0000-000000000000'
    expect(await dispatch({ method: 'music.artist', payload: { id } })).toEqual({ ok: false, error: { code: 'NETWORK', message: 'MusicBrainz did not answer' } })
    expect(await dispatch({ method: 'music.song', payload: { id } })).toEqual({ ok: false, error: { code: 'INTERNAL', message: 'Something went wrong' } })
    expect(await dispatch({ method: 'music.album', payload: { id: 'nope' } })).toMatchObject({ ok: false, error: { code: 'INVALID_REQUEST' } })
    expect(await dispatch({ method: 'no.such' })).toMatchObject({ ok: false, error: { code: 'UNKNOWN_METHOD' } })
    expect(log.mock.calls.map(([error, method]) => [method, error instanceof AppError ? error.code : String(error)])).toEqual([
      ['music.artist', 'NETWORK'],
      ['music.song', 'TypeError: x is undefined'],
      ['music.album', 'INVALID_REQUEST'],
      ['no.such', 'UNKNOWN_METHOD']
    ])
    expect(log.mock.calls[1]![0]).toBe(bug)
  })
})
