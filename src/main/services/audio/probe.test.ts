import { describe, expect, it } from 'vitest'
import { decideAction, hasForeignTags, holdsSameDetails, isLosslessCodec, parseFfmetadata, parseProbe, type AudioProbe } from './probe'
import type { TrackTags } from './tagging'

const wanted: TrackTags = { title: 'Numb', artist: 'Linkin Park', album: 'Meteora', track: 13, trackTotal: null, disc: null, discTotal: null, year: '2003' }
const sameTags = { title: 'Numb', artist: 'Linkin Park', album: 'Meteora', track: '13/13', date: '2003-03-25' }
const probeOf = (over: Partial<AudioProbe> = {}): AudioProbe => ({ codec: 'mp3', hasCover: true, tags: sameTags, ...over })

describe('reading ffmpeg\'s metadata dump', () => {
  it('takes the global tags, lower-cases the keys, and stops at the first section', () => {
    expect(parseFfmetadata([';FFMETADATA1', 'TITLE=Numb', 'artist=Linkin Park', '', '[STREAM]', 'title=not this'])).toEqual({
      title: 'Numb',
      artist: 'Linkin Park'
    })
  })

  it('undoes the escapes ffmpeg adds (backslash before = ; # \\) and keeps an equals sign inside a value', () => {
    expect(parseFfmetadata(['title=a\\=b \\; c \\\\ d', 'comment=x=y'])).toEqual({ title: 'a=b ; c \\ d', comment: 'x=y' })
  })

  it('ignores lines without a key', () => {
    expect(parseFfmetadata(['=oops', 'nothing here'])).toEqual({})
  })
})

describe('reading ffmpeg\'s file description', () => {
  const stderr = [
    "Input #0, flac, from '01.flac':",
    '  Duration: 00:03:05.00, start: 0.000000, bitrate: 900 kb/s',
    '  Stream #0:0: Audio: flac, 44100 Hz, stereo, s16',
    '  Stream #0:1: Video: mjpeg (Baseline), yuvj420p(pc, bt470bg/unknown/unknown), 500x500, 90k tbr, 90k tbn (attached pic)'
  ]

  it('finds the audio codec and an attached cover', () => {
    expect(parseProbe(['title=Numb'], stderr)).toEqual({ codec: 'flac', hasCover: true, tags: { title: 'Numb' } })
  })

  it('copes with stream languages and ids in brackets, and with no cover', () => {
    const probe = parseProbe([], ['  Stream #0:0[0x1](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 256 kb/s (default)'])
    expect(probe).toMatchObject({ codec: 'aac', hasCover: false })
  })

  it('reports no codec for something that is not audio', () => {
    expect(parseProbe([], ['Invalid data found when processing input']).codec).toBeNull()
  })
})

describe('lossless codecs', () => {
  it.each(['flac', 'alac', 'ape', 'wavpack', 'pcm_s16le', 'pcm_s24be'])('%s is lossless', (codec) => expect(isLosslessCodec(codec)).toBe(true))
  it.each(['mp3', 'aac', 'opus', 'vorbis', null])('%s is not', (codec) => expect(isLosslessCodec(codec)).toBe(false))
})

describe('does the file already hold our details', () => {
  it('yes when title, artist, album, track and year agree (track "13/13" is track 13, "2003-03-25" is 2003)', () => {
    expect(holdsSameDetails(sameTags, wanted)).toBe(true)
  })

  it('ignores case, accents-as-composed, extra spaces', () => {
    expect(holdsSameDetails({ ...sameTags, title: '  NUMB ', album: 'meteora' }, wanted)).toBe(true)
  })

  it('accepts the album artist when the track artist is a guest list', () => {
    expect(holdsSameDetails({ ...sameTags, artist: 'Linkin Park feat. Jay-Z', albumartist: 'Linkin Park' }, wanted)).toBe(true)
  })

  it.each([
    ['title', { title: 'Faint' }],
    ['album', { album: 'Hybrid Theory' }],
    ['artist', { artist: 'Someone Else' }],
    ['track', { track: '2' }],
    ['year', { date: '2000' }]
  ])('no when the %s differs', (_name, change) => {
    expect(holdsSameDetails({ ...sameTags, ...change }, wanted)).toBe(false)
  })

  it('no when a wanted detail is missing from the file', () => {
    const { track: _track, ...noTrack } = sameTags
    expect(holdsSameDetails(noTrack, wanted)).toBe(false)
  })

  it('does not hold a detail we have none for against the file', () => {
    expect(holdsSameDetails({ title: 'Numb', artist: 'Linkin Park', album: 'Meteora' }, { ...wanted, track: null, year: null })).toBe(true)
  })
})

