import { describe, expect, it } from 'vitest'
import { fakeParse } from '@test/helpers/grab-fakes'
import { coversEpisode, holdsSeasonPart, isArtistCollection, isMovieCopy, isMusicCopy, isSeasonPack, isShowPack, normalize, titleMatches } from './match'

const p = fakeParse

describe('titles', () => {
  it('folds accents, case, punctuation and ampersands', () => {
    expect(normalize("L'Été dernier")).toBe('l ete dernier')
    expect(normalize('Tom & Jerry')).toBe('tom and jerry')
  })

  it('matches the title, not a prefix of it, and ignores a trailing year', () => {
    expect(titleMatches('The Bear', ['The Bear'])).toBe(true)
    expect(titleMatches('the bear 2022', ['The Bear'])).toBe(true)
    expect(titleMatches('The Bear Necessities', ['The Bear'])).toBe(false)
    expect(titleMatches('', [''])).toBe(false)
    expect(titleMatches('Dune', ['Dune: Part Two'])).toBe(false)
  })

  it('forgives a typo in a release name', () => {
    expect(titleMatches('Spidreman Homecoming', ['Spider-Man: Homecoming'])).toBe(true)
    expect(titleMatches('Breking Bad', ['Breaking Bad'])).toBe(true)
    expect(isShowPack(p('Breking.Bad.S01.1080p'), ['Breaking Bad'])).toBe(true)
    expect(titleMatches('Spider Man Homecomnig 2017', ['Spider-Man: Homecoming'])).toBe(true)
  })

  it('never forgives its way to another film: short names, numbers, sequels named by a plural', () => {
    expect(titleMatches('Aliens', ['Alien'])).toBe(false)
    expect(titleMatches('Alien', ['Aliens'])).toBe(false)
    expect(titleMatches('Predators', ['Predator'])).toBe(false)
    expect(titleMatches('Rocky III', ['Rocky II'])).toBe(false)
    expect(titleMatches('Kill Bill Part 2', ['Kill Bill: Part 1'])).toBe(false)
    expect(titleMatches('Harry Potter and the Deathly Hallows Part 2', ['Harry Potter and the Deathly Hallows: Part 1'])).toBe(false)
  })

  it('ignores a series number inside an anime film name, but not a title that is one', () => {
    expect(titleMatches('Dragon Ball Z - Movie 9 - Bojack Unbound', ['Dragon Ball Z: Bojack Unbound'])).toBe(true)
    expect(titleMatches('Movie 43', ['Movie 43'])).toBe(true)
    expect(titleMatches('Movie 43', ['Movie'])).toBe(false)
    expect(titleMatches('Dragon Ball Z - Movie 9 - Bojack Unbound', ['Dragon Ball Z'])).toBe(false)
  })
})

