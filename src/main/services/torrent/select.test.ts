import { describe, expect, it } from 'vitest'
import { bookVolumeFiles, isArchive, isLossless, matchFiles, type TorrentFileInfo, type WantedItem } from './select'

const files = (...entries: [string, number][]): TorrentFileInfo[] => entries.map(([relativePath, size], index) => ({ index, relativePath, size }))
const MB = 1_000_000

const movie = (itemId = 1, fileIndex: number | null = null): WantedItem => ({
  itemId,
  kind: 'movie',
  title: 'Dune',
  season: null,
  episode: null,
  fileIndex
})
const episode = (itemId: number, season: number, number: number): WantedItem => ({
  itemId,
  kind: 'episode',
  title: `Episode ${number}`,
  season,
  episode: number,
  fileIndex: null
})
const song = (itemId: number, title: string): WantedItem => ({ itemId, kind: 'song', title, season: null, episode: null, fileIndex: null })

type Book = NonNullable<WantedItem['book']>
const onePiece: Book = { kind: 'manga', volume: 3, titles: ['One Piece'], authors: ['Eiichiro Oda'] }
const potter: Book = { kind: 'book', volume: 3, titles: ['Harry Potter'], authors: ['J.K. Rowling'] }
const dune: Book = { kind: 'book', volume: null, titles: ['Dune'], authors: ['Frank Herbert'] }
const blacksad: Book = { kind: 'comic', volume: 3, titles: ['Blacksad'], authors: ['Juan Diaz Canales'] }
const book = (wanted: Book, itemId = 1): WantedItem => ({ itemId, kind: 'book', title: wanted.titles[0]!, season: null, episode: null, fileIndex: null, book: wanted })

