import { describe, expect, it } from 'vitest'
import type { FilmVersion } from '@shared/types'
import { raw, rowOf } from '../../../../test/helpers/grab-fakes'
import type { Candidate } from './types'
import { versionsOf } from './versions'

function copy(name: string, version: FilmVersion | null, over: { ok?: boolean; pips?: number; quality?: string; askFirst?: boolean } = {}): Pick<Candidate, 'row' | 'raw' | 'ok' | 'askFirst'> {
  const r = raw(name)
  const row = { ...rowOf(r, name), version, qualityPips: over.pips ?? 3, qualityLabel: over.quality ?? '1080p' }
  return { row, raw: r, ok: over.ok ?? true, askFirst: over.askFirst ?? false }
}

describe('versionsOf', () => {
  it('lists each version found among the copies Auto may take, standard first, with its count and best quality', () => {
    expect(
      versionsOf([
        copy('Film.2001.EXTENDED.1080p', 'extended'),
        copy('Film.2001.2160p.HDR', 'standard', { pips: 5, quality: '4K HDR' }),
        copy('Film.2001.EXTENDED.2160p', 'extended', { pips: 4, quality: '4K' }),
        copy('Film.2001.DC.720p', 'directorsCut', { pips: 2, quality: '720p' }),
        copy('Film.2001.1080p', 'standard')
      ], undefined)
    ).toEqual([
      { version: 'standard', copies: 2, quality: '4K HDR' },
      { version: 'directorsCut', copies: 1, quality: '720p' },
      { version: 'extended', copies: 2, quality: '4K' }
    ])
  })

  it('leaves out copies Auto may not take, music rows, and a copy listed twice', () => {
    const pack = copy('Show.S01.EXTENDED.1080p', 'extended')
    expect(
      versionsOf([
        copy('Film.2001.1080p', 'standard'),
        copy('Film.2001.UNCUT.1080p', 'uncut', { ok: false }),
        copy('Song', null),
        pack,
        { ...pack, row: { ...pack.row, id: 'again' } }
      ], undefined)
    ).toEqual([
      { version: 'standard', copies: 1, quality: '1080p' },
      { version: 'extended', copies: 1, quality: '1080p' }
    ])
  })

  it('on equal quality the better-ranked copy speaks for its version', () => {
    expect(versionsOf([copy('A', 'imax', { quality: 'first' }), copy('B', 'imax', { quality: 'second' })], undefined)).toEqual([
      { version: 'imax', copies: 2, quality: 'first' }
    ])
  })

  it('with the confirmed format in force, a copy that does not state its format does not count', () => {
    const copies = [copy('Film.2010.1080p.x264-GRP', 'standard'), copy('Film.2010.Extended.1080p', 'extended', { askFirst: true })]
    expect(versionsOf(copies, 'confirmed')).toEqual([{ version: 'standard', copies: 1, quality: '1080p' }])
    expect(versionsOf(copies, 'best').map((v) => v.version)).toEqual(['standard', 'extended'])
  })
})