describe('movies', () => {
  const titles = ['Dune: Part Two']
  const none = { main: 2024, known: [], others: [] }
  it('takes any year or none (the score weighs it), when no other film has the title', () => {
    expect(isMovieCopy(p('Dune.Part.Two.2023.1080p'), titles, none)).toBe(true)
    expect(isMovieCopy(p('Dune.Part.Two.2019.1080p'), titles, none)).toBe(true)
    expect(isMovieCopy({ title: 'Dune Part Two' }, titles, none)).toBe(true)
    expect(isMovieCopy(p('Dune.Part.Two.2021.1080p'), titles, { main: null, known: [], others: [] })).toBe(true)
  })
  it('never takes a namesake: Dune 2021 is not satisfied by Dune 1984 (or 1985)', () => {
    const dune = ['Dune']
    const years = { main: 2021, known: [2022], others: [1984] }
    expect(isMovieCopy(p('Dune.1984.1080p.BluRay'), dune, years)).toBe(false)
    expect(isMovieCopy(p('Dune.1985.1080p.BluRay'), dune, years)).toBe(false)
    expect(isMovieCopy(p('Dune.2021.1080p'), dune, years)).toBe(true)
    expect(isMovieCopy(p('Dune.2022.1080p'), dune, years)).toBe(true)
    expect(isMovieCopy(p('Dune.2023.1080p'), dune, years)).toBe(true)
    expect(isMovieCopy(p('Dune.1999.1080p'), dune, years)).toBe(true)
    expect(isMovieCopy({ title: 'Dune' }, dune, years)).toBe(true)
  })
  it('its own release year wins over a namesake of the same year; a namesake year beats one of its later releases', () => {
    const t = ['Twins']
    expect(isMovieCopy(p('Twins.1988.1080p'), t, { main: 1988, known: [], others: [1988] })).toBe(true)
    expect(isMovieCopy(p('Twins.2005.1080p'), t, { main: 1988, known: [2005], others: [2005] })).toBe(false)
    // One off its own year and one off a namesake's: its own.
    expect(isMovieCopy(p('Twins.1989.1080p'), t, { main: 1988, known: [], others: [1990] })).toBe(true)
  })
  it('a typo in the name never lets a namesake of another year through', () => {
    const homecoming = { main: 2017, known: [], others: [1985] }
    expect(isMovieCopy({ title: 'Spidreman Homecoming', year: 2017 }, ['Spider-Man: Homecoming'], homecoming)).toBe(true)
    expect(isMovieCopy({ title: 'Spidreman Homecoming', year: 1985 }, ['Spider-Man: Homecoming'], homecoming)).toBe(false)
    expect(isMovieCopy({ title: 'Rocky III', year: 1982 }, ['Rocky II'], { main: 1979, known: [], others: [] })).toBe(false)
  })
  it('refuses TV names', () => {
    expect(isMovieCopy(p('Dune.Part.Two.S01E02.1080p'), titles, none)).toBe(false)
    expect(isMovieCopy(p('Dune.Part.Two.S01.1080p'), titles, none)).toBe(false)
  })
})

describe('TV shapes', () => {
  const titles = ['The Bear']
  it('season packs: the right season, no episode number; complete packs count; other seasons do not', () => {
    expect(isSeasonPack(p('The.Bear.S02.1080p'), titles, 2)).toBe(true)
    expect(isSeasonPack(p('The.Bear.S01-S03.1080p'), titles, 2)).toBe(true)
    expect(isSeasonPack(p('The.Bear.S01-S03.1080p'), titles, 4)).toBe(false)
    expect(isSeasonPack(p('The.Bear.Complete.1080p'), titles, 2)).toBe(true)
    expect(isSeasonPack(p('The.Bear.S03.1080p'), titles, 2)).toBe(false)
    expect(isSeasonPack(p('The.Bear.S02E01.1080p'), titles, 2)).toBe(false)
  })
  it('episodes: the episode itself or a pack that holds it', () => {
    expect(coversEpisode(p('The.Bear.S02E03.1080p'), titles, 2, 3)).toBe(true)
    expect(coversEpisode(p('The.Bear.S02E04.1080p'), titles, 2, 3)).toBe(false)
    expect(coversEpisode(p('The.Bear.S03E03.1080p'), titles, 2, 3)).toBe(false)
    expect(coversEpisode(p('The.Bear.S02.1080p'), titles, 2, 3)).toBe(true)
    expect(coversEpisode(p('Other.Show.S02E03.1080p'), titles, 2, 3)).toBe(false)
  })
  it('season parts: its own episodes and the packs that hold it', () => {
    expect(holdsSeasonPart(p('The.Bear.S02E03.1080p'), titles, 2)).toBe(true)
    expect(holdsSeasonPart(p('The.Bear.S02.1080p'), titles, 2)).toBe(true)
    expect(holdsSeasonPart(p('The.Bear.Complete.1080p'), titles, 2)).toBe(true)
    expect(holdsSeasonPart(p('The.Bear.S03E03.1080p'), titles, 2)).toBe(false)
    expect(holdsSeasonPart(p('Other.Show.S02E03.1080p'), titles, 2)).toBe(false)
  })
  it('show packs: any pack of the show, never a single episode', () => {
    expect(isShowPack(p('The.Bear.Complete.1080p'), titles)).toBe(true)
    expect(isShowPack(p('The.Bear.S01-S03.1080p'), titles)).toBe(true)
    expect(isShowPack(p('The.Bear.S01.1080p'), titles)).toBe(true)
    expect(isShowPack(p('The.Bear.S01E01.1080p'), titles)).toBe(false)
    expect(isShowPack(p('Other.Show.S01.1080p'), titles)).toBe(false)
  })
})

