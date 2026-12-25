import { describe, expect, it } from 'vitest'
import { parse } from '../releases/ptt'
import { parseTitle } from '../releases'
import { naming, qualityTokens, safeName } from './index'

const base = { tmdbId: 693134, quality: [], group: null, extension: 'mkv' }

describe('naming.movie (SPEC examples)', () => {
  it('writes the Dune example exactly', () => {
    expect(
      naming.movie({
        title: 'Dune: Part Two',
        year: 2024,
        tmdbId: 693134,
        quality: ['2160p', 'WEBDL', 'DV', 'HDR', 'x265'],
        group: 'FLUX',
        extension: 'mkv'
      })
    ).toBe(
      'Dune Part Two (2024)/Dune Part Two (2024) {tmdb-693134} 2160p WEBDL DV HDR x265-FLUX.mkv'
    )
  })

  it('keeps the TMDB ID off the folder: the folder is just "Title (Year)"', () => {
    const [folder, file] = naming.movie({ ...base, title: 'Dune: Part Two', year: 2024 }).split('/')
    expect(folder).toBe('Dune Part Two (2024)')
    expect(file).toContain('{tmdb-693134}')
  })

  it('puts two different films with the same title and year in one folder, told apart by the ID in each file', () => {
    const a = naming.movie({ ...base, title: 'Heat', year: 1995, tmdbId: 949, quality: ['1080p'], group: 'GRP' })
    const b = naming.movie({ ...base, title: 'Heat', year: 1995, tmdbId: 123456, quality: ['1080p'], group: 'GRP' })
    expect(a).toBe('Heat (1995)/Heat (1995) {tmdb-949} 1080p-GRP.mkv')
    expect(b).toBe('Heat (1995)/Heat (1995) {tmdb-123456} 1080p-GRP.mkv')
    expect(a.split('/')[0]).toBe(b.split('/')[0])
    expect(a).not.toBe(b)
  })

  it('parses back cleanly with parse-torrent-title, ignoring the TMDB ID', () => {
    const path = naming.movie({
      title: 'Dune: Part Two',
      year: 2024,
      tmdbId: 693134,
      quality: ['2160p', 'WEBDL', 'DV', 'HDR', 'x265'],
      group: 'FLUX',
      extension: 'mkv'
    })
    const file = path.split('/')[1] ?? ''
    expect(parse(file)).toMatchObject({
      title: 'Dune Part Two',
      year: 2024,
      resolution: '2160p',
      source: 'web-dl',
      codec: 'x265',
      group: 'FLUX',
      container: 'mkv'
    })
    expect(parse(file)).not.toHaveProperty('season')
  })

  it('omits the group and its dash when the release had none', () => {
    const path = naming.movie({ ...base, title: 'Amélie', year: 2001, quality: ['1080p', 'BluRay', 'x264'] })
    expect(path).toBe('Amélie (2001)/Amélie (2001) {tmdb-693134} 1080p BluRay x264.mkv')
  })

  it('names a release with no quality words at all', () => {
    expect(naming.movie({ ...base, title: 'Heat', year: 1995 })).toBe(
      'Heat (1995)/Heat (1995) {tmdb-693134}.mkv'
    )
  })

  it('keeps accents and apostrophes and parses them correctly', () => {
    const file = naming
      .movie({ ...base, title: "L'Été dernier", year: 2023, quality: ['FRENCH', '1080p', 'WEBDL', 'x264'], group: 'NTb' })
      .split('/')[1] as string
    expect(file).toContain("L'Été dernier (2023)")
    expect(parse(file)).toMatchObject({ title: "L'Été dernier", year: 2023, language: 'french', resolution: '1080p' })
    const amelie = naming.movie({ ...base, title: 'Amélie', year: 2001, quality: ['720p'], group: 'YIFY' }).split('/')[1] as string
    expect(parse(amelie)).toMatchObject({ title: 'Amélie', year: 2001 })
  })

  it('normalises the extension: no dot, lower case', () => {
    expect(naming.movie({ ...base, title: 'Heat', year: 1995, extension: '.MKV' })).toMatch(/\.mkv$/)
    expect(naming.movie({ ...base, title: 'Heat', year: 1995, extension: '' })).toMatch(/\}$/)
  })
})

