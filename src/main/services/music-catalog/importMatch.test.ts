import { describe, expect, it } from 'vitest'
import type { ImportLine } from '@shared/types'
import { LP, REC, RG, anId, insertSongHistory, json, musicKit, type Route } from '@test/helpers/music'
import { bareTitle } from './importMatch'

const recordings = (body: unknown): Route => ({ match: '/recording?', body })
const groups = (body: unknown): Route => ({ match: '/release-group?', body })
const song = (artist: string, title: string, album: string | null = null): ImportLine => ({ kind: 'song', artist, title, album })
const album = (artist: string, title: string): ImportLine => ({ kind: 'album', artist, title, album: null })
/** MusicBrainz knows no artist by another name: the last of the wider searches ends there. */
const noAliases: Route = { match: '/artist?', body: { artists: [] } }

const lpCredit = [{ name: 'Linkin Park', artist: { id: LP, name: 'Linkin Park' } }]
const rg = (id: string, title: string, primary: string, secondary: string[] = [], date = '2003-03-25') => ({
  id,
  title,
  'primary-type': primary,
  'secondary-types': secondary,
  'first-release-date': date,
  'artist-credit': lpCredit
})

describe('bareTitle', () => {
  it('drops editions, remasters, tails and featured artists', () => {
    expect(bareTitle('Reanimation (Bonus Edition)')).toBe('reanimation')
    expect(bareTitle('Hybrid Theory [Remastered 2020]')).toBe('hybrid theory')
    expect(bareTitle('Numb - 2003 Remaster')).toBe('numb')
    expect(bareTitle('Numb feat. Jay-Z')).toBe('numb')
    expect(bareTitle('(Untitled)')).toBe('untitled')
  })

  it('drops the remaster and live tails streaming services print', () => {
    expect(bareTitle('Numb - Remastered 2011')).toBe('numb')
    expect(bareTitle('Numb (2011 Remaster)')).toBe('numb')
    expect(bareTitle('Numb – Live at Milton Keynes')).toBe('numb')
    expect(bareTitle('Numb (Live)')).toBe('numb')
  })
})

describe('matchImport: a song credited to several artists', () => {
  const empty = { recordings: [] }
  /** Only the search under the first artist alone answers. */
  const firstOnly = (body: unknown): Route[] => [
    { match: 'artist%3A(linkin%20park)', body },
    { match: '/recording?', body: empty },
    noAliases
  ]

  it('asks again under the first artist alone when the whole credit finds nothing', async () => {
    const { catalog, log } = musicKit(firstOnly(json('recordings-numb-linkin-park.json')))
    const match = await catalog.matchImport(song('Linkin Park, Jay-Z', 'Numb'))
    expect(match).toMatchObject({ status: 'found', target: { kind: 'song', recordingId: REC.NUMB, albumId: RG.ME } })
    const queries = log.map((l) => decodeURIComponent(l.url))
    expect(queries[0]).toContain('artist:(Linkin Park, Jay\\-Z)')
    expect(queries[1]).toContain('recording:(numb) AND artist:(linkin park) AND status:official')
    expect(log).toHaveLength(2)
  })

  it('asks the named album first under the first artist too', async () => {
    const { catalog, log } = musicKit(firstOnly(json('recordings-numb-linkin-park.json')))
    const match = await catalog.matchImport(song('Linkin Park & Jay-Z', 'Numb', 'Meteora'))
    expect(match).toMatchObject({ status: 'found', target: { kind: 'song', recordingId: REC.NUMB, albumId: RG.ME } })
    expect(decodeURIComponent(log[2]!.url)).toContain('artist:(linkin park) AND status:official AND release:(meteora)')
  })

  it('does not ask twice for a single artist', async () => {
    const { catalog, log } = musicKit([{ match: '/recording?', body: empty }, noAliases])
    await catalog.matchImport(song('Linkin Park', 'Numb'))
    // The usual search, the wider one and the other-names one.
    expect(log).toHaveLength(3)
  })
})