describe('music names', () => {
  it('needs the artist and one wanted word group, as whole words', () => {
    expect(isMusicCopy('Linkin Park - Meteora (2003) [FLAC]', 'Linkin Park', ['Meteora'])).toBe(true)
    expect(isMusicCopy('Meteora [FLAC]', 'Linkin Park', ['Meteora'])).toBe(false)
    expect(isMusicCopy('Linkin Park - Hybrid Theory', 'Linkin Park', ['Meteora'])).toBe(false)
    expect(isMusicCopy('Linkin Parks - Meteoras', 'Linkin Park', ['Meteora'])).toBe(false)
  })
  it('takes the lead name of a credit with a backing band', () => {
    expect(isMusicCopy('Artie Shaw - Dancing on the Ceiling [FLAC]', 'Artie Shaw and His Gramercy Five', ['Dancing on the Ceiling'])).toBe(true)
    expect(isMusicCopy('Gramercy Five - Dancing on the Ceiling', 'Artie Shaw and His Gramercy Five', ['Dancing on the Ceiling'])).toBe(false)
  })
  it('a title followed by another record’s word is that other record', () => {
    // Weekly Auto pick audit 2026-12-18: Auto took the Rarities disc for the album Moon Safari.
    expect(isMusicCopy('Air - Moon Safari Rarities (25th Anniversary Edition) (2023) Mp3 320kbps', 'Air', ['Moon Safari'])).toBe(false)
    expect(isMusicCopy('Air - Moon Safari Remixes, Rarities And Radio Sessions (2008) FLAC', 'Air', ['Moon Safari'])).toBe(false)
    expect(isMusicCopy('David Bowie - Heroes Live in Berlin', 'David Bowie', ['Heroes'])).toBe(false)
    expect(isMusicCopy('Air - Moon Safari (10th Anniversary Special Edition)', 'Air', ['Moon Safari'])).toBe(true)
    expect(isMusicCopy('Air - Moon Safari - 320kbps [karl2802]', 'Air', ['Moon Safari'])).toBe(true)
    expect(isMusicCopy('Air - Moon Safari Rarities (25th Anniversary Edition) (2023) Mp3 320kbps', 'Air', ['Moon Safari Rarities'])).toBe(true)
    expect(isMusicCopy('Nirvana - MTV Unplugged in New York (1994) [FLAC]', 'Nirvana', ['MTV Unplugged in New York'])).toBe(true)
  })

  it('does not require an artist for compilations', () => {
    expect(isMusicCopy('Now 99 [MP3]', 'Various Artists', ['Now 99'])).toBe(true)
  })
  it('tolerates a spelling slip but not another name', () => {
    expect(isMusicCopy('Elvis Presley - Elvis 30 #1 Hits (2002) [FLAC]', 'Elvis Presley', ['Elv1s: 30 #1 Hits'])).toBe(true)
    expect(isMusicCopy('Artie Shw - Dancing on the Cieling', 'Artie Shaw', ['Dancing on the Ceiling'])).toBe(true)
    expect(isMusicCopy('Elvis Presley - Elvis 2nd to None', 'Elvis Presley', ['Elv1s: 30 #1 Hits'])).toBe(false)
  })
  it('knows a copy of all of an artist’s records, in several languages and with a slip', () => {
    expect(isArtistCollection('Linkin Park - Discography (2000-2017) [MP3 320]', 'Linkin Park')).toBe(true)
    expect(isArtistCollection('Linkin Park - Discografia Completa', 'Linkin Park')).toBe(true)
    expect(isArtistCollection('Linkin Park - Discograpy 2000-2017', 'Linkin Park')).toBe(true)
    expect(isArtistCollection('Daft Punk - The Complete Collection [MP3]', 'Daft Punk')).toBe(true)
    expect(isArtistCollection('Daft Punk - Intégrale', 'Daft Punk')).toBe(true)
  })
  it('wants the artist in a collection’s name, and never calls a single record one', () => {
    expect(isArtistCollection('Metallica - Discography', 'Linkin Park')).toBe(false)
    expect(isArtistCollection('Linkin Park - Meteora (2003)', 'Linkin Park')).toBe(false)
    expect(isArtistCollection('Now Collection 2020', 'Various Artists')).toBe(false)
  })
})
