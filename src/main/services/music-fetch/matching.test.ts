import { describe, expect, it } from 'vitest'
import { artistsAgree, coreTitle, isSameRecording, lengthsAgree, parseClock, pickByName, pickCandidate, versionWords, type Candidate, type WantedTrack } from './matching'

const numb: WantedTrack = { artist: 'Linkin Park', title: 'Numb', album: 'Meteora', durationSeconds: 187 }
const found = (over: Partial<Candidate>): Candidate => ({
  videoId: 'v',
  title: 'Numb',
  artist: 'Linkin Park',
  album: 'Meteora',
  durationSeconds: 187,
  isSong: true,
  ...over
})

describe('the length rule', () => {
  it('accepts up to 5 seconds on short tracks and 3 % on long ones, on both sides', () => {
    expect(lengthsAgree(187, 192)).toBe(true)
    expect(lengthsAgree(187, 182)).toBe(true)
    expect(lengthsAgree(187, 193)).toBe(false)
    // 3 % of 600 s = 18 s
    expect(lengthsAgree(600, 618)).toBe(true)
    expect(lengthsAgree(600, 619)).toBe(false)
  })

  it('on the album’s own page allows 15 seconds or 10 %, so a hidden outro does not lose the track', () => {
    // Rihanna "Close to You": 238 s in the catalogue, 224 s on the ANTI album page.
    expect(lengthsAgree(238, 224)).toBe(false)
    expect(lengthsAgree(238, 224, true)).toBe(true)
    expect(lengthsAgree(100, 115, true)).toBe(true)
    expect(lengthsAgree(100, 116, true)).toBe(false)
    // 10 % of 400 s = 40 s
    expect(lengthsAgree(400, 440, true)).toBe(true)
    expect(lengthsAgree(400, 441, true)).toBe(false)
  })

  it('is skipped when the catalogue has no length', () => {
    expect(isSameRecording({ ...numb, durationSeconds: null }, found({ durationSeconds: 400 }))).toBe(true)
  })

  it('accepts a result whose length YouTube does not show', () => {
    expect(isSameRecording(numb, found({ durationSeconds: null }))).toBe(true)
  })
})

describe('tolerated differences', () => {
  it.each([
    ["Don't Stay", 'Don’t Stay'],
    ['Numb', 'Numb (feat. Jay-Z)'],
    ['Numb', 'Numb [feat. Jay-Z]'],
    ['Numb', 'Numb feat. Jay-Z'],
    ['Numb', 'Numb - Radio Edit'],
    ['Numb', 'Numb (Radio Edit)'],
    ['Numb', 'Numb (Remastered)'],
    ['Numb', 'Numb (2011 Remaster)'],
    ['Numb', 'Numb - Remastered 2009'],
    ['Numb', 'Numb (Album Version)'],
    ['Nuvole Bianche', 'Einaudi: Nuvole Bianche']
  ])('%s matches %s', (wantedTitle, foundTitle) => {
    const artist = foundTitle.startsWith('Einaudi') ? 'Ludovico Einaudi' : 'Linkin Park'
    const wanted = { ...numb, artist, title: wantedTitle }
    expect(isSameRecording(wanted, found({ artist, title: foundTitle }))).toBe(true)
  })

  it('also tolerates the extra words on the wanted side', () => {
    expect(coreTitle('Numb (feat. X) - Remastered 2009', 'Linkin Park')).toBe(coreTitle('Numb', 'Linkin Park'))
  })

  it('keeps a colon that is part of the title', () => {
    expect(coreTitle('Dune: Part Two', 'Hans Zimmer')).toBe('dune part two')
  })
})

describe('kept strict: another version never replaces the original', () => {
  it.each([
    'Numb (Live)',
    'Numb (Live at Wembley)',
    'Numb - Acoustic',
    'Numb (Acoustic Version)',
    'Numb (Remix)',
    'Numb (Demo)',
    'Numb (Sped Up)',
    'Numb (adult contemporary easy listening version)',
    'Numb (Instrumental)',
    'Numb (Karaoke Version)'
  ])('%s is not Numb', (title) => {
    expect(isSameRecording(numb, found({ title }))).toBe(false)
  })

  it('rejects a track filed on a live / remix / demo album even with the right title', () => {
    expect(isSameRecording(numb, found({ album: 'Live in Texas' }))).toBe(false)
    expect(isSameRecording(numb, found({ album: 'Meteora (Remix Version)' }))).toBe(false)
    expect(isSameRecording(numb, found({ album: 'Demos' }))).toBe(false)
  })

  it('lets a live album match when the wanted album is the live one', () => {
    const wanted = { ...numb, album: 'Live in Texas' }
    expect(isSameRecording(wanted, found({ album: 'Live in Texas' }))).toBe(true)
  })

  it('finds version words but not in "album version" / "original version"', () => {
    expect([...versionWords('Numb (Live) - Sped Up')].sort()).toEqual(['live', 'sped up'])
    expect(versionWords('Numb (Album Version)').size).toBe(0)
  })
})