describe('naming.episode (SPEC examples)', () => {
  const bear = {
    showTitle: 'The Bear',
    showYear: 2022,
    tmdbId: 136315,
    season: 2,
    episode: 3,
    episodeTitle: 'Forks',
    quality: ['1080p', 'WEBDL', 'x264'],
    group: 'NTb',
    extension: 'mkv'
  }

  it('writes the The Bear example exactly (the episode title is not part of the scheme)', () => {
    expect(naming.episode(bear)).toBe(
      'The Bear (2022)/Season 02/The Bear (2022) {tmdb-136315} S02E03 1080p WEBDL x264-NTb.mkv'
    )
  })

  it('keeps the TMDB ID off the show and season folders: it is on the file only', () => {
    const [show, season, file] = naming.episode(bear).split('/')
    expect(show).toBe('The Bear (2022)')
    expect(season).toBe('Season 02')
    expect(file).toContain('{tmdb-136315}')
  })

  it('puts two shows with the same title and year in one folder, told apart by the ID in each file', () => {
    const [showA, seasonA, fileA] = naming.episode(bear).split('/')
    const [showB, seasonB, fileB] = naming.episode({ ...bear, tmdbId: 999 }).split('/')
    expect([showA, seasonA]).toEqual([showB, seasonB])
    expect(fileA).not.toBe(fileB)
    expect(fileB).toContain('{tmdb-999}')
  })

  it('parses back with the right season and episode', () => {
    const file = naming.episode(bear).split('/')[2] as string
    expect(parse(file)).toMatchObject({
      title: 'The Bear',
      year: 2022,
      season: 2,
      episode: 3,
      resolution: '1080p',
      source: 'web-dl',
      codec: 'x264',
      group: 'NTb'
    })
  })

  it('pads season and episode to two digits and lets three-digit numbers grow', () => {
    const path = naming.episode({ ...bear, season: 12, episode: 105 })
    expect(path).toContain('/Season 12/')
    expect(path).toContain(' S12E105 ')
    expect(naming.episode({ ...bear, season: 0, episode: 1 })).toContain('/Season 00/')
  })
})

describe('naming.song (SPEC music layout)', () => {
  const numb = { artist: 'Linkin Park', album: 'Meteora', year: 2003, trackNumber: 13, title: 'Numb', extension: 'mp3' }

  it('writes artist/album (year)/NN - title', () => {
    expect(naming.song(numb)).toBe('Linkin Park/Meteora (2003)/13 - Numb.mp3')
  })

  it('pads a one-digit track and leaves a three-digit one alone', () => {
    expect(naming.song({ ...numb, trackNumber: 3 })).toContain('/03 - Numb')
    expect(naming.song({ ...numb, trackNumber: 104 })).toContain('/104 - Numb')
  })

  it('drops the year or the number when unknown', () => {
    expect(naming.song({ ...numb, year: null })).toBe('Linkin Park/Meteora/13 - Numb.mp3')
    expect(naming.song({ ...numb, trackNumber: null })).toBe('Linkin Park/Meteora (2003)/Numb.mp3')
  })

  it('drops characters Windows forbids, in every segment', () => {
    expect(naming.song({ ...numb, artist: 'AC/DC', album: 'Back in Black: Live?', title: 'Hells Bells *remaster*' })).toBe(
      'ACDC/Back in Black Live (2003)/13 - Hells Bells remaster.mp3'
    )
  })
})

describe('safeName', () => {
  it('drops : ? * " < > | / \\ and control characters, keeps the rest', () => {
    expect(safeName('a:b?c*d"e<f>g|h/i\\j\u0001k')).toBe('abcdefghijk')
    expect(safeName('Dune: Part Two')).toBe('Dune Part Two')
  })

  it('collapses blanks and strips trailing dots and spaces', () => {
    expect(safeName('  Mr.   Robot . ')).toBe('Mr. Robot')
    expect(safeName('Wait...')).toBe('Wait')
  })

  it('never returns an empty segment', () => {
    expect(safeName('???')).toBe('Untitled')
  })

  it('makes Windows device names creatable', () => {
    expect(safeName('CON')).toBe('CON_')
    expect(safeName('nul')).toBe('nul_')
    expect(safeName('Console')).toBe('Console')
  })

  it('keeps the extension out of the way of a device name', () => {
    expect(safeName('NUL.txt')).toBe('NUL_.txt')
    expect(safeName('con .x')).toBe('con _.x')
    expect(safeName('COM1')).toBe('COM1_')
    expect(safeName('COM10')).toBe('COM10')
    expect(safeName('LPT9.')).toBe('LPT9_')
  })

  it('cuts a very long title, never inside a character or leaving a trailing dot', () => {
    const long = safeName('A'.repeat(300))
    expect(long).toHaveLength(64)
    expect(Array.from(safeName('🎬'.repeat(100)))).toHaveLength(64)
    expect(safeName(`${'A'.repeat(63)}. B`)).toBe('A'.repeat(63))
  })

  it('cannot produce a path that escapes its folder', () => {
    expect(safeName('../../etc')).not.toContain('/')
    expect(safeName('..')).toBe('Untitled')
  })
})