describe('matching files to a book', () => {
  it.each<[string, Book, string[], number | null]>([
    ['the volume of a pack', onePiece, ['One Piece v001-111 (Digital)/One Piece v001.cbz', 'One Piece v001-111 (Digital)/One Piece v003 (2003) (Digital).cbz', 'One Piece v001-111 (Digital)/One Piece v030.cbz'], 1],
    ['the volume, not the chapter of that number', onePiece, ['One Piece/Chapters/003.cbz', 'One Piece/Volumes/v03.cbz'], 1],
    ['no chapter at all', onePiece, ['One Piece/One Piece ch003.cbz', 'One Piece/One Piece v02.cbz'], null],
    ['no volume cut into chapters', onePiece, ['One Piece/Vol 3/ch 018.cbz', 'One Piece/Vol 3/ch 019.cbz'], null],
    ['the volume its folder numbers', blacksad, ['Blacksad/Tome 2/album.cbr', 'Blacksad/Tome 3/album.cbr'], 1],
    ['a French volume', blacksad, ['Blacksad - Intégrale/Blacksad - T01 - Quelque part entre les ombres.cbr', 'Blacksad - Intégrale/Blacksad - T03 - Âme rouge.cbr'], 1],
    ['comic pages before a PDF', blacksad, ['Blacksad/Blacksad T03.pdf', 'Blacksad/Blacksad T03.cbz'], 1],
    ['a PDF when there is nothing else', blacksad, ['Blacksad/Blacksad T02.cbz', 'Blacksad/Blacksad T03.pdf'], 1],
    ['the series asked for in a pack of several', onePiece, ['Manga/Naruto/03.cbz', 'Manga/One Piece/02.cbz', 'Manga/One Piece/03.cbz'], 2],
    ['nothing of another series', onePiece, ['Manga/Naruto/03.cbz', 'Manga/One Piece/02.cbz'], null],
    ['no magazine of the series', onePiece, ['One Piece/One Piece Magazine v03.cbz', 'One Piece/One Piece v02.cbz'], null],
    ['no file of many volumes', onePiece, ['One Piece/One Piece v01-10.cbz'], null],
    ['no archive of a whole series', onePiece, ['One Piece v01-10.zip'], null],
    ['no other volume alone in its copy', onePiece, ['One Piece v04.cbz'], null],
    ['a volume with a title of its own', potter, ['HP/J.K. Rowling - Harry Potter and the Chamber of Secrets (Book 2).epub', 'HP/J.K. Rowling - Harry Potter and the Prisoner of Azkaban (Book 3).epub'], 1],
    ['a volume named by number and own title', potter, ['Harry Potter/02 - Chamber of Secrets.epub', 'Harry Potter/03 - Prisoner of Azkaban.epub'], 1],
    ['EPUB before PDF', dune, ['Dune/Dune - Frank Herbert.pdf', 'Dune/Dune - Frank Herbert.epub', 'Dune/Dune - Frank Herbert.mobi'], 1],
    ['the book among the others of its author', dune, ['Frank Herbert/Dune Messiah.epub', 'Frank Herbert/Dune.epub', 'Frank Herbert/Children of Dune.epub'], 1],
    ['the only book, whatever its name', dune, ['fh-d-1965/cover.pdf', 'fh-d-1965/sample.epub', 'fh-d-1965/9780441013593.epub', 'fh-d-1965/9780441013593.pdf'], 2],
    ['no file that holds the whole series', dune, ['Dune - The Complete Series.epub'], null],
    ['nothing when several files could be it', dune, ['x/one.epub', 'x/two.epub'], null]
  ])('takes %s', (_, wanted, paths, expected) => {
    const { matched } = matchFiles(files(...paths.map((path): [string, number] => [path, MB])), [book(wanted)])
    expect(matched.get(1) ?? null).toBe(expected)
  })

  describe('read aloud', () => {
    const aloud = (part?: number) => book({ ...dune, audio: true, ...(part === undefined ? {} : { part }) })
    const cds = files(['Dune/CD 2/01.mp3', MB], ['Dune/CD 1/10.mp3', MB], ['Dune/CD 1/2.mp3', MB], ['Dune/cover.jpg', 1], ['Dune/CD 1/1.mp3', MB])

    it('takes every sound file, in listening order', () => {
      expect(matchFiles(cds, [aloud()]).parts.get(1)).toEqual([4, 2, 1, 0])
    })

    it('takes one part when only that one is missing', () => {
      expect(matchFiles(cds, [aloud(2)]).parts.get(1)).toEqual([2])
    })

    it('takes the book once when it comes in two formats, and not a stray sample', () => {
      const both = files(['Dune/mp3/01.mp3', 200 * MB], ['Dune/mp3/02.mp3', 200 * MB], ['Dune/Dune.m4b', 300 * MB])
      expect(matchFiles(both, [aloud()]).parts.get(1)).toEqual([2])
      const sample = files(['Dune/01.mp3', 200 * MB], ['Dune/02.mp3', 200 * MB], ['Dune/preview.m4b', 3 * MB])
      expect(matchFiles(sample, [aloud()]).parts.get(1)).toEqual([0, 1])
    })

    it('finds nothing in a copy with no sound in it', () => {
      expect(matchFiles(files(['Dune/Dune.epub', MB]), [aloud()]).missing).toHaveLength(1)
    })
  })

  it('gives every volume its own file and names the ones that are not there', () => {
    const list = files(['One Piece/One Piece v01.cbz', MB], ['One Piece/One Piece v02.cbz', MB], ['One Piece/cover.pdf', MB])
    const { matched, missing } = matchFiles(list, [1, 2, 3].map((volume) => book({ ...onePiece, volume }, volume)))
    expect(matched).toEqual(new Map([[1, 0], [2, 1]]))
    expect(missing.map((item) => item.itemId)).toEqual([3])
  })

  it('lists the volumes a pack holds', () => {
    const list = files(['One Piece/One Piece v01.cbz', MB], ['One Piece/One Piece v02.pdf', MB], ['One Piece/One Piece v02.cbz', MB], ['One Piece/info.txt', 1])
    expect([...bookVolumeFiles(list, onePiece)].map(([volume, file]) => [volume, file.index])).toEqual([[1, 0], [2, 2]])
  })

  it('never takes a single issue of a comic for the volume of that number', () => {
    const walkingDead: Book = { kind: 'comic', volume: 32, titles: ['The Walking Dead'], authors: ['Robert Kirkman'] }
    const list = files(['TWD/The Walking Dead 032 (2006).cbr', MB], ['TWD/The Walking Dead #6.cbr', MB], ['TWD/The Walking Dead v05.cbr', MB])
    expect([...bookVolumeFiles(list, walkingDead).keys()]).toEqual([5])
    const manga = files(['One Piece/One Piece 003.cbz', MB])
    expect([...bookVolumeFiles(manga, onePiece).keys()]).toEqual([3])
  })
})