describe('artists', () => {
  it('agree when one side lists the same names in another style', () => {
    expect(artistsAgree('Jay-Z & Linkin Park', 'Jay-Z, Linkin Park')).toBe(true)
    expect(artistsAgree('Beyoncé', 'Beyonce')).toBe(true)
  })

  it('agree when the catalogue lists only the main artist of a collaboration', () => {
    expect(artistsAgree('Linkin Park', 'Linkin Park & Jay-Z')).toBe(true)
  })

  it("agree when a leader's backing band is credited differently", () => {
    expect(artistsAgree('Artie Shaw and His Gramercy Five', 'Artie Shaw and His Orchestra & Gramercy Five')).toBe(true)
    expect(artistsAgree('Duke Ellington and His Famous Orchestra', 'Duke Ellington')).toBe(true)
    expect(artistsAgree('Artie Shaw and His Gramercy Five', 'Benny Goodman and His Orchestra')).toBe(false)
  })

  it("titles tolerate word spacing, and a leading article on the album's own page only", () => {
    const wanted = { artist: 'Artie Shaw', title: "S'Wonderful", album: 'Dancing on the Ceiling', durationSeconds: 186 }
    const track = { videoId: 'v', title: "'S Wonderful", artist: '', album: null, durationSeconds: 187, isSong: true }
    expect(isSameRecording(wanted, track, true)).toBe(true)
    const man = { ...wanted, title: 'A Man I Love', durationSeconds: 188 }
    expect(isSameRecording(man, { ...track, title: 'The Man I Love', durationSeconds: 189 }, true)).toBe(true)
    expect(isSameRecording(man, { ...track, title: 'The Man I Love', artist: 'Artie Shaw', album: 'Dancing on the Ceiling', durationSeconds: 189 })).toBe(false)
  })

  it('disagree for a different act with the same title', () => {
    expect(artistsAgree('Linkin Park', 'XXXTENTACION')).toBe(false)
    expect(isSameRecording(numb, found({ artist: 'Jala Brat, Buba Corelli & Rick Ross' }))).toBe(false)
  })
})

describe('picking among candidates', () => {
  it('prefers the wanted album, then official audio, then the closest length, then search order', () => {
    const other = found({ videoId: 'other-album', album: 'Meteora 20th Anniversary Edition', durationSeconds: 187 })
    const sameAlbum = found({ videoId: 'same-album', durationSeconds: 190 })
    const video = found({ videoId: 'video', album: null, isSong: false, durationSeconds: 187 })
    expect(pickCandidate(numb, [other, video, sameAlbum])?.videoId).toBe('same-album')
    expect(pickCandidate(numb, [video, other])?.videoId).toBe('other-album')
    const near = found({ videoId: 'near', album: 'Hybrid Theory', durationSeconds: 188 })
    const far = found({ videoId: 'far', album: 'Hybrid Theory', durationSeconds: 191 })
    expect(pickCandidate({ ...numb, album: 'Elsewhere' }, [far, near])?.videoId).toBe('near')
  })

  it('returns null when nothing passes', () => {
    expect(pickCandidate(numb, [found({ title: 'Numb (Live)' }), found({ durationSeconds: 400 })])).toBeNull()
    expect(pickCandidate(numb, [])).toBeNull()
  })

  it('on an album page (no artist, no album per row) only title and length count', () => {
    const page = [found({ videoId: 'a', artist: '', album: null, title: 'Faint', durationSeconds: 163 }), found({ videoId: 'b', artist: '', album: null })]
    expect(pickCandidate(numb, page, true)?.videoId).toBe('b')
  })

  it('a search result keeps the strict length rule; the album page gets the looser one', () => {
    const close: WantedTrack = { artist: 'Rihanna', title: 'Close to You', album: 'ANTI', durationSeconds: 238 }
    const row = found({ title: 'Close To You', artist: '', album: null, durationSeconds: 224 })
    expect(pickCandidate(close, [row], true)?.videoId).toBe(row.videoId)
    expect(pickCandidate(close, [{ ...row, artist: 'Rihanna', album: 'ANTI' }])).toBeNull()
  })
})