describe('matchImport: remaster and live tails', () => {
  it('takes the studio song for a remastered line', async () => {
    const { catalog } = musicKit([recordings(json('recordings-numb-linkin-park.json'))])
    expect(await catalog.matchImport(song('Linkin Park', 'Numb - Remastered 2011'))).toMatchObject({ status: 'found', target: { kind: 'song', recordingId: REC.NUMB } })
    expect(await catalog.matchImport(song('Linkin Park', 'Numb (2011 Remaster)'))).toMatchObject({ target: { kind: 'song', recordingId: REC.NUMB } })
  })

  it('takes the live take for a bracketed live line', async () => {
    const { catalog } = musicKit([recordings(json('recordings-numb-linkin-park.json'))])
    expect(await catalog.matchImport(song('Linkin Park', 'Numb (Live)'))).toMatchObject({ target: { kind: 'song', recordingId: REC.NUMB_LIVE } })
  })
})

describe('matchImport: songs', () => {
  it('finds the studio song on its album, not the single, the compilation, the live take or the video', async () => {
    const { catalog, log } = musicKit([recordings(json('recordings-numb-linkin-park.json'))])
    const match = await catalog.matchImport(song('Linkin Park', 'Numb'))
    expect(match).toEqual({
      status: 'found',
      target: { kind: 'song', recordingId: REC.NUMB, albumId: RG.ME },
      title: 'Numb',
      artist: 'Linkin Park',
      album: 'Meteora',
      albumId: RG.ME,
      artistId: LP,
      coverUrl: `babi-img://music/cover/${RG.ME}`,
      mark: 'none'
    })
    // One polite request per line.
    expect(log).toHaveLength(1)
    const query = decodeURIComponent(log[0]!.url)
    expect(query).toContain('limit=25')
    expect(query).toContain('recording:(numb) AND artist:(Linkin Park) AND status:official')
  })

  it('takes the song from the album the export names', async () => {
    const { catalog } = musicKit([recordings(json('recordings-numb-linkin-park.json'))])
    const match = await catalog.matchImport(song('Linkin Park', 'Numb', 'Numb'))
    expect(match).toMatchObject({ status: 'found', target: { kind: 'song', recordingId: REC.NUMB_SINGLE, albumId: RG.SINGLE } })
  })

  it("asks for an elided French title with its apostrophe, as MusicBrainz knows no word 'lenfant'", async () => {
    const { catalog, log } = musicKit([recordings({ recordings: [] }), noAliases])
    await catalog.matchImport(song('Kery James', 'L’enfant (Remastered)', 'Savoir & vivre ensemble'))
    const queries = log.map((l) => decodeURIComponent(l.url))
    expect(queries[0]).toContain("recording:(l'enfant) AND artist:(Kery James) AND status:official AND release:(savoir and vivre ensemble)")
    expect(queries[1]).toMatch(/recording:\(l'enfant\) AND artist:\(Kery James\) AND status:official$/)
    expect(queries[2]).toMatch(/recording:\(l'enfant\) AND \(artist:\(Kery James\) OR release:\(savoir and vivre ensemble\)\)$/)
    expect(queries[3]).toContain('/artist?')
    // No one else is called Kery James: no further search.
    expect(log).toHaveLength(4)
  })

  it('asks for the song on the album the export names when live takes and compilations crowd it out', async () => {
    const inTheEnd = (id: string, group: object) => ({
      id,
      title: 'In the End',
      'artist-credit': lpCredit,
      releases: [{ id: anId('8', 9), title: 'x', status: 'Official', date: '2000-10-24', 'release-group': group }]
    })
    const crowd = { recordings: [inTheEnd(REC.ITE_COMP, rg(RG.COMP, 'Now That’s What I Call Music! Best of 2000–2009', 'Album', ['Compilation']))] }
    const onAlbum = { recordings: [inTheEnd(REC.ITE, rg(RG.HT, 'Hybrid Theory', 'Album'))] }
    const { catalog, log } = musicKit([{ match: 'release%3A(hybrid%20theory)', body: onAlbum }, recordings(crowd)])
    const match = await catalog.matchImport(song('Linkin Park', 'In the End', 'Hybrid Theory'))
    expect(match).toMatchObject({ status: 'found', target: { kind: 'song', recordingId: REC.ITE, albumId: RG.HT }, album: 'Hybrid Theory' })
    // Found on that album: no second search.
    expect(log).toHaveLength(1)
  })

  it('searches the song on its own when the named album has no such song', async () => {
    const { catalog, log } = musicKit([{ match: 'release%3A', body: { recordings: [] } }, recordings(json('recordings-numb-linkin-park.json'))])
    const match = await catalog.matchImport(song('Linkin Park', 'Numb', 'Gym Mix'))
    expect(match).toMatchObject({ status: 'found', target: { kind: 'song', recordingId: REC.NUMB, albumId: RG.ME } })
    expect(log).toHaveLength(2)
  })

  it('picks the live take when the export asks for it', async () => {
    const { catalog } = musicKit([recordings(json('recordings-numb-linkin-park.json'))])
    const match = await catalog.matchImport(song('Linkin Park', 'Numb - Live'))
    expect(match).toMatchObject({ status: 'found', target: { kind: 'song', recordingId: REC.NUMB_LIVE } })
  })

  it('tolerates a spelling slip as a close match', async () => {
    const id = anId('9', 1)
    const { catalog } = musicKit([
      recordings({
        recordings: [{ id, title: 'Somewhere I Belong', 'artist-credit': lpCredit, releases: [{ id: anId('9', 2), title: 'Meteora', status: 'Official', date: '2003-03-25', 'release-group': rg(RG.ME, 'Meteora', 'Album') }] }]
      })
    ])
    const match = await catalog.matchImport(song('Linkn Park', 'Somewhere I Belongg'))
    expect(match).toMatchObject({ status: 'close', target: { kind: 'song', recordingId: id, albumId: RG.ME }, title: 'Somewhere I Belong', artist: 'Linkin Park' })
  })

  it('never takes a typo for another song, nor a live take for the studio one', async () => {
    const one = (title: string, disambiguation?: string) => ({
      recordings: [{ id: anId('9', 1), title, disambiguation, 'artist-credit': lpCredit, releases: [{ id: anId('9', 2), title: 'Meteora', status: 'Official', date: '2003-03-25', 'release-group': rg(RG.ME, 'Meteora', 'Album') }] }]
    })
    expect(await musicKit([recordings(one('Nums')), noAliases]).catalog.matchImport(song('Linkin Park', 'Numb'))).toEqual({ status: 'notFound' })
    expect(await musicKit([recordings(one('Part 2')), noAliases]).catalog.matchImport(song('Linkin Park', 'Part 1'))).toEqual({ status: 'notFound' })
    expect(await musicKit([recordings(one('Somewhere I Belong', 'live')), noAliases]).catalog.matchImport(song('Linkin Park', 'Somewhere I Belomg'))).toEqual({ status: 'notFound' })
  })

  it('marks a song downloaded before', async () => {
    const { catalog, db } = musicKit([recordings(json('recordings-numb-linkin-park.json'))])
    insertSongHistory(db, REC.NUMB, RG.ME)
    expect(await catalog.matchImport(song('Linkin Park', 'Numb'))).toMatchObject({ mark: 'downloaded' })
  })

  it('finds nothing when only another artist has the title', async () => {
    const { catalog } = musicKit([recordings(json('recordings-numb-linkin-park.json')), noAliases])
    expect(await catalog.matchImport(song('Placebo', 'Numb'))).toEqual({ status: 'notFound' })
  })

  it('finds nothing when MusicBrainz has no answer', async () => {
    const { catalog } = musicKit([recordings({ recordings: [] }), noAliases])
    expect(await catalog.matchImport(song('Linkin Park', 'Numb'))).toEqual({ status: 'notFound' })
  })

  it('fails when MusicBrainz cannot be reached, rather than calling the song missing', async () => {
    const { catalog } = musicKit([{ match: '/recording?', status: 500, body: '' }])
    await expect(catalog.matchImport(song('Linkin Park', 'Numb'))).rejects.toMatchObject({ code: 'NETWORK' })
  })

  describe('wider searches for a song the usual search missed', () => {
    const mthuda = anId('7', 1)
    const single = anId('7', 2)
    const sgudi = (status?: string) => ({
      recordings: [
        {
          id: anId('7', 3),
          title: 'Sgudi Snyc',
          'artist-credit': [{ name: 'De Mthuda', joinphrase: ', ', artist: { id: mthuda, name: 'De Mthuda' } }, { name: 'Eemoh', artist: { id: anId('7', 4), name: 'Eemoh' } }],
          releases: [{ id: anId('7', 5), title: 'Sgudi Snyc', status, date: '2022-01-28', 'release-group': { ...rg(single, 'Sgudi Snyc', 'Single', [], '2022-01-28'), 'artist-credit': [] } }]
        }
      ]
    })

    it('takes a single MusicBrainz left without a release status', async () => {
      const { catalog, log } = musicKit([{ match: 'status%3Aofficial', body: { recordings: [] } }, recordings(sgudi())])
      const match = await catalog.matchImport(song('De Mthuda', 'Sgudi Snyc', 'Sgudi Snyc'))
      expect(match).toMatchObject({ status: 'found', target: { kind: 'song', recordingId: anId('7', 3), albumId: single } })
      expect(decodeURIComponent(log[2]!.url)).toMatch(/recording:\(sgudi snyc\) AND \(artist:\(De Mthuda\) OR release:\(sgudi snyc\)\)$/)
      expect(log).toHaveLength(3)
    })

    it('still never takes a bootleg or promo', async () => {
      const { catalog } = musicKit([{ match: 'status%3Aofficial', body: { recordings: [] } }, recordings(sgudi('Bootleg')), noAliases])
      expect(await catalog.matchImport(song('De Mthuda', 'Sgudi Snyc', 'Sgudi Snyc'))).toEqual({ status: 'notFound' })
    })

    const powell = [{ name: 'John Powell', artist: { id: anId('6', 1), name: 'John Powell' } }]
    const singers = [{ name: 'Gerard Butler', joinphrase: ', ', artist: { id: anId('6', 2), name: 'Gerard Butler' } }, { name: 'Mary Jane Wells', artist: { id: anId('6', 3), name: 'Mary Jane Wells' } }]
    const soundtrack = anId('6', 4)
    const dancing = (credit: object[], releaseCredit: object[]) => ({
      id: anId('6', 5),
      title: 'For the Dancing and the Dreaming',
      'artist-credit': credit,
      releases: [
        {
          id: anId('6', 6),
          title: 'How to Train Your Dragon 2: Music From the Motion Picture',
          status: 'Official',
          date: '2014-06-10',
          'artist-credit': releaseCredit,
          'release-group': { ...rg(soundtrack, 'How to Train Your Dragon 2: Music From the Motion Picture', 'Album', ['Soundtrack'], '2014-06-10'), 'artist-credit': releaseCredit }
        }
      ]
    })
    const dragon = song('John Powell', 'For the Dancing and the Dreaming', 'How to Train Your Dragon 2 (Music from the Motion Picture)')

    it("takes a soundtrack's song sung by others on the album credited to the export's composer", async () => {
      const { catalog } = musicKit([{ match: 'status%3Aofficial', body: { recordings: [] } }, recordings({ recordings: [dancing(singers, powell)] })])
      expect(await catalog.matchImport(dragon)).toMatchObject({ status: 'found', target: { kind: 'song', recordingId: anId('6', 5), albumId: soundtrack }, artist: 'Gerard Butler, Mary Jane Wells' })
    })

    it("never takes another artist's take on an album not credited to the export's artist", async () => {
      const cover = [{ name: 'Choir Covers', artist: { id: anId('6', 7), name: 'Choir Covers' } }]
      const { catalog } = musicKit([{ match: 'status%3Aofficial', body: { recordings: [] } }, recordings({ recordings: [dancing(cover, cover)] }), noAliases])
      expect(await catalog.matchImport(dragon)).toEqual({ status: 'notFound' })
    })

    const jonsi = anId('5', 1)
    const goes = (credit: object[]) => ({
      recordings: [
        {
          id: anId('5', 2),
          title: 'Where No One Goes',
          'artist-credit': credit,
          releases: [{ id: anId('5', 3), title: 'x', status: 'Official', date: '2014-06-10', 'release-group': rg(soundtrack, 'How to Train Your Dragon 2: Music From the Motion Picture', 'Album', ['Soundtrack'], '2014-06-10') }]
        }
      ]
    })
    const goesLine = song('Jon Thor Birgisson', 'Where No One Goes', 'How to Train Your Dragon 2 (Music from the Motion Picture)')

    it('takes the song by the artist MusicBrainz knows under the export name as another of theirs', async () => {
      const { catalog, log } = musicKit([
        { match: 'arid%3A', body: goes([{ name: 'Jónsi', artist: { id: jonsi, name: 'Jónsi' } }]) },
        recordings({ recordings: [] }),
        { match: '/artist?', body: { artists: [{ id: jonsi, name: 'Jónsi', score: 100, aliases: [{ name: 'Jon Thor Birgisson' }, { name: 'Jón Þór Birgisson' }] }] } }
      ])
      expect(await catalog.matchImport(goesLine)).toMatchObject({ status: 'found', target: { kind: 'song', recordingId: anId('5', 2), albumId: soundtrack }, artist: 'Jónsi' })
      expect(decodeURIComponent(log.at(-1)!.url)).toMatch(new RegExp(`recording:\\(where no one goes\\) AND \\(arid:${jonsi}\\)$`))
    })

    it('searches no further when no artist goes by the export name as another name', async () => {
      const { catalog, log } = musicKit([
        recordings({ recordings: [] }),
        // Named so already, or with no alias: their songs were in the searches before.
        { match: '/artist?', body: { artists: [{ id: jonsi, name: 'Jon Thor Birgisson', score: 100 }, { id: anId('5', 4), name: 'Jónsi', score: 40 }] } }
      ])
      expect(await catalog.matchImport(goesLine)).toEqual({ status: 'notFound' })
      expect(log.some((l) => l.url.includes('arid%3A'))).toBe(false)
    })
  })
})

describe('matchImport: albums', () => {
  const reanimation = anId('9', 10)
  const reanimationLive = anId('9', 11)
  const groupsRoute = () =>
    groups({
      'release-groups': [
        rg(reanimationLive, 'Reanimation (Live)', 'Album', ['Live'], '2003-01-01'),
        rg(reanimation, 'Reanimation', 'Album', ['Remix'], '2002-07-30'),
        { ...rg(anId('9', 12), 'Reanimation', 'Album'), 'artist-credit': [{ name: 'Linkin Park Tribute', artist: { id: anId('9', 13), name: 'Linkin Park Tribute' } }] }
      ]
    })

  it('matches an edition of the album as close', async () => {
    const { catalog, log } = musicKit([groupsRoute()])
    const match = await catalog.matchImport(album('Linkin Park', 'Reanimation (Bonus Edition)'))
    expect(match).toEqual({
      status: 'close',
      target: { kind: 'album', albumId: reanimation },
      title: 'Reanimation',
      artist: 'Linkin Park',
      album: null,
      albumId: reanimation,
      artistId: LP,
      coverUrl: `babi-img://music/cover/${reanimation}`,
      mark: 'none'
    })
    expect(log).toHaveLength(1)
    expect(decodeURIComponent(log[0]!.url)).toContain('releasegroup:(reanimation) AND artist:(Linkin Park)')
  })

  it('matches the same title as found, and marks an album with a song downloaded as partly', async () => {
    const { catalog, db } = musicKit([groupsRoute()])
    insertSongHistory(db, REC.NUMB, reanimation)
    expect(await catalog.matchImport(album('Linkin Park', 'Reanimation'))).toMatchObject({ status: 'found', target: { albumId: reanimation }, mark: 'partly' })
  })

  it('prefers the album over a single of the same name, then the earliest', async () => {
    const { catalog } = musicKit([
      groups({ 'release-groups': [rg(RG.SINGLE, 'Numb', 'Single', [], '2003-09-01'), rg(anId('9', 20), 'Numb', 'Album', [], '2005-01-01'), rg(anId('9', 21), 'Numb', 'Album', [], '2004-01-01')] })
    ])
    expect(await catalog.matchImport(album('Linkin Park', 'Numb'))).toMatchObject({ target: { albumId: anId('9', 21) } })
  })

  it('finds nothing when only another artist has the album, or MusicBrainz has none', async () => {
    const { catalog } = musicKit([groupsRoute()])
    expect(await catalog.matchImport(album('Placebo', 'Reanimation'))).toEqual({ status: 'notFound' })
    const empty = musicKit([groups({ 'release-groups': [] })])
    expect(await empty.catalog.matchImport(album('Linkin Park', 'Reanimation'))).toEqual({ status: 'notFound' })
  })
})
