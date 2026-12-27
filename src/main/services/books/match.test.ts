import { describe, expect, it } from 'vitest'
import { matchBook, parseBookName } from './match'
import type { BookName, WantedBook } from './types'

const pride: WantedBook = { kind: 'book', titles: ['Pride and Prejudice', 'Orgueil et Préjugés'], authors: ['Jane Austen'], volume: null }
const dune: WantedBook = { kind: 'book', titles: ['Dune'], authors: ['Frank Herbert'], volume: null }
const onePiece = (volume: WantedBook['volume']): WantedBook => ({ kind: 'manga', titles: ['One Piece'], authors: ['Eiichiro Oda'], volume })
const asterix = (volume: WantedBook['volume']): WantedBook => ({ kind: 'comic', titles: ['Astérix'], authors: ['René Goscinny', 'Albert Uderzo'], volume })
const carl = (volume: WantedBook['volume']): WantedBook => ({ kind: 'book', titles: ['Dungeon Crawler Carl'], authors: ['Matt Dinniman'], volume })
const book = (title: string, author: string): WantedBook => ({ kind: 'book', titles: [title], authors: [author], volume: null })

describe('volumes in a name', () => {
  it.each<[string, [number, number] | null]>([
    ['Naruto Vol. 3', [3, 3]],
    ['Naruto v03 (2003) (Digital)', [3, 3]],
    ['Naruto.v03.2003.cbz', [3, 3]],
    ['Blacksad T03 - Âme rouge', [3, 3]],
    ['Astérix - Tome 3', [3, 3]],
    ['Thorgal Tome III', [3, 3]],
    ['Watchmen #3', [3, 3]],
    ['Suske en Wiske Deel 3', [3, 3]],
    ['Tim und Struppi Band 3', [3, 3]],
    ['Berserk v01-v12', [1, 12]],
    ['Thorgal Tomes 1 à 12 [FR]', [1, 12]],
    ['Mistborn Series 1-6(EPUB)', [1, 6]],
    ['One Piece v001-111 + 1134-1176 (2003-2026) (Digital) (1r0n)', [1, 111]],
    ['03.cbz', [3, 3]],
    ['One Piece/One Piece 003.cbz', [3, 3]],
    ['Dune (1965)', null],
    ['Dune 1965.epub', null],
    ['Jane Austen - Collected Works (52 books)', null],
    ['100 books.epub', null],
    ['Some Novel (v5.0) (epub)', null],
    ['One Piece 1201 [JP]', null],
    ['One Piece Manga 001 - 707 cbr', null],
    ['Naruto - Vol. 03 Ch. 021.cbz', null]
  ])('%s', (name, volumes) => {
    expect(parseBookName(name).volumes).toEqual(volumes && { from: volumes[0], to: volumes[1] })
  })
})

it.each<[string, string | null, string | null]>([
  ['Dune by Frank Herbert EPUB', 'epub', null],
  ['Naruto T03 [FR] CBZ', 'cbz', 'fr'],
  ['Thorgal.FRENCH.PDF', 'pdf', 'fr'],
  ['One Piece Tome 1 VF.cbr', 'cbr', 'fr'],
  ['Der Steppenwolf (German) (azw3)', 'azw3', 'de'],
  ['IT by Stephen King', null, null],
  ['Lettres de mon moulin', null, null]
])('format and language of %s', (name, format, language) => {
  expect(parseBookName(name)).toMatchObject({ format, language })
})

