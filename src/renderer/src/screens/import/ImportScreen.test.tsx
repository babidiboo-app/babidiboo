import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AppError } from '@shared/errors'
import type { ImportItem, ImportMatch, ListCheck, MusicList } from '@shared/types'
import { fakeMain, renderScreens, type FakeMain } from '../../test/harness'
import { listLine, musicList } from '../../test/lists'
import { album as albumRow } from '../music/testing'

const item = (kind: ImportItem['kind'], title: string, group: ImportItem['group'] = kind === 'album' ? 'albums' : 'liked', playlist: string | null = null, album: string | null = null): ImportItem => ({
  key: `${kind}|linkin park|${title.toLowerCase()}|${(album ?? '').toLowerCase()}`,
  kind,
  artist: 'Linkin Park',
  title,
  album,
  group,
  playlist
})

const ITEMS: ImportItem[] = [
  item('album', 'Hybrid Theory'),
  item('album', 'Reanimation (Bonus Edition)'),
  item('album', 'LP Underground XI'),
  item('album', 'One More Light'),
  item('song', 'Numb', 'liked', null, 'Meteora'),
  item('song', 'Numb', 'playlist', 'Gym', 'Meteora'),
  item('song', 'Numb', 'playlist', 'Road trip', 'Meteora')
]
const [HT, RE, LP] = ITEMS as [ImportItem, ImportItem, ImportItem]
const NUMB = ITEMS[4]!

type Found = Extract<ImportMatch, { status: 'found' | 'close' }>
const album = (title: string, albumId: string, over: Partial<Found> = {}): Found => ({
  status: 'found',
  target: { kind: 'album', albumId },
  title,
  artist: 'Linkin Park',
  album: null,
  albumId,
  artistId: '',
  coverUrl: null,
  mark: 'none',
  ...over
})

function check(line: ImportItem): ListCheck {
  if (line.title === 'Hybrid Theory') return album('Hybrid Theory', 'rg-ht')
  if (line.title.startsWith('Reanimation')) return album('Reanimation', 'rg-re', { status: 'close' })
  if (line.title === 'One More Light') return album('One More Light', 'rg-oml', { mark: 'downloaded' })
  if (line.title === 'Numb') return { status: 'found', target: { kind: 'song', recordingId: 'rec-numb', albumId: 'rg-me' }, title: 'Numb', artist: 'Linkin Park', album: 'Meteora', albumId: 'rg-me', artistId: '', coverUrl: null, mark: 'none' }
  return { status: 'notFound' }
}

/** Main reads the file into these items, and starts list 1 from them with each line checked as `lineCheck` says. */
function spotifyList(items: ImportItem[] = ITEMS, lineCheck: (i: ImportItem) => ListCheck = check): MusicList {
  return musicList({ kind: 'file', source: 'spotify', name: 'Spotify import' }, items, lineCheck)
}