describe('matching files to what was asked for', () => {
  it('takes the biggest video of a movie release and leaves samples, subtitles and nfo alone', () => {
    const list = files(['Dune/Sample/dune-sample.mkv', 50 * MB], ['Dune/dune.nfo', 1], ['Dune/dune.mkv', 4000 * MB], ['Dune/dune.srt', 80_000])
    expect(matchFiles(list, [movie()]).matched.get(1)).toBe(2)
  })

  it('falls back to a sample only when nothing else plays', () => {
    const list = files(['x/sample.mkv', MB], ['x/readme.txt', 10])
    expect(matchFiles(list, [movie()]).matched.get(1)).toBe(0)
  })

  it('reports a movie release made of archives as missing instead of guessing', () => {
    const list = files(['Dune/dune.rar', 3000 * MB], ['Dune/dune.r00', 3000 * MB])
    const result = matchFiles(list, [movie()])
    expect(result.matched.size).toBe(0)
    expect(result.missing.map((i) => i.itemId)).toEqual([1])
    expect(isArchive('Dune/dune.r00')).toBe(true)
    expect(isArchive('Dune/dune.mkv')).toBe(false)
  })

  it('trusts a file index the queue already knows', () => {
    const list = files(['a.mkv', 9 * MB], ['b.mkv', 1 * MB])
    expect(matchFiles(list, [movie(1, 1)]).matched.get(1)).toBe(1)
    // An index that points nowhere is ignored.
    expect(matchFiles(list, [movie(1, 7)]).matched.get(1)).toBe(0)
  })

  it('finds each episode of a season pack by its S01E02 name, in any file order', () => {
    const list = files(
      ['Show.S01.1080p/Show.S01E03.1080p.mkv', 900 * MB],
      ['Show.S01.1080p/Show.S01E01.1080p.mkv', 800 * MB],
      ['Show.S01.1080p/Show.S01E02.1080p.mkv', 850 * MB]
    )
    const { matched, missing } = matchFiles(list, [episode(10, 1, 2), episode(11, 1, 3)])
    expect(matched.get(10)).toBe(2)
    expect(matched.get(11)).toBe(0)
    expect(missing).toEqual([])
  })

  it('reads the season from the folder and the episode from a leading number', () => {
    const list = files(['Show/Season 2/05 - Pilot.mkv', 700 * MB], ['Show/Season 1/05 - Other.mkv', 700 * MB])
    expect(matchFiles(list, [episode(1, 2, 5)]).matched.get(1)).toBe(0)
  })

  it('never uses the same file for two items and lists the ones nobody matches', () => {
    const list = files(['Show.S01E01.mkv', 700 * MB], ['Show.S01E02.mkv', 700 * MB])
    const { matched, missing } = matchFiles(list, [episode(1, 1, 1), episode(2, 1, 1), episode(3, 1, 9)])
    expect(matched.get(1)).toBe(0)
    expect(missing.map((i) => i.itemId)).toEqual([2, 3])
  })

  it('does not mix up a multi-episode file with the wrong season', () => {
    const list = files(['Show.S02E01E02.mkv', 1500 * MB])
    expect(matchFiles(list, [episode(1, 1, 1)]).missing).toHaveLength(1)
    expect(matchFiles(list, [episode(1, 2, 2)]).matched.get(1)).toBe(0)
  })

  it('takes the only video for a single wanted episode even when its name cannot be parsed', () => {
    const list = files(['weird name.mkv', 700 * MB], ['weird name.nfo', 1])
    expect(matchFiles(list, [episode(1, 3, 4)]).matched.get(1)).toBe(0)
    expect(matchFiles(list, [episode(1, 3, 4), episode(2, 3, 5)]).missing).toHaveLength(2)
  })

  it('matches songs by title ignoring track numbers, case, accents and punctuation', () => {
    const list = files(
      ['Album/01 - Intro.flac', 20 * MB],
      ['Album/02 - Café Déjà-Vu.flac', 30 * MB],
      ['Album/03. Don’t Stop (Live).flac', 30 * MB],
      ['Album/cover.jpg', 200_000]
    )
    const { matched, missing } = matchFiles(list, [song(1, 'Cafe deja vu'), song(2, 'Intro'), song(3, 'Missing Song')])
    expect(matched.get(1)).toBe(1)
    expect(matched.get(2)).toBe(0)
    expect(missing.map((i) => i.itemId)).toEqual([3])
  })

  it('prefers an exact title over a longer one that merely contains it', () => {
    const list = files(['06 - Heroes (Reprise).mp3', MB], ['07 - Heroes.mp3', MB])
    expect(matchFiles(list, [song(1, 'Heroes')]).matched.get(1)).toBe(1)
  })

  it('takes a song from its album folder in a discography, not the live or best-of copy', () => {
    const discography = files(
      ['Linkin Park - Discography (2000-2017)/2004 - Live in Texas/05 - Numb.mp3', 9 * MB],
      ['Linkin Park - Discography (2000-2017)/2003 - Meteora/12 - Breaking the Habit.mp3', 8 * MB],
      ['Linkin Park - Discography (2000-2017)/2003 - Meteora/13 - Numb.mp3', 7 * MB],
      ['Linkin Park - Discography (2000-2017)/2000 - Hybrid Theory/08 - In the End.mp3', 8 * MB]
    )
    const numb = { ...song(1, 'Numb'), album: 'Meteora' }
    expect(matchFiles(discography, [numb])).toEqual({ matched: new Map([[1, 2]]), parts: new Map(), missing: [] })
  })

  it('takes a self-titled album song from its folder, not from the first folder the artist names', () => {
    const discography = files(
      ['Metallica - Discography/1999 - S&M/05 - Enter Sandman.mp3', 9 * MB],
      ['Metallica - Discography/1991 - Metallica/01 - Enter Sandman.mp3', 8 * MB]
    )
    const sandman = { ...song(1, 'Enter Sandman'), album: 'Metallica' }
    expect(matchFiles(discography, [sandman]).matched.get(1)).toBe(1)
  })

  it('finds a song whose file name has a spelling slip, after the exact names are taken', () => {
    const album = files(['Meteora/12 - Breaking the Habbit.mp3', 8 * MB], ['Meteora/13 - Numb.mp3', 7 * MB])
    const { matched, missing } = matchFiles(album, [song(1, 'Breaking the Habit'), song(2, 'Numb')])
    expect(matched).toEqual(new Map([[1, 0], [2, 1]]))
    expect(missing).toEqual([])
  })

  it('takes the single audio file of a single-song release', () => {
    expect(matchFiles(files(['whatever.mp3', MB]), [song(1, 'Some Title')]).matched.get(1)).toBe(0)
  })

  it('knows lossless formats', () => {
    expect(isLossless('a/b.FLAC')).toBe(true)
    expect(isLossless('a/b.mp3')).toBe(false)
  })
})