describe('what to do with a fetched file', () => {
  const decide = (over: { path?: string; probe?: Partial<AudioProbe>; coverAvailable?: boolean; allowLossless?: boolean; wanted?: Partial<TrackTags> } = {}) =>
    decideAction({
      path: over.path ?? '/dl/01.mp3',
      probe: probeOf(over.probe),
      wanted: { ...wanted, ...over.wanted },
      coverAvailable: over.coverAvailable ?? true,
      allowLossless: over.allowLossless ?? false
    })

  it('converts lossless to MP3 even when its details already match (the user wants no FLAC)', () => {
    expect(decide({ path: '/dl/01.flac', probe: { codec: 'flac' } })).toBe('convert')
  })

  it('converts a lossless file whatever its extension says (ALAC inside .m4a)', () => {
    expect(decide({ path: '/dl/01.m4a', probe: { codec: 'alac' } })).toBe('convert')
  })

  it('keeps lossless as it is, details permitting, when the user allows lossless', () => {
    expect(decide({ path: '/dl/01.flac', probe: { codec: 'flac' }, allowLossless: true })).toBe('keep')
    expect(decide({ path: '/dl/01.flac', probe: { codec: 'flac', tags: { title: 'x' } }, allowLossless: true })).toBe('tag')
  })

  it('leaves an MP3 that already holds the same details and a cover exactly as it is', () => {
    expect(decide()).toBe('keep')
  })

  it.each([
    ['comment', 'PMEDIA'],
    ['publisher', 'PMEDIA'],
    ['encoded_by', 'Some Ripper'],
    ['encoder', 'LAME3.100'],
    ['genre', 'Rock'],
    ['replaygain_track_gain', '-3.1 dB'],
    ['website', 'https://tracker.example']
  ])('rewrites a file with matching details that also carries %s, so the junk never reaches the library', (name, value) => {
    expect(decide({ probe: { tags: { ...sameTags, [name]: value } } })).toBe('tag')
    expect(decide({ path: '/dl/01.flac', probe: { codec: 'flac', tags: { ...sameTags, [name]: value } }, allowLossless: true })).toBe('tag')
  })

  it('knows our own tags from foreign ones', () => {
    expect(hasForeignTags({ ...sameTags, albumartist: 'Linkin Park', disc: '1/2', tracknumber: '13', year: '2003' })).toBe(false)
    expect(hasForeignTags({ ...sameTags, comment: 'PMEDIA' })).toBe(true)
    expect(hasForeignTags({})).toBe(false)
  })

  it('tags a file whose details differ', () => {
    expect(decide({ probe: { tags: { ...sameTags, album: 'Other' } } })).toBe('tag')
  })

  it('adds the cover to a file with matching details but no picture, when one can be fetched', () => {
    expect(decide({ probe: { hasCover: false } })).toBe('tag')
  })

  it('does not rewrite a file for a cover that does not exist', () => {
    expect(decide({ probe: { hasCover: false }, coverAvailable: false })).toBe('keep')
  })

  it('does not rewrite an ogg for a cover it cannot carry', () => {
    expect(decide({ path: '/dl/01.ogg', probe: { codec: 'vorbis', hasCover: false } })).toBe('keep')
    expect(decide({ path: '/dl/01.ogg', probe: { codec: 'vorbis', tags: {} } })).toBe('tag')
  })

  it('leaves containers it cannot write tags into, and files it cannot read', () => {
    expect(decide({ path: '/dl/01.wma', probe: { codec: 'wmav2', tags: {} } })).toBe('keep')
    expect(decide({ probe: { codec: null, tags: {} } })).toBe('keep')
  })
})