describe('copies of the book asked for', () => {
  it.each<[string, BookName, WantedBook]>([
    ['title and author', { name: 'Pride & Prejudice', author: 'Jane Austen' }, pride],
    ['an inverted author', { name: 'Pride and Prejudice', author: 'Austen Jane' }, pride],
    ['author and title swapped', { name: 'Jane Austen', author: 'Pride & Prejudice' }, pride],
    ['the author in both places', { name: 'Jane Austen - Pride and Prejudice', author: 'Pride & Prejudice' }, pride],
    ['a release name', { name: 'Jane Austen - Pride and Prejudice (1813) [EPUB]' }, pride],
    ['a dotted release name', { name: 'Pride.and.Prejudice.Jane.Austen.1813.Retail.EPUB' }, pride],
    ['edition words', { name: 'Pride and Prejudice: 200th Anniversary Annotated Edition by Jane Austen' }, pride],
    ['a typo', { name: 'Pride and Predjudice - Jane Austen.epub' }, pride],
    ['the French title', { name: 'Austen, Jane - Orgueil et préjugés [FR] epub' }, pride],
    ['its series in brackets', { name: 'The Eye of the Bedlam Bride (Dungeon Crawler Carl, book 6) by Matt Dinniman EPUB' }, book('The Eye of the Bedlam Bride', 'Matt Dinniman')],
    ['its place in a series first', { name: 'Matt Dinniman - Dungeon Crawler Carl 07 - This Inevitable Ruin.epub' }, book('This Inevitable Ruin', 'Matt Dinniman')],
    ['a subtitle', { name: 'Sapiens: A Brief History of Humankind by Yuval Noah Harari EPUB' }, book('Sapiens', 'Yuval Noah Harari')],
    ['a number for a title', { name: '1984 - George Orwell (1949).epub' }, book('1984', 'George Orwell')],
    ['a number in the title', { name: 'Ray Bradbury - Fahrenheit 451.epub' }, book('Fahrenheit 451', 'Ray Bradbury')],
    ['an author spelt another way', { name: 'Crime et châtiment', author: 'Fiodor Dostoïevski' }, book('Crime et châtiment', 'Fyodor Dostoyevsky')]
  ])('%s', (_what, copy, wanted) => {
    expect(matchBook(copy, wanted)).toMatchObject({ pack: false })
  })

  it('is surer of an exact name than of a typo or a missing author', () => {
    const sureness = (name: string): number => matchBook({ name }, pride)!.sureness
    expect(sureness('Pride and Prejudice - Jane Austen')).toBe(1)
    expect(sureness('Pride and Predjudice - Jane Austen')).toBeLessThan(1)
    expect(sureness('Pride and Prejudice')).toBeLessThan(1)
  })
})

describe('other books', () => {
  it.each<[BookName, WantedBook]>([
    [{ name: "Pride and Papercuts: Inspired by Jane Austen's Pride and Prejudice", author: 'Staci Hart', volume: 5 }, pride],
    [{ name: "Pride and Papercuts: Inspired by Jane Austen's Pride and Prejudice" }, pride],
    [{ name: 'Pride and Prejudice and Zombies - Jane Austen, Seth Grahame-Smith' }, pride],
    [{ name: 'Summary of Pride and Prejudice by Jane Austen' }, pride],
    [{ name: 'Jane Austen - Pride and Prejudice (Study Guide) epub' }, pride],
    [{ name: 'Orgueil et Préjugés de Jane Austen (Fiche de lecture)' }, pride],
    [{ name: 'Pride and Prejudice - Jane Austen [Audiobook] MP3' }, pride],
    [{ name: 'Pride and Prejudice [Polish]', author: 'Jane Austen' }, pride],
    [
      {
        name: '100 Books You Must Read Before You Die - volume 1 [newly updated] [Pride and Prejudice; Jane Eyre; Wuthering Heights; Tarzan of the Apes]',
        author: 'Lewis Carroll, Emily Brontë, Victor Hugo, Homer, Jane Austen, Leo Tolstoy'
      },
      pride
    ],
    [{ name: 'Dune Messiah by Frank Herbert EPUB' }, dune],
    [{ name: 'Dune Messiah (Dune #2) by Frank Herbert' }, dune],
    [{ name: 'Frank Herbert - Dune 2.epub' }, dune],
    [{ name: 'Dune: House Atreides by Brian Herbert' }, dune],
    [{ name: 'Dune: The Graphic Novel - Frank Herbert' }, dune],
    [{ name: "Dungeon Crawler Carl 03: The Dungeon Anarchist's Cookbook by Matt Dinniman" }, carl(null)]
  ])('$name', (copy, wanted) => {
    expect(matchBook(copy, wanted)).toBeNull()
  })
})

describe('packs that name the book', () => {
  it.each<[string, WantedBook]>([
    ['Jane Austen Collection: Pride and Prejudice, Sense and Sensibility, Emma, Persuasion and More', pride],
    ['The Complete Works of Jane Austen (In One Volume) Sense and Sensibility, Pride and Prejudice, Mansfield Park', pride],
    ['100 Books You Must Read [Pride and Prejudice; Jane Eyre; Wuthering Heights] epub', pride],
    ['Frank Herbert - Dune Series (Books 1-6) EPUB', dune]
  ])('%s', (name, wanted) => {
    expect(matchBook({ name }, wanted)).toMatchObject({ pack: true })
  })

  it('never takes a longer title of a collection for the book', () => {
    expect(matchBook({ name: 'Frank Herbert Collection: Dune Messiah, Children of Dune, Heretics of Dune' }, dune)).toBeNull()
  })
})