describe('names that must exist on Windows', () => {
  it('writes a movie whose title holds a colon with none in any segment', () => {
    const path = naming.movie({ ...base, title: 'Mission: Impossible', year: 1996, tmdbId: 954, quality: ['1080p'], group: 'GRP' })
    expect(path).toBe('Mission Impossible (1996)/Mission Impossible (1996) {tmdb-954} 1080p-GRP.mkv')
  })

  it('keeps a whole movie path short, even for a huge title and group', () => {
    const path = naming.movie({ ...base, title: 'T'.repeat(500), year: 2024, group: 'G'.repeat(100), quality: ['2160p', 'WEBDL', 'DV', 'HDR', 'x265', 'DDP'] })
    // Worst case; with a 30-character media folder in front it still fits in Windows' 260.
    expect(path.length).toBeLessThan(230)
    for (const segment of path.split('/')) expect(segment.length).toBeLessThan(150)
  })

  it('does not end a file name with a dot that Windows would strip', () => {
    expect(naming.movie({ ...base, title: 'Heat', year: 1995, group: 'NTb...', extension: '' })).toBe('Heat (1995)/Heat (1995) {tmdb-693134}-NTb')
  })

  it('writes a song by "CON" or "AUX." and an album ending in dots into creatable segments', () => {
    expect(naming.song({ artist: 'CON', album: 'End...', year: null, trackNumber: 1, title: 'AUX.', extension: 'mp3' })).toBe(
      'CON_/End/01 - AUX_.mp3'
    )
  })
})

describe('qualityTokens', () => {
  it('follows the SPEC order and writes WEB-DL as WEBDL', () => {
    const tokens = qualityTokens(parseTitle('Dune.Part.Two.2024.MULTi.2160p.WEB-DL.DV.HDR.DDP5.1.x265-FLUX'))
    expect(tokens).toEqual(['MULTi', '2160p', 'WEBDL', 'DV', 'HDR', 'x265', 'DDP'])
  })

  it('adds a language word only when the audio is not English', () => {
    expect(qualityTokens(parseTitle('Movie.2020.1080p.BluRay.x264-GRP'))).toEqual(['1080p', 'BluRay', 'x264'])
    expect(qualityTokens(parseTitle('Film.2020.FRENCH.1080p.WEB.x264-GRP'))[0]).toBe('FRENCH')
  })

  it.each([
    'Dune.Part.Two.2024.2160p.WEB-DL.DV.HDR.DDP5.1.x265-FLUX',
    'The.Bear.S02E03.1080p.WEB-DL.x264-NTb',
    'Heat.1995.1080p.BluRay.DTS-HD.MA.5.1.x264-GRP',
    'Some.Movie.2019.720p.HDTV.AAC.x264-GRP',
    'Old.Film.1999.DVDRip.XviD-GRP'
  ])('a name built from the tokens of %s parses back to the same facts', (release) => {
    const original = parseTitle(release)
    const file = naming.movie({
      title: original.title,
      year: original.year ?? 2000,
      tmdbId: 1,
      quality: qualityTokens(original),
      group: original.group ?? null,
      extension: 'mkv'
    })
    const again = parseTitle(file.split('/')[1] as string)
    expect(again.resolution).toBe(original.resolution)
    expect(again.source).toBe(original.source)
    expect(again.codec).toBe(original.codec)
    expect(again.audio).toBe(original.audio)
    expect(again.hdr).toEqual(original.hdr)
    expect(again.group).toBe(original.group)
  })
})

describe('naming.book and naming.bookVolume (SPEC › Books)', () => {
  it('files a single book under its author, legal on Windows too', () => {
    expect(naming.book({ title: 'Dune: Messiah?', author: 'Frank Herbert', year: 1969, extension: 'epub' })).toBe('Frank Herbert/Dune Messiah (1969).epub')
  })

  it('numbers the files of an audiobook in a folder of their own, so they sort in listening order', () => {
    const part = (number: number, of: number) => naming.book({ title: 'Dune', author: 'Frank Herbert', year: 1965, part: { number, of }, extension: 'mp3' })
    expect(part(3, 12)).toBe('Frank Herbert/Dune (1965)/Dune (1965) - 03.mp3')
    expect(part(3, 120)).toBe('Frank Herbert/Dune (1965)/Dune (1965) - 003.mp3')
  })

  it('leaves out what is unknown: no year in brackets, no author folder', () => {
    expect(naming.book({ title: 'Beowulf', author: null, year: null, extension: 'epub' })).toBe('Beowulf.epub')
  })

  it('files a volume under its series, with its own title only when it has one', () => {
    expect(naming.bookVolume({ series: 'Berserk', volume: 3, title: null, extension: 'cbz' })).toBe('Berserk/Berserk - Vol. 03.cbz')
    expect(naming.bookVolume({ series: 'Saga', volume: 112, title: 'The End', extension: 'cbr' })).toBe('Saga/Saga - Vol. 112 - The End.cbr')
  })
})

describe('parse-torrent-title limits the SPEC relies on', () => {
  it('reads WEB-DL without a group as a group when the dash is kept', () => {
    expect(parse('Some Movie (2020) {tmdb-1} 1080p WEB-DL').group).toBeDefined()
  })

  it('reports only the first episode of a double-episode file', () => {
    for (const name of ['Show S02E01E02 1080p', 'Show S02E01-02 1080p', 'Show S02E01-E02 1080p']) {
      expect(parse(name).episode).toBe(1)
    }
  })
})
