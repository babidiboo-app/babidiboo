import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { AppError } from '@shared/errors'
import type { ConfirmCopy, ImportItem, ImportMatch, LinkContents, ListCheck, MusicRecommended, MusicSearch } from '@shared/types'
import { defaultSettings } from '@shared/types'
import { listLine, musicList } from '../../test/lists'
import { forgetLastSearch } from './MusicScreen'
import { gate, ID, album, mountMusic, song, artistView, albumView, songView, type Handlers } from './testing'

const found: MusicSearch = {
  query: 'numb linkin park',
  needsArtistHint: false,
  lead: 'songs',
  songs: [
    song(),
    song({ id: '66666666-6666-4666-8666-666666666666', kind: 'Remix', versionOf: ID.song, mark: 'downloaded', listens: 840 })
  ],
  albums: [album()],
  artists: [{ id: ID.artist, name: 'Linkin Park', about: 'American rock band', listens: 0, pictureUrl: null, mark: 'partly' }]
}

function typeAndSearch(text: string) {
  const box = screen.getByRole('combobox')
  fireEvent.change(box, { target: { value: text } })
  fireEvent.submit(box.closest('form')!)
}

beforeEach(forgetLastSearch)

describe('music search', () => {
  it('searches on Enter only, with the trimmed text, and lists songs, albums and artists', async () => {
    const { babi } = mountMusic({ 'music.search': () => found })
    const box = screen.getByRole('combobox')
    fireEvent.change(box, { target: { value: '  numb linkin park ' } })
    expect(babi.to('music.search')).toHaveLength(0)

    fireEvent.submit(box.closest('form')!)
    await screen.findByRole('heading', { name: 'Songs' })

    expect(babi.to('music.search')).toEqual([{ query: 'numb linkin park' }])
    expect(screen.getByRole('heading', { name: 'Albums' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Artists' })).toBeTruthy()
    const songs = within(screen.getByRole('heading', { name: 'Songs' }).closest('section')!)
    expect(songs.getByText('2.62 M plays')).toBeTruthy()
    expect(songs.getByText('Remix')).toBeTruthy()
    expect(songs.getByText('Downloaded')).toBeTruthy()
    expect(songs.getAllByText('Linkin Park · Meteora · 2003 · 3:07')).toHaveLength(2)
  })

  it('ignores an empty box and shows the add-the-artist hint only when asked to', async () => {
    const { babi } = mountMusic({ 'music.search': () => ({ ...found, needsArtistHint: true }) })
    typeAndSearch('   ')
    expect(babi.to('music.search')).toHaveLength(0)
    expect(screen.queryByText(/Add the artist name/)).toBeNull()

    typeAndSearch('numb')
    await screen.findByText(/Add the artist name/)
  })

  it('says so when nothing is found', async () => {
    mountMusic({ 'music.search': () => ({ query: 'zzzz', songs: [], albums: [], artists: [], needsArtistHint: false, lead: 'songs' }) })
    typeAndSearch('zzzz')
    await screen.findByText('Nothing found for “zzzz”.')
  })

  it('shows a plain message when the search fails and retries on request', async () => {
    let attempts = 0
    const { babi } = mountMusic({
      'music.search': () => {
        if (++attempts === 1) throw new AppError('NETWORK', 'down')
        return found
      }
    })
    typeAndSearch('numb')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('could not reach the internet')

    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await screen.findByRole('heading', { name: 'Songs' })
    expect(babi.to('music.search')).toHaveLength(2)
  })

  it('keeps only the newest answer when searches overlap', async () => {
    const slow = gate<MusicSearch>()
    let n = 0
    mountMusic({ 'music.search': () => (++n === 1 ? slow.promise : { ...found, songs: [song({ title: 'Faint' })] }) })
    typeAndSearch('first')
    typeAndSearch('second')
    await screen.findByText('Faint')
    slow.resolve({ ...found, songs: [song({ title: 'Stale' })] })
    await waitFor(() => expect(screen.queryByText('Stale')).toBeNull())
    expect(screen.getByText('Faint')).toBeTruthy()
  })

  it('shows each section as it arrives while still searching, and ignores an older search’s progress', async () => {
    const slow = gate<MusicSearch>()
    const { babi } = mountMusic({ 'music.search': () => slow.promise })
    typeAndSearch('numb linkin park')
    babi.emit('music.searchProgress', { query: 'numb', result: { ...found, songs: [song({ title: 'Stale' })] } })
    babi.emit('music.searchProgress', { query: 'numb linkin park', result: { ...found, albums: [], artists: [] } })
    await screen.findByRole('heading', { name: 'Songs' })
    expect(screen.queryByText('Stale')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Artists' })).toBeNull()
    expect(screen.getByRole('status')).toBeTruthy()

    slow.resolve(found)
    await screen.findByRole('heading', { name: 'Artists' })
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  })

  it('returns to the same results after opening an artist and going back', async () => {
    mountMusic({ 'music.search': () => found, 'music.artist': () => artistView() })
    typeAndSearch('numb linkin park')
    const artists = await screen.findByRole('heading', { name: 'Artists' })
    fireEvent.click(within(artists.closest('section')!).getByRole('button', { name: 'Linkin Park' }))
    await screen.findByRole('heading', { name: 'Linkin Park' })

    fireEvent.click(screen.getByRole('button', { name: 'Back to search results' }))
    await screen.findByRole('heading', { name: 'Songs' })
    expect((screen.getByRole('combobox') as HTMLInputElement).value).toBe('numb linkin park')
  })

  it('shows the section named by lead first, the artist before songs for an artist query', async () => {
    mountMusic({ 'music.search': () => ({ ...found, lead: 'artists' }) })
    typeAndSearch('linkin park')
    await screen.findByRole('heading', { name: 'Artists' })
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Artists', 'Songs', 'Albums'])
  })

  it('skips a lead section that has no rows and keeps songs, albums, artists otherwise', async () => {
    mountMusic({ 'music.search': () => ({ ...found, lead: 'albums', songs: [] }) })
    typeAndSearch('meteora')
    await screen.findByRole('heading', { name: 'Albums' })
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Albums', 'Artists'])
  })

  it('opens the artist from one click anywhere on its row, once', async () => {
    const { babi } = mountMusic({ 'music.search': () => ({ ...found, lead: 'artists' }), 'music.artist': () => artistView() })
    typeAndSearch('linkin park')
    const artists = (await screen.findByRole('heading', { name: 'Artists' })).closest('section')!
    fireEvent.click(within(artists).getByText('American rock band'))
    await screen.findByRole('heading', { name: 'Linkin Park' })
    expect(babi.to('music.artist')).toHaveLength(1)
  })

  it('opens the song, album and artist pages from the results', async () => {
    mountMusic({
      'music.search': () => found,
      'music.song': () => songView(),
      'music.album': () => albumView()
    })
    typeAndSearch('numb')
    const songsSection = (await screen.findByRole('heading', { name: 'Songs' })).closest('section')!
    fireEvent.click(within(songsSection).getAllByRole('button', { name: 'Numb' })[0]!)
    await screen.findByText('On these albums')
  })
})

describe('Auto and Interactive on a result', () => {
  it('Auto sends the song with the album it is filed under and confirms', async () => {
    const { babi } = mountMusic({
      'music.search': () => found,
      'grab.auto': () => ({ status: 'queued', title: 'Numb', downloadIds: [1] })
    })
    typeAndSearch('numb')
    const section = (await screen.findByRole('heading', { name: 'Songs' })).closest('section')!
    fireEvent.click(within(section).getAllByRole('button', { name: 'Auto' })[0]!)

    await screen.findByText('Added “Numb”, best copy.')
    expect(babi.to('grab.auto')).toEqual([{ target: { kind: 'song', recordingId: ID.song, albumId: ID.album } }])
  })

  it('Auto on an album sends the album', async () => {
    const { babi } = mountMusic({
      'music.search': () => found,
      'grab.auto': () => ({ status: 'queued', title: 'Meteora', downloadIds: [1] })
    })
    typeAndSearch('meteora')
    const section = (await screen.findByRole('heading', { name: 'Albums' })).closest('section')!
    fireEvent.click(within(section).getByRole('button', { name: 'Auto' }))
    await screen.findByText('Added “Meteora”, best copy.')
    expect(babi.to('grab.auto')).toEqual([{ target: { kind: 'album', albumId: ID.album } }])
  })

  it('asks before downloading a finished song again and does nothing on No', async () => {
    const { babi } = mountMusic({
      'music.search': () => found,
      'grab.auto': () => ({ status: 'needsChoice', title: 'Numb', prompt: { kind: 'again' } })
    })
    typeAndSearch('numb')
    const section = (await screen.findByRole('heading', { name: 'Songs' })).closest('section')!
    fireEvent.click(within(section).getAllByRole('button', { name: 'Auto' })[0]!)

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('You already downloaded this — get it again?')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'No' }))
    await screen.findByText('Okay, nothing added.')
    expect(babi.to('grab.auto')).toHaveLength(1)
  })

  it('warns before a direct torrent with no VPN seen: Continue anyway goes on, Cancel adds nothing', async () => {
    const { babi } = mountMusic({
      'music.search': () => found,
      'grab.auto': (req) =>
        req.vpnAccepted ? { status: 'queued', title: 'Numb', downloadIds: [1] } : { status: 'needsVpnConfirm', title: 'Numb' },
      'settings.update': () => defaultSettings({ movies: '/m', tv: '/t', music: '/mu', books: '/b' })
    })
    typeAndSearch('numb')
    const section = (await screen.findByRole('heading', { name: 'Songs' })).closest('section')!
    const auto = () => fireEvent.click(within(section).getAllByRole('button', { name: 'Auto' })[0]!)

    auto()
    let dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await screen.findByText('Okay, nothing added.')
    expect(babi.to('grab.auto')).toHaveLength(1)

    auto()
    dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Never show this to me again/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue anyway' }))
    await screen.findByText('Added “Numb”, best copy.')
    expect(babi.to('grab.auto').at(-1)).toEqual({ target: { kind: 'song', recordingId: ID.song, albumId: ID.album }, vpnAccepted: true })
    expect(babi.to('settings.update')).toEqual([{ patch: { torrent: { vpnWarning: false } } }])
  })

  // SPEC › Music — Auto setup › Working out the format.
  it('asks about a copy whose format is only worked out: Cancel adds nothing, a yes carries every answer to the next question', async () => {
    const unsure = { site: 'Knaben', qualityLabel: '', sizeBytes: 10e6, trust: 'popular', trustPips: 2, codec: null, guessedCodec: null, guessedMusic: 'mp3_320', languages: [], languageGuess: null } satisfies ConfirmCopy
    const { babi } = mountMusic({
      'music.search': () => found,
      'grab.auto': (req) =>
        !req.choice
          ? { status: 'needsChoice', title: 'Numb', prompt: { kind: 'again' } }
          : !req.format
            ? { status: 'needsConfirm', title: 'Numb', unsure, confirmed: null, more: 0 }
            : !req.vpnAccepted
              ? { status: 'needsVpnConfirm', title: 'Numb' }
              : { status: 'queued', title: 'Numb', downloadIds: [1] }
    })
    typeAndSearch('numb')
    const section = (await screen.findByRole('heading', { name: 'Songs' })).closest('section')!
    const press = () => fireEvent.click(within(section).getAllByRole('button', { name: 'Auto' })[0]!)

    press()
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, get it again' }))
    let dialog = await screen.findByRole('dialog', { name: 'Numb: take this copy?' })
    expect(within(dialog).getByText('Probably MP3 320, not confirmed.')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await screen.findByText('Okay, nothing added.')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(babi.to('grab.auto')).toHaveLength(2)

    press()
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, get it again' }))
    dialog = await screen.findByRole('dialog', { name: 'Numb: take this copy?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Take this copy' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Continue anyway' }))
    await screen.findByText('Added “Numb”, best copy.')
    expect(babi.to('grab.auto').at(-1)).toEqual({
      target: { kind: 'song', recordingId: ID.song, albumId: ID.album },
      choice: 'again',
      format: 'best',
      vpnAccepted: true
    })
  })

  it('tells the user when there is no good match', async () => {
    mountMusic({ 'music.search': () => found, 'grab.auto': () => ({ status: 'noMatch', title: 'Numb', waiting: [] }) })
    typeAndSearch('numb')
    const section = (await screen.findByRole('heading', { name: 'Songs' })).closest('section')!
    fireEvent.click(within(section).getAllByRole('button', { name: 'Auto' })[0]!)
    await screen.findByText('No good match, try Interactive')
  })

  it('re-runs Auto once when a site that was waiting for its human check passes it', async () => {
    let n = 0
    const { babi } = mountMusic({
      'music.search': () => found,
      'grab.auto': () => (n++ === 0 ? { status: 'noMatch', title: 'Numb', waiting: ['1337x'] } : { status: 'queued', title: 'Numb', downloadIds: [1] })
    })
    typeAndSearch('numb')
    const section = (await screen.findByRole('heading', { name: 'Songs' })).closest('section')!
    fireEvent.click(within(section).getAllByRole('button', { name: 'Auto' })[0]!)
    await screen.findByText(/1337x is waiting for the human check/)
    babi.emit('cloudflare.check', { site: '1337x', state: 'passed' })
    await waitFor(() => expect(babi.to('grab.auto')).toHaveLength(2))
    await screen.findByText(/Added/)
  })

  it('Interactive opens the copies list for the song', async () => {
    mountMusic({ 'music.search': () => found })
    typeAndSearch('numb')
    const section = (await screen.findByRole('heading', { name: 'Songs' })).closest('section')!
    fireEvent.click(within(section).getAllByRole('button', { name: 'Interactive' })[0]!)

    const there = await screen.findByTestId('elsewhere')
    expect(there.dataset.screen).toBe('interactive')
    expect(JSON.parse(there.dataset.params!)).toEqual({
      target: JSON.stringify({ kind: 'song', recordingId: ID.song, albumId: ID.album }),
      title: 'Numb',
      from: 'music'
    })
  })
})

describe('music before any search', () => {
  const similar = { id: '55555555-5555-4555-8555-555555555555', name: 'Evanescence', about: '', listens: 0, pictureUrl: null, mark: 'none' as const }
  const picks: MusicRecommended = { basis: 'history', artists: [similar], albums: [album({ title: 'Fallen', artist: 'Evanescence' })], complete: true }

  it('shows the artists first and the albums as they arrive, with a waiting line until done', async () => {
    const slow = gate<MusicRecommended>()
    const { babi } = mountMusic({ 'music.recommended': () => slow.promise })
    await waitFor(() => expect(babi.to('music.recommended')).toHaveLength(1))
    expect(screen.getByRole('status').textContent).toBe('Finding music for you…')

    babi.emit('music.recommendedProgress', { ...picks, albums: [], complete: false })
    await screen.findByRole('heading', { name: 'Recommended for you' })
    expect(screen.getByRole('heading', { name: 'Artists like yours' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Albums from artists like yours' })).toBeNull()
    expect(screen.getByRole('status')).toBeTruthy()

    slow.resolve(picks)
    await screen.findByRole('heading', { name: 'Albums from artists like yours' })
    expect(screen.getByText('Fallen')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  })

  it('says the picks are what people play this week when no song was downloaded yet', async () => {
    mountMusic({ 'music.recommended': () => ({ ...picks, basis: 'popular' }) })
    await screen.findByRole('heading', { name: 'Popular right now' })
    expect(screen.getByRole('heading', { name: 'Albums people play this week' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Artists people play this week' })).toBeTruthy()
  })

  it('gives way to a search and comes back when the box is cleared', async () => {
    mountMusic({ 'music.recommended': () => picks, 'music.search': () => found })
    await screen.findByRole('heading', { name: 'Recommended for you' })
    typeAndSearch('numb linkin park')
    await screen.findByRole('heading', { name: 'Songs' })
    expect(screen.queryByRole('heading', { name: 'Recommended for you' })).toBeNull()

    fireEvent.change(screen.getByRole('combobox'), { target: { value: '' } })
    await screen.findByRole('heading', { name: 'Recommended for you' })
    expect(screen.queryByRole('heading', { name: 'Songs' })).toBeNull()
  })

  it('shows a plain message when the picks fail and retries on request', async () => {
    let fail = true
    mountMusic({
      'music.recommended': () => {
        if (fail) throw new AppError('NETWORK', 'offline')
        return picks
      }
    })
    await screen.findByRole('alert')
    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByRole('heading', { name: 'Recommended for you' })
  })
})

describe('a pasted music link', () => {
  type CatalogMatch = Extract<ImportMatch, { status: 'found' | 'close' }>
  const line = (title: string, over: Partial<ImportItem> = {}): ImportItem => ({
    key: `song|linkin park|${title.toLowerCase()}|`,
    kind: 'song',
    artist: 'Linkin Park',
    title,
    album: null,
    group: 'playlist',
    playlist: 'Road trip',
    ...over
  })
  const match = (title: string, recordingId: string, over: Partial<CatalogMatch> = {}): CatalogMatch => ({
    status: 'found',
    target: { kind: 'song', recordingId, albumId: ID.album },
    title,
    artist: 'Linkin Park',
    album: 'Meteora',
    albumId: ID.album,
    artistId: ID.artist,
    coverUrl: null,
    mark: 'none',
    ...over
  })
  /** Main reads the link, starts list 1 from it and answers with it, each line checked as `check` says. */
  const pasted = (contents: LinkContents, check: (item: ImportItem) => ListCheck): Handlers => {
    const list = musicList({ kind: contents.kind, source: contents.source, name: contents.name }, contents.items, check)
    return { 'import.link': () => contents, 'lists.start': () => list, 'lists.get': () => list }
  }
  const numb = line('Numb', { group: 'liked', playlist: null, album: 'Meteora' })
  const roadTrip = (items: ImportItem[]): LinkContents => ({ source: 'spotify', kind: 'playlist', name: 'Road trip', items })

  it('a song link shows the catalog row, Auto sends it like a search result, and the link stays out of the history', async () => {
    const url = 'https://open.spotify.com/track/2nLtzopw4rPReszdYBJU6h?si=abc'
    const contents: LinkContents = { source: 'spotify', kind: 'song', name: 'Numb', items: [numb] }
    const { babi } = mountMusic({
      ...pasted(contents, () => match('Numb', ID.song)),
      'grab.auto': () => ({ status: 'queued', title: 'Numb', downloadIds: [1] }),
      'searchHistory.list': () => [],
      'searchHistory.add': () => []
    })
    typeAndSearch(url)
    fireEvent.click(await screen.findByRole('button', { name: 'Auto' }))

    await screen.findByText('Added “Numb”, best copy.')
    expect(babi.to('import.link')).toEqual([{ url }])
    expect(babi.to('lists.start')).toEqual([{ contents }])
    expect(babi.to('grab.auto')).toEqual([{ target: { kind: 'song', recordingId: ID.song, albumId: ID.album } }])
    expect(babi.to('music.search')).toHaveLength(0)
    expect(babi.to('searchHistory.add')).toHaveLength(0)
  })

  it('a song link waits while the catalog is busy and shows the row once main finds it', async () => {
    const contents: LinkContents = { source: 'spotify', kind: 'song', name: 'Numb', items: [numb] }
    const { babi } = mountMusic({
      ...pasted(contents, () => ({ status: 'waiting' })),
      'lists.get': () => musicList({ kind: 'song', source: 'spotify', name: 'Numb' }, [numb], () => ({ status: 'waiting' }))
    })
    typeAndSearch('https://open.spotify.com/track/2nLtzopw4rPReszdYBJU6h')
    await screen.findByText('Looking for it in the music catalog…')

    babi.emit('lists.lines', { id: 1, lines: { [numb.key]: listLine({ status: 'matching' }, { busySince: 1 }) } })
    await screen.findByText('The music catalog is busy. It is asked again by itself…')
    babi.emit('lists.lines', { id: 1, lines: { [numb.key]: listLine(match('Numb', ID.song)) } })
    expect(await screen.findByRole('button', { name: 'Auto' })).toBeTruthy()
  })

  it('a song main could not look for offers to try again', async () => {
    const contents: LinkContents = { source: 'spotify', kind: 'song', name: 'Numb', items: [numb] }
    const { babi } = mountMusic({ ...pasted(contents, () => ({ status: 'failed' })), 'lists.retry': () => undefined })
    typeAndSearch('https://open.spotify.com/track/2nLtzopw4rPReszdYBJU6h')
    await screen.findByText('Couldn’t look for “Numb” in the music catalog.')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(babi.to('lists.retry')).toEqual([{ id: 1, key: numb.key }]))
  })

  it('a playlist link hands the download to main and shows where each line stands as main says', async () => {
    const have = '77777777-7777-4777-8777-777777777777'
    const { babi } = mountMusic({
      ...pasted(
        { source: 'deezer', kind: 'playlist', name: 'Road trip', items: [line('Numb'), line('Not In Catalog'), line('In The End'), line('Numb')] },
        ({ title }) =>
          title === 'Numb' ? match('Numb', ID.song) : title === 'In The End' ? match('In the End', have, { status: 'close', mark: 'downloaded' }) : { status: 'notFound' }
      ),
      'lists.download': () => undefined,
      'lists.tick': () => undefined
    })
    typeAndSearch('https://www.deezer.com/en/playlist/908622995')

    await screen.findByRole('heading', { name: 'Road trip' })
    expect(screen.getByText('Playlist from Deezer · 4 songs')).toBeTruthy()
    expect(screen.getByText('1 found · 1 not found · 1 already downloaded')).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Download “Numb”' }))
    await waitFor(() => expect(babi.to('lists.tick')).toEqual([{ id: 1, keys: [line('Numb').key], on: false }]))

    fireEvent.click(screen.getByRole('button', { name: 'Download 1 song' }))
    await waitFor(() => expect(babi.to('lists.download')).toEqual([{ id: 1 }]))
    // Main sends each line to Auto itself, whatever screen is open.
    expect(babi.to('grab.auto')).toHaveLength(0)

    babi.emit('lists.lines', {
      id: 1,
      lines: { [line('Numb').key]: listLine(match('Numb', ID.song), { outcome: 'added', downloads: [{ id: 9, state: 'going' }] }) }
    })
    expect(within(screen.getByText('Downloading').closest('li')!).getByRole('button', { name: 'Numb' })).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Download 0 songs' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('checkbox', { name: 'Download “Numb”' }) as HTMLInputElement).disabled).toBe(true)
  })

  it('a playlist says when the catalog is busy, and the waiting lines come in as main finds them', async () => {
    const waiting = line('Faint')
    const { babi } = mountMusic(
      pasted(roadTrip([line('Numb'), waiting]), ({ title }) => (title === 'Numb' ? match('Numb', ID.song) : { status: 'waiting' }))
    )
    typeAndSearch('https://open.spotify.com/playlist/6cQEUDB3rYBxQgU6Lvw6BN')
    await screen.findByRole('button', { name: 'Download 1 song' })

    babi.emit('lists.lines', { id: 1, lines: { [waiting.key]: listLine({ status: 'waiting' }, { busySince: 1 }) } })
    expect(screen.getByText('The music catalog is busy: 1 line waits and is asked again by itself.')).toBeTruthy()
    expect(screen.getByText('Catalog busy')).toBeTruthy()
    // Another list's lines are not this one's.
    babi.emit('lists.lines', { id: 2, lines: { [waiting.key]: listLine(match('Faint', ID.song)) } })
    expect(screen.getByText('Catalog busy')).toBeTruthy()

    babi.emit('lists.lines', { id: 1, lines: { [waiting.key]: listLine(match('Faint', ID.song)) } })
    expect(screen.getByRole('button', { name: 'Download 2 songs' })).toBeTruthy()
    expect(screen.queryByText(/The music catalog is busy/)).toBeNull()
  })

  it('a found playlist line opens its song, album and artist pages, and back shows the list again', async () => {
    const { babi } = mountMusic({
      ...pasted(roadTrip([line('Numb')]), () => match('Numb', ID.song)),
      'music.song': () => songView(),
      'music.album': () => albumView(),
      'music.artist': () => artistView()
    })
    typeAndSearch('https://open.spotify.com/playlist/6cQEUDB3rYBxQgU6Lvw6BN')
    const rowButton = async (name: string) => within((await screen.findByText('Found')).closest('li')!).getByRole('button', { name })
    const back = () => fireEvent.click(screen.getByRole('button', { name: /^Back/ }))

    fireEvent.click(await rowButton('Numb'))
    await screen.findByText('On these albums')
    expect(babi.to('music.song')).toHaveLength(1)
    back()

    fireEvent.click(await rowButton('Meteora'))
    await waitFor(() => expect(babi.to('music.album')).toHaveLength(1))
    back()

    fireEvent.click(await rowButton('Linkin Park'))
    await waitFor(() => expect(babi.to('music.artist')).toHaveLength(1))
    // The list was started once: the screen reads main's list on opening it and on each way back.
    expect(babi.to('lists.start')).toHaveLength(1)
    expect(babi.to('lists.get')).toEqual([{ id: 1 }, { id: 1 }, { id: 1 }])
  })

  it('a playlist line the catalog does not know is searched by hand, and the pick becomes its match', async () => {
    const missing = line('Not In Catalog')
    const { babi } = mountMusic({
      ...pasted(roadTrip([line('Numb'), missing]), ({ title }) => (title === 'Numb' ? match('Numb', ID.song) : { status: 'notFound' })),
      'music.search': () => found,
      'lists.choose': () => undefined
    })
    typeAndSearch('https://open.spotify.com/playlist/6cQEUDB3rYBxQgU6Lvw6BN')
    fireEvent.click(await screen.findByRole('button', { name: 'Search by hand' }))

    await screen.findByRole('heading', { name: 'Pick the match for “Not In Catalog” by Linkin Park' })
    expect(babi.to('music.search')).toEqual([{ query: 'Linkin Park Not In Catalog' }])
    expect((screen.getByRole('combobox') as HTMLInputElement).value).toBe('Linkin Park Not In Catalog')
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Use this' })).toHaveLength(2))

    fireEvent.click(screen.getAllByRole('button', { name: 'Use this' })[0]!)
    await screen.findByRole('heading', { name: 'Road trip' })
    const s = song()
    expect(babi.to('lists.choose')).toEqual([
      {
        id: 1,
        key: missing.key,
        match: { status: 'found', target: { kind: 'song', recordingId: s.id, albumId: s.albumId }, title: s.title, artist: s.artist, album: s.album, albumId: s.albumId, artistId: s.artistId, coverUrl: s.coverUrl, mark: s.mark }
      }
    ])
  })

  it('says so when main forgot the link’s list', async () => {
    const { babi } = mountMusic(pasted(roadTrip([line('Numb')]), () => match('Numb', ID.song)))
    typeAndSearch('https://open.spotify.com/playlist/6cQEUDB3rYBxQgU6Lvw6BN')
    await screen.findByRole('heading', { name: 'Road trip' })
    babi.emit('lists.removed', { id: 1 })
    expect(screen.getByText('This link’s list is no longer here. Paste the link again.')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Road trip' })).toBeNull()
  })

  it('shows main’s own words for a link it cannot read, and for one with nothing there', async () => {
    let answer = new AppError('INVALID_REQUEST', 'This is not a Spotify, Deezer or YouTube Music link.')
    mountMusic({
      'import.link': () => {
        throw answer
      }
    })
    typeAndSearch('https://example.com/some/page')
    expect((await screen.findByRole('alert')).textContent).toBe('This is not a Spotify, Deezer or YouTube Music link.')

    answer = new AppError('NOT_FOUND', 'Spotify has nothing at this link. It may be private or deleted.')
    typeAndSearch('https://open.spotify.com/playlist/0000000000000000000000')
    await screen.findByText('Spotify has nothing at this link. It may be private or deleted.')
  })

  it('a song the catalog does not know says so instead of a row', async () => {
    mountMusic(
      pasted({ source: 'youtubeMusic', kind: 'song', name: 'Nmub', items: [line('Nmub', { group: 'liked', playlist: null })] }, () => ({ status: 'notFound' }))
    )
    typeAndSearch('https://music.youtube.com/watch?v=kXYiU_JCYtU')
    await screen.findByText(/Couldn’t find “Nmub” by Linkin Park in the music catalog/)
    expect(screen.queryByRole('button', { name: 'Auto' })).toBeNull()
  })
})