describe('volumes of a series', () => {
  it.each<[string, WantedBook, 'one' | 'pack' | null]>([
    ['One Piece v03 (2003) (Digital) (1r0n).cbz', onePiece(3), 'one'],
    ['[ENG] One Piece - Vol. 106 (FULL COLOR Digital Colored Comics)', onePiece(106), 'one'],
    ['One Piece Tome 3 VF', onePiece(3), 'one'],
    ['Astérix - Tome 03 - Astérix et les Goths [FR].cbr', asterix(3), 'one'],
    ["Dungeon Crawler Carl 03: The Dungeon Anarchist's Cookbook by Matt Dinniman", carl(3), 'one'],
    ['The Eye of the Bedlam Bride (Dungeon Crawler Carl, book 6) by Matt Dinniman EPUB', carl(6), 'one'],
    ['One Piece v001-111 + 1134-1176 (2003-2026) (Digital) (1r0n)', onePiece(3), 'pack'],
    ['One Piece v001-111 + 1134-1176 (2003-2026) (Digital) (1r0n)', onePiece('all'), 'pack'],
    ['One Piece Full Color - Vol. 1-72', onePiece('all'), 'pack'],
    ['Astérix - Intégrale [FR] CBR', asterix('all'), 'pack'],
    ['Astérix - Intégrale [FR] CBR', asterix(3), 'pack'],
    ['One Piece v04 (Digital)', onePiece(3), null],
    ['One Piece v20-30 (Digital)', onePiece(3), null],
    ['One Piece Magazine Volume 21', onePiece(21), null],
    ['One Piece Party Vol. 3', onePiece(3), null],
    ['One Piece 1201 [JP]', onePiece(3), null],
    ['One Piece v03', onePiece('all'), null],
    ['One Piece (Digital)', onePiece('all'), null]
  ])('%s', (name, wanted, expected) => {
    const match = matchBook({ name }, wanted)
    expect(match && (match.pack ? 'pack' : 'one')).toBe(expected)
  })

  it('believes the volume a library states apart from the title', () => {
    const copy = { name: 'One Piece: Romance Dawn', author: 'Oda, Eiichiro', volume: 1 }
    expect(matchBook(copy, onePiece(1))).toMatchObject({ pack: false, parsed: { volumes: { from: 1, to: 1 } } })
    expect(matchBook(copy, onePiece(2))).toBeNull()
  })
})