describe('spelling slips', () => {
  const elvis: WantedTrack = { artist: 'Elvis Presley', title: 'Suspicious Minds', album: 'Elv1s: 30 #1 Hits', durationSeconds: 262 }
  const minds = (over: Partial<Candidate>): Candidate => found({ artist: 'Elvis Presley', title: 'Suspicious Minds', album: 'Elvis 30 #1 Hits', durationSeconds: 262, ...over })

  it('tolerate a letter or two in titles, artists and album names', () => {
    expect(isSameRecording(elvis, minds({ title: 'Suspicous Minds' }))).toBe(true)
    expect(isSameRecording({ ...elvis, title: 'Someday Soon' }, minds({ title: 'Somday Soon' }))).toBe(true)
    expect(isSameRecording(elvis, minds({ artist: 'Elvis Prestley' }))).toBe(true)
    expect(isSameRecording({ ...elvis, artist: 'Elv1s Presley' }, minds({}))).toBe(true)
    // Two letters swapped count as one typo.
    expect(isSameRecording({ ...elvis, title: 'Someday Soon' }, minds({ title: 'Somedya Soon' }))).toBe(true)
    expect(artistsAgree('Linkin Park', 'Linkin Parc')).toBe(true)
    const elsewhere = minds({ videoId: 'elsewhere', album: 'Greatest Hits' })
    expect(pickCandidate(elvis, [elsewhere, minds({ videoId: 'album' })])?.videoId).toBe('album')
  })

  it('keep short names, numbers and other versions apart', () => {
    expect(isSameRecording(numb, found({ title: 'Nums' }))).toBe(false)
    expect(isSameRecording({ ...numb, title: 'Meteor' }, found({ title: 'Meteora' }))).toBe(false)
    expect(isSameRecording({ ...elvis, title: 'Help' }, minds({ title: 'Hell' }))).toBe(false)
    expect(isSameRecording({ ...elvis, title: 'Symphony No. 5' }, minds({ title: 'Symphony No. 6' }))).toBe(false)
    expect(isSameRecording({ ...elvis, title: 'Rocky II Theme' }, minds({ title: 'Rocky III Theme' }))).toBe(false)
    expect(isSameRecording({ ...elvis, title: 'Paranoid Part 1' }, minds({ title: 'Paranoid Part 2' }))).toBe(false)
    expect(isSameRecording({ ...elvis, title: 'Burning Love' }, minds({ title: 'Burning Love (Live)' }))).toBe(false)
    expect(isSameRecording(elvis, minds({ title: 'Suspicous Minds (Remix)' }))).toBe(false)
    expect(isSameRecording(elvis, minds({ title: 'Suspicous Minds', album: 'Elvis Live in Las Vegas' }))).toBe(false)
    expect(artistsAgree('Elvis Presley', 'Elvis Costello')).toBe(false)
  })
})

describe('by name, for a song the catalog does not list', () => {
  const faint: WantedTrack = { ...numb, title: 'Breaking the Habit', album: '' }
  const unknownLength: WantedTrack = { ...faint, durationSeconds: null }
  const habit = (over: Partial<Candidate>): Candidate => found({ title: 'Breaking the Habit', album: null, ...over })

  it('with a length known, tolerates the same spelling slips as any match', () => {
    expect(pickByName(faint, [habit({ title: 'Breakin the Habit' })])?.title).toBe('Breakin the Habit')
  })

  it('without a length, wants the exact title and a named artist', () => {
    expect(pickByName(unknownLength, [habit({ title: 'Breakin the Habit' })])).toBeNull()
    expect(pickByName(unknownLength, [habit({ artist: '' })])).toBeNull()
    expect(pickByName(unknownLength, [habit({ videoId: 'slip', title: 'Breakin the Habit' }), habit({ videoId: 'exact' })])?.videoId).toBe('exact')
  })

  it('never takes another version', () => {
    expect(pickByName(unknownLength, [found({ title: 'Numb (Live)' })])).toBeNull()
    expect(pickByName(numb, [found({ title: 'Numb (Live)' })])).toBeNull()
  })
})

describe('parseClock', () => {
  it('reads m:ss and h:mm:ss', () => {
    expect(parseClock('3:08')).toBe(188)
    expect(parseClock('1:02:03')).toBe(3723)
    expect(parseClock('3.8B plays')).toBeNull()
    expect(parseClock('')).toBeNull()
  })
})