async function toFileStep() {
  fireEvent.click(screen.getByRole('button', { name: /Spotify/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByText('Get your Spotify file')
}

const dropFile = (name = 'my_spotify_data.zip') =>
  fireEvent.drop(screen.getByTestId('drop'), { dataTransfer: { files: [new File(['PK zip bytes'], name)] } })

const emitLines = (main: FakeMain, lines: MusicList['lines']) => act(() => main.emit('lists.lines', { id: 1, lines }))

describe('Import from another service', () => {
  it('reads the dropped Spotify file, hands it to main as a list, and shows what main found', async () => {
    const list = spotifyList()
    const main = fakeMain({ 'import.read': () => ({ source: 'spotify', items: ITEMS }), 'lists.start': () => list, 'lists.get': () => list })
    renderScreens('import')
    await toFileStep()
    dropFile()

    await screen.findByRole('tab', { name: 'Albums · 4' })
    expect(screen.getByRole('tab', { name: 'Liked songs · 1' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Playlists · 2' })).toBeTruthy()
    const [read] = main.payloads('import.read') as { source: string; name: string; bytes: Uint8Array }[]
    expect(read!.source).toBe('spotify')
    expect(read!.name).toBe('my_spotify_data.zip')
    expect(read!.bytes.byteLength).toBeGreaterThan(0)
    expect(main.payloads('lists.start')).toEqual([{ file: { source: 'spotify', items: ITEMS }, name: 'Spotify import' }])

    const ht = await screen.findByRole('checkbox', { name: 'Download “Hybrid Theory”' })
    expect((ht as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('checkbox', { name: 'Download “Reanimation”' }) as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText('Spotify said “Reanimation (Bonus Edition)” · Linkin Park')).toBeTruthy()
    const lp = screen.getByRole('checkbox', { name: 'Download “LP Underground XI”' }) as HTMLInputElement
    expect(lp.checked).toBe(false)
    expect(lp.disabled).toBe(true)
    expect(screen.getByText('3 found (1 with a slightly different name) · 1 not found · 1 already downloaded')).toBeTruthy()

    // What is on disk already is hidden until asked for.
    expect(screen.queryByText('One More Light')).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hide what I already have' }))
    expect(screen.getByText('One More Light')).toBeTruthy()
    expect((screen.getByRole('checkbox', { name: 'Download “One More Light”' }) as HTMLInputElement).disabled).toBe(true)

    fireEvent.click(screen.getByRole('tab', { name: 'Playlists · 2' }))
    expect(screen.getByRole('heading', { name: 'Gym' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Road trip' })).toBeTruthy()
    expect(screen.getAllByRole('checkbox', { name: 'Download “Numb”' }).every((c) => (c as HTMLInputElement).checked)).toBe(true)
  })

  it('says when the catalog is busy, and shows the waiting lines as main finds them', async () => {
    const list = spotifyList([HT, LP], ({ title }) => (title === 'Hybrid Theory' ? { status: 'waiting' } : { status: 'notFound' }))
    const main = fakeMain({ 'import.read': () => ({ source: 'spotify', items: [HT, LP] }), 'lists.start': () => list, 'lists.get': () => list })
    renderScreens('import')
    await toFileStep()
    dropFile()
    await screen.findByRole('tab', { name: 'Albums · 2' })

    emitLines(main, { [HT.key]: listLine({ status: 'waiting' }, { busySince: 1 }) })
    expect(screen.getByText('The music catalog is busy: 1 line waits and is asked again by itself.')).toBeTruthy()
    expect(screen.getByText('Catalog busy')).toBeTruthy()

    emitLines(main, { [HT.key]: listLine(check(HT)) })
    expect(screen.queryByText(/The music catalog is busy/)).toBeNull()
    expect((screen.getByRole('checkbox', { name: 'Download “Hybrid Theory”' }) as HTMLInputElement).checked).toBe(true)
  })

  it('hands the download to main and says how each line went as main tells it', async () => {
    const list = spotifyList()
    const main = fakeMain({
      'import.read': () => ({ source: 'spotify', items: ITEMS }),
      'lists.start': () => list,
      'lists.get': () => list,
      'lists.download': () => undefined,
      'lists.answer': () => undefined
    })
    renderScreens('import')
    await toFileStep()
    dropFile()
    const go = await screen.findByRole('button', { name: 'Download 3' })
    expect(screen.getByText('3 selected')).toBeTruthy()
    fireEvent.click(go)
    await waitFor(() => expect(main.payloads('lists.download')).toEqual([{ id: 1 }]))
    // Main sends each line to Auto itself, whatever screen is open.
    expect(main.payloads('grab.auto')).toHaveLength(0)

    emitLines(main, {
      [HT.key]: listLine(check(HT), { outcome: 'added', downloads: [{ id: 1, state: 'done' }] }),
      [RE.key]: listLine(check(RE), { outcome: 'noCopy' }),
      [NUMB.key]: listLine(check(NUMB), { outcome: 'needsYou', ask: { status: 'needsVpnConfirm', title: 'Numb' } })
    })
    expect(screen.getByText('Downloaded')).toBeTruthy()
    expect(screen.getByText('No copy found')).toBeTruthy()
    expect(screen.getByText(/1 added to Downloads/)).toBeTruthy()
    expect(screen.getByText('0 selected')).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: 'Liked songs · 1' }))
    expect(screen.getByText('Needs you')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
    await waitFor(() => expect(main.payloads('lists.answer')).toEqual([{ id: 1, key: NUMB.key, skip: true }]))
  })

  it('asks in the line before taking a copy whose format is only guessed', async () => {
    const list = spotifyList([HT])
    const main = fakeMain({
      'import.read': () => ({ source: 'spotify', items: [HT] }),
      'lists.start': () => list,
      'lists.get': () => list,
      'lists.answer': () => undefined
    })
    renderScreens('import')
    await toFileStep()
    dropFile()
    await screen.findByRole('button', { name: 'Download 1' })
    const unsure = { qualityLabel: '', sizeBytes: 97e6, trust: 'popular', trustPips: 2, codec: null, guessedCodec: null, guessedMusic: 'mp3_320', languages: null, languageGuess: null, site: 'S' } as const
    emitLines(main, { [HT.key]: listLine(check(HT), { outcome: 'needsYou', ask: { status: 'needsConfirm', title: 'Hybrid Theory', unsure, confirmed: null, more: 0 } }) })
    expect(screen.getByText('Probably MP3 320, not confirmed.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Take this copy' }))
    await waitFor(() => expect(main.payloads('lists.answer')).toEqual([{ id: 1, key: HT.key, format: 'best' }]))
  })

  it('offers to try again a line main could not check, and every missing line at once', async () => {
    const list = spotifyList([HT, LP], ({ title }) => (title === 'Hybrid Theory' ? { status: 'failed' } : { status: 'notFound' }))
    const main = fakeMain({
      'import.read': () => ({ source: 'spotify', items: [HT, LP] }),
      'lists.start': () => list,
      'lists.get': () => list,
      'lists.retry': () => undefined,
      'lists.retryAll': () => undefined
    })
    renderScreens('import')
    await toFileStep()
    dropFile()
    await screen.findByText('1 not found · 1 could not be checked')

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(main.payloads('lists.retry')).toEqual([{ id: 1, key: HT.key }]))
    fireEvent.click(screen.getByRole('button', { name: 'Try the failed ones again' }))
    fireEvent.click(screen.getByRole('button', { name: 'Try all the missing ones again' }))
    await waitFor(() => expect(main.payloads('lists.retryAll')).toEqual([{ id: 1, failedOnly: true }, { id: 1 }]))
  })

  it('searches a line the catalog does not know by hand in Music, and comes back with the pick as its match', async () => {
    const list = spotifyList([HT, LP])
    const picked = albumRow({ title: 'LP Underground XI' })
    const main = fakeMain({
      'import.read': () => ({ source: 'spotify', items: [HT, LP] }),
      'lists.start': () => list,
      'lists.get': () => list,
      'music.search': () => ({ query: 'Linkin Park LP Underground XI', needsArtistHint: false, lead: 'albums', songs: [], albums: [picked], artists: [] }),
      'lists.choose': () => undefined
    })
    renderScreens('import')
    await toFileStep()
    dropFile()
    fireEvent.click(await screen.findByRole('button', { name: 'Search by hand' }))

    await screen.findByRole('heading', { name: 'Pick the match for “LP Underground XI” by Linkin Park' })
    expect(screen.getByTestId('place').textContent).toBe('music|music')
    expect(main.payloads('music.search')).toEqual([{ query: 'Linkin Park LP Underground XI' }])
    fireEvent.click(await screen.findByRole('button', { name: 'Use this' }))

    await screen.findByRole('tab', { name: 'Albums · 2' })
    expect(screen.getByTestId('place').textContent).toBe('import|import')
    expect(main.payloads('lists.choose')).toEqual([
      {
        id: 1,
        key: LP.key,
        match: { status: 'found', target: { kind: 'album', albumId: picked.id }, title: picked.title, artist: picked.artist, album: null, albumId: picked.id, artistId: picked.artistId, coverUrl: picked.coverUrl, mark: picked.mark }
      }
    ])
  })

  it('keeps the checklist after a visit to a matched album', async () => {
    const list = spotifyList()
    const main = fakeMain({
      'import.read': () => ({ source: 'spotify', items: ITEMS }),
      'lists.start': () => list,
      'lists.get': () => list,
      'music.album': () => {
        throw new AppError('NETWORK', 'offline')
      }
    })
    renderScreens('import')
    await toFileStep()
    dropFile()
    fireEvent.click(within((await screen.findByText('Hybrid Theory')).closest('li')!).getByRole('button', { name: 'See the match' }))
    await waitFor(() => expect(screen.getByTestId('place').textContent).toBe('album|music'))
    fireEvent.click(await screen.findByRole('button', { name: 'Back to the import list' }))
    expect(((await screen.findByRole('checkbox', { name: 'Download “Hybrid Theory”' })) as HTMLInputElement).checked).toBe(true)
    expect(main.payloads('lists.start')).toHaveLength(1)
  })

  it('says so when main forgot the list', async () => {
    const list = spotifyList()
    const main = fakeMain({ 'import.read': () => ({ source: 'spotify', items: ITEMS }), 'lists.start': () => list, 'lists.get': () => list })
    renderScreens('import')
    await toFileStep()
    dropFile()
    await screen.findByRole('tab', { name: 'Albums · 4' })
    act(() => main.emit('lists.removed', { id: 1 }))
    expect(screen.getByText('This list is no longer here. Read the file again to see it.')).toBeTruthy()
  })

  it("words main's reason for refusing a file", async () => {
    const list = spotifyList([HT])
    fakeMain({
      'import.read': ({ name }) => {
        if (name.endsWith('.json')) throw new AppError('INVALID_REQUEST', 'notSpotify')
        return { source: 'spotify', items: [HT] }
      },
      'lists.start': () => list,
      'lists.get': () => list
    })
    renderScreens('import')
    await toFileStep()
    dropFile('Playlist1.json')
    expect((await screen.findByRole('alert')).textContent).toBe('This file is not a Spotify export babidiboo can read. Drop the zip Spotify sent you, as it came.')

    dropFile()
    expect(await screen.findByRole('checkbox', { name: 'Download “Hybrid Theory”' })).toBeTruthy()
  })

  it('reads a CSV file from any other service through the file picker', async () => {
    const list = musicList({ kind: 'file', source: 'csv', name: 'Other service import' }, [HT], check)
    const main = fakeMain({ 'import.read': () => ({ source: 'csv', items: [HT] }), 'lists.start': () => list, 'lists.get': () => list })
    renderScreens('import')
    fireEvent.click(screen.getByRole('button', { name: /Any other service/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    fireEvent.change(await screen.findByTestId('file-input'), { target: { files: [new File(['Artist,Title\nLinkin Park,Hybrid Theory'], 'library.csv')] } })
    await screen.findByRole('tab', { name: 'Albums · 1' })
    expect((main.payloads('import.read')[0] as { source: string }).source).toBe('csv')
  })
})