describe('comics and manga, as sites really name them', () => {
  const comic = (title: string, author: string, volume: WantedBook['volume'] = null, more: Partial<WantedBook> = {}): WantedBook => ({ kind: 'comic', titles: [title], authors: [author], volume, ...more })
  const manga = (title: string, author: string, volume: WantedBook['volume'], more: Partial<WantedBook> = {}): WantedBook => ({ ...comic(title, author, volume, more), kind: 'manga' })
  const slime = (volume: WantedBook['volume']): WantedBook => manga('Moi, quand je me réincarne en Slime', '', volume, { authors: ['Fuse', 'Taiki Kawakami'], novelists: ['Fuse'] })
  const heartstopper = comic('Heartstopper', 'Alice Oseman', 1)

  /** From this sureness on, Auto takes a copy. */
  const SURE = 0.6
  const verdict = (copy: BookName, wanted: WantedBook): 'sure' | 'doubtful' | null => {
    const match = matchBook(copy, wanted)
    return match && (match.sureness >= SURE ? 'sure' : 'doubtful')
  }

  it.each<[BookName, WantedBook, 'sure' | 'doubtful' | null]>([
    [{ name: 'Dragon Ball + Super [Complete Manga]' }, manga('Dragon Ball Super', 'Akira Toriyama', 'all'), null],
    [{ name: 'Gaston Lagaffe : Gaffes au volant - Best Of' }, comic('Gaston Lagaffe', 'André Franquin', 'all'), null],
    [{ name: 'All Manga Covers One Piece [1-37]' }, onePiece('all'), null],
    [{ name: 'One Piece (2022) (Digital) (VON)' }, onePiece('all'), 'doubtful'],
    [{ name: 'One Piece c1050 (2022) (Digital)' }, onePiece('all'), null],
    [{ name: 'One Piece 1050 (2022) (Digital)' }, onePiece('all'), null],
    [{ name: 'Saga (2012) (Digital)' }, comic('Saga', 'Brian K. Vaughan', 'all'), null],
    [{ name: 'Y: THE LAST MAN (DC Vertigo) Volumes 01-10 Complete' }, comic('Y: The Last Man', 'Brian K. Vaughan', 'all', { lastVolume: 10 }), 'sure'],
    [{ name: 'Berserk (Dark Horse) v01' }, manga('Berserk', 'Kentaro Miura', 1), 'sure'],
    [{ name: 'The Definitive Batman Comics Collection (.cbz, .cbr files)' }, comic('Batman', 'Jeph Loeb'), 'doubtful'],
    [{ name: 'Comic Books: Batman - Year One (Frank Miller, Mazzucchelli) CBR' }, comic('Batman: Year One', 'Frank Miller'), 'sure'],
    [{ name: "Alan Moore's Watchmen (complete)" }, comic('Watchmen', 'Alan Moore'), 'sure'],
    [{ name: 'Ms. Marvel 1 - 15 (2014)' }, comic('Ms. Marvel', 'G. Willow Wilson', 'all', { lastVolume: 10 }), 'doubtful'],
    [{ name: 'Saga 1-18 (2012-2014)' }, comic('Saga', 'Brian K. Vaughan', 'all', { lastVolume: 12 }), 'doubtful'],
    [{ name: 'Scott Pilgrim - All Comics - 1-6' }, comic('Scott Pilgrim', "Bryan Lee O'Malley", 'all', { lastVolume: 5 }), 'sure'],
    [{ name: 'Blacksad_1-4__ENG' }, comic('Blacksad', 'Juan Diaz Canales', 'all', { lastVolume: 7 }), 'sure'],
    [{ name: 'Little Nemo in Slumberland (1905-1914) (B+W and colour versions)' }, comic('Little Nemo in Slumberland', 'Winsor McCay', 'all', { lastVolume: 2 }), 'doubtful'],
    [{ name: 'Goodbye, Eri (2023) (Digital)' }, manga('Goodbye, Eri', 'Tatsuki Fujimoto', null), 'sure'],
    [{ name: 'Maus - 1', author: 'Art Spiegelman', volume: 1 }, comic('Maus', 'Art Spiegelman', 1), 'sure'],
    [{ name: 'Jujutsu Kaisen, volume 0', author: 'Gege Akutami' }, manga('Jujutsu Kaisen 0', 'Gege Akutami', null), 'sure'],
    [{ name: 'Jujutsu Kaisen, Vol. 7', author: 'Gege Akutami', volume: 7 }, manga('Jujutsu Kaisen 0', 'Gege Akutami', null), null],
    [{ name: 'Jujutsu Kaisen v00-26 (Digital)' }, manga('Jujutsu Kaisen 0', 'Gege Akutami', null), null],
    [{ name: 'Comic Books: Batman - Year One' }, comic('Batman', 'Jeph Loeb'), 'doubtful'],
    [{ name: 'Heartstopper - Tome 1 - Deux garçons. Une rencontre', author: 'Alice Oseman', volume: 1, format: 'epub' }, heartstopper, 'sure'],
    [{ name: 'Death Note v01', author: 'Tsugumi Ooba' }, manga('Death Note', 'Tsugumi Ohba', 1), 'sure'],
    [{ name: 'Sousou no Frieren | Frieren - Beyond Journey\'s End v01-12 (Digital)' }, manga('Frieren', 'Kanehito Yamada', 'all', { titles: ["Frieren: Beyond Journey's End", 'Sousou no Frieren'] }), 'sure'],
    [{ name: 'Vagabond. Vol. 17', author: 'Inoue, Takehiko (1967-....). Auteur, Yoshikawa, Eiji (1892-1962). Auteur adapté /précédent; Lalloz, Jacques. Traduction', format: 'pdf' }, manga('Vagabond', 'Takehiko Inoue', 17), 'sure'],
    [{ name: 'Monster - tome 1 (1)', author: 'Author Unknown', format: 'pdf' }, manga('Monster', 'Naoki Urasawa', 1), 'doubtful'],
    [{ name: 'Monster - tome 1', author: null, format: 'epub' }, manga('Monster', 'Naoki Urasawa', 1), 'doubtful'],
    [{ name: 'Monster - tome 1', author: 'Author Unknown', format: 'cbz' }, manga('Monster', 'Naoki Urasawa', 1), 'sure'],
    [{ name: 'Monster - tome 1 (Naoki Urasawa)', author: null, format: 'pdf' }, manga('Monster', 'Naoki Urasawa', 1), 'sure'],
    [{ name: 'Moi, quand je me réincarne en Slime 7', author: 'Fuse & Mitz Vah', volume: 7, format: 'epub' }, slime(7), 'doubtful'],
    [{ name: 'Moi, quand je me réincarne en Slime 7', author: 'Fuse, Taiki Kawakami', volume: 7, format: 'epub' }, slime(7), 'sure'],
    [{ name: 'Moi, quand je me réincarne en Slime, Vol. 7 (manga)', author: 'Fuse', format: 'epub' }, slime(7), 'sure'],
    [{ name: 'Moi, quand je me réincarne en Slime T07', author: 'Fuse', format: 'cbz' }, slime(7), 'sure'],
    [{ name: 'Moi, quand je me réincarne en Slime T07.cbz' }, slime(7), 'sure'],
    [{ name: 'Moi, quand je me réincarne en Slime v01-12 (Light Novel) (epub)' }, slime('all'), null],
    [{ name: 'Moi, quand je me réincarne en Slime, Vol. 7 (light novel)', author: 'Fuse, Taiki Kawakami' }, slime(7), null],
    [{ name: 'Naruto 12', author: 'Masashi Kishimoto', format: 'epub' }, manga('Naruto', 'Masashi Kishimoto', 12), 'sure'],
    [{ name: 'Naruto 12', author: 'Masashi Kishimoto', format: 'epub' }, manga('Naruto', 'Masashi Kishimoto', 1), null],
    [{ name: 'one piece t.60 ; petit frère', author: 'Author Unknown', format: 'pdf' }, manga('One Piece', 'Eiichirou Oda', 60), 'sure'],
    [{ name: 'Bleach 10 Tattoo on the sky', author: 'Tite Kubo', format: 'pdf' }, manga('Bleach', 'Tite Kubo', 10), 'sure'],
    [{ name: 'End of hypnosis (Bleach 20)', author: 'Tite Kubo', format: 'pdf' }, manga('Bleach', 'Tite Kubo', 20), 'sure'],
    [{ name: 'Bleach 1, 2, 3', author: 'Tite Kubo', format: 'pdf' }, manga('Bleach', 'Tite Kubo', 1), null],
    [{ name: 'Bleach 3 tomes', author: 'Tite Kubo', format: 'pdf' }, manga('Bleach', 'Tite Kubo', 3), null],
    [{ name: 'Fullmetal Alchemist - FR - Volume 3', author: 'Hiromu Arakawa', format: 'cbz' }, manga('Fullmetal Alchemist', 'Hiromu Arakawa', 3), 'sure'],
    [{ name: 'Naruto 12' }, manga('Naruto', 'Masashi Kishimoto', 12), null],
    [{ name: 'Naruto 12', author: 'Author Unknown', format: 'pdf' }, manga('Naruto', 'Masashi Kishimoto', 12), null],
    [{ name: 'Naruto 700', author: 'Masashi Kishimoto', format: 'pdf' }, manga('Naruto', 'Masashi Kishimoto', 700, { lastVolume: 72 }), null],
    [{ name: 'Saga 8', author: 'Brian K Vaughan', format: 'pdf' }, comic('Saga', 'Brian K. Vaughan', 8), null],
    [{ name: 'Heartstopper v01 (Graphic Novel)' }, heartstopper, 'sure']
  ])('$0.name', (copy, wanted, expected) => {
    expect(verdict(copy, wanted)).toBe(expected)
  })

  it.each(['Vagabond VIZBIG Edition v03', 'Vagabond Omnibus v03', 'Vagabond (3-in-1 Edition) v03'])('never surely takes an edition numbered anew: %s', (name) => {
    expect(verdict({ name }, manga('Vagabond', 'Takehiko Inoue', 3))).not.toBe('sure')
  })
})
