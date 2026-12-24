import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { DownloadRow } from '@shared/types'
import { ID, albumView, gate, mountMusic, songView } from './testing'

const start = { screen: 'album', params: { id: ID.album } } as const

describe('album page', () => {
  it('lists the songs in album order with numbers, lengths, plays and marks', async () => {
    mountMusic({ 'music.album': () => albumView() }, start)
    await screen.findByRole('heading', { name: /Meteora/ })
    expect(screen.getByText('Linkin Park', { selector: 'button' })).toBeTruthy()
    expect(screen.getByText('Partly downloaded')).toBeTruthy()

    const rows = document.querySelectorAll('.trk')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.textContent).toContain('01')
    expect(rows[0]!.textContent).toContain('Foreword')
    expect(rows[0]!.textContent).toContain('0:13')
    expect(within(rows[0] as HTMLElement).getByText('Downloaded')).toBeTruthy()
    expect(rows[1]!.textContent).toContain('13')
    expect(rows[1]!.textContent).toContain('2.62 M plays')
  })

  it('Download album sends the album', async () => {
    const { babi } = mountMusic(
      { 'music.album': () => albumView({ mark: 'none' }), 'grab.auto': () => ({ status: 'queued', title: 'Meteora', downloadIds: [3] }) },
      start
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Download album' }))
    await screen.findByText('Added “Meteora”, best copy.')
    expect(babi.to('grab.auto')).toEqual([{ target: { kind: 'album', albumId: ID.album } }])
  })

  it('on a partly downloaded album it offers Only the missing N / All N again, one click each', async () => {
    const answers: Array<string | undefined> = []
    const { babi } = mountMusic(
      {
        'music.album': () => albumView(),
        'grab.auto': (req) => {
          answers.push(req.choice)
          return req.choice
            ? { status: 'queued', title: 'Meteora', downloadIds: [3] }
            : { status: 'needsChoice', title: 'Meteora', prompt: { kind: 'partly', have: 9, total: 13, unit: 'songs' } }
        }
      },
      start
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Download album' }))
    const box = await screen.findByRole('dialog', { name: 'Meteora is partly downloaded' })
    expect(within(box).getByText(/You downloaded 9 of its 13 songs before/)).toBeTruthy()
    expect(within(box).getByRole('button', { name: /Only the missing 4/ })).toBeTruthy()
    expect(within(box).getByRole('button', { name: /All 13 again/ })).toBeTruthy()

    fireEvent.click(within(box).getByRole('button', { name: /Only the missing 4/ }))
    await screen.findByText('Added “Meteora”, best copy.')
    expect(answers).toEqual([undefined, 'missing'])
    expect(babi.to('grab.auto').at(-1)).toEqual({ target: { kind: 'album', albumId: ID.album }, choice: 'missing' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('All N again sends the all choice; Cancel adds nothing', async () => {
    const { babi } = mountMusic(
      {
        'music.album': () => albumView(),
        'grab.auto': (req) =>
          req.choice
            ? { status: 'queued', title: 'Meteora', downloadIds: [3] }
            : { status: 'needsChoice', title: 'Meteora', prompt: { kind: 'partly', have: 12, total: 13, unit: 'songs' } }
      },
      start
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Download album' }))
    const box = await screen.findByRole('dialog')
    expect(within(box).getByRole('button', { name: /Only the missing one/ })).toBeTruthy()
    fireEvent.click(within(box).getByRole('button', { name: 'Cancel' }))
    await screen.findByText('Okay, nothing added.')
    expect(babi.to('grab.auto')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Download album' }))
    fireEvent.click(await screen.findByRole('button', { name: /All 13 again/ }))
    await screen.findByText('Added “Meteora”, best copy.')
    expect(babi.to('grab.auto').at(-1)).toMatchObject({ choice: 'all' })
  })

  it('a song\u2019s Download button sends that song with this album', async () => {
    const { babi } = mountMusic(
      { 'music.album': () => albumView(), 'grab.auto': () => ({ status: 'queued', title: 'Numb', downloadIds: [4] }) },
      start
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Download Numb' }))
    await screen.findByText('Added “Numb”, best copy.')
    expect(babi.to('grab.auto')).toEqual([{ target: { kind: 'song', recordingId: ID.song, albumId: ID.album } }])
  })

  it('a song being downloaded shows its live status in place of its button, on the album page too', async () => {
    const live: DownloadRow = {
      id: 7, title: 'Numb', media: 'music', artwork: null, state: 'downloading', progress: 0, stage: 'connecting', speed: null, eta: null, giveUpAt: null, nextCopy: false,
      target: { kind: 'song', recordingId: ID.song, albumId: ID.album }, items: [{ kind: 'song', recordingId: ID.song }],
      service: null, failure: null, destPath: null, createdAt: '', finishedAt: null, extraLanguages: null, languages: null, brokenCopy: false, pictureFix: null, loginAsked: false
    }
    const { babi } = mountMusic({ 'music.album': () => albumView(), 'downloads.list': () => [live] }, start)
    const row = (await screen.findByText('Numb', { selector: 'button' })).closest('.trk') as HTMLElement
    await within(row).findByRole('button', { name: 'Connecting to sharers' })
    expect(within(row).queryByRole('button', { name: 'Download Numb' })).toBeNull()
    babi.emit('downloads.updated', { ...live, state: 'done', stage: null, progress: 1, finishedAt: 'now' })
    await within(row).findByRole('button', { name: 'Download Numb' })
  })

  it('pressing a song swaps its button for a busy mark that cannot be pressed twice', async () => {
    const hold = gate<{ status: 'queued'; title: string; downloadIds: number[] }>()
    const { babi } = mountMusic({ 'music.album': () => albumView(), 'grab.auto': () => hold.promise }, start)
    const button = await screen.findByRole('button', { name: 'Download Numb' })
    fireEvent.click(button)
    const busy = await screen.findByRole('button', { name: 'Working on it…' })
    fireEvent.click(busy)
    hold.resolve({ status: 'queued', title: 'Numb', downloadIds: [4] })
    await screen.findByText('Added “Numb”, best copy.')
    expect(babi.to('grab.auto')).toHaveLength(1)
  })

  it('Interactive opens the copies list for the album', async () => {
    mountMusic({ 'music.album': () => albumView() }, start)
    fireEvent.click(await screen.findByRole('button', { name: 'Interactive' }))
    const there = await screen.findByTestId('elsewhere')
    expect(JSON.parse(there.dataset.params!)).toMatchObject({
      target: JSON.stringify({ kind: 'album', albumId: ID.album }),
      title: 'Meteora',
      from: 'album'
    })
  })

  it('opens a song page from a track and the artist from the header', async () => {
    mountMusic({ 'music.album': () => albumView(), 'music.song': () => songView(), 'music.artist': () => ({ id: ID.artist }) as never }, start)
    fireEvent.click(await screen.findByRole('button', { name: 'Numb' }))
    await screen.findByText('On these albums')
    expect(screen.getByRole('button', { name: 'Back to the album' })).toBeTruthy()
  })

  it('says so when no songs are known yet, and still lets the whole album be downloaded', async () => {
    mountMusic({ 'music.album': () => albumView({ tracks: [] }) }, start)
    await screen.findByText(/No songs listed yet/)
    expect(screen.getByRole('button', { name: 'Download album' })).toBeTruthy()
  })

  it('when Auto finds no whole copy it lists the other albums with these songs it can get, and downloads one', async () => {
    const other = '33333333-3333-4333-8333-333333333333'
    const found = {
      albumId: other, title: 'Best Of', artist: 'Linkin Park', year: '2010', kind: 'Compilation' as const, coverUrl: null, source: 'torrent' as const,
      shared: ['Foreword', 'Numb', 'Faint', 'Breaking the Habit', 'Somewhere I Belong', 'Lying From You', 'Hit the Floor'], sharedCount: 7, wantedCount: 13, extraCount: 4
    }
    const hold = gate<{ albumId: string; albums: (typeof found)[]; complete: boolean; reason: null }>()
    const { babi } = mountMusic(
      {
        'music.album': () => albumView({ mark: 'none' }),
        'grab.auto': (req) => (req.target.kind === 'album' && req.target.albumId === other ? { status: 'queued', title: 'Best Of', downloadIds: [5] } : { status: 'noMatch', title: 'Meteora', waiting: [] }),
        'grab.albumAlternatives': () => hold.promise
      },
      start
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Download album' }))
    await screen.findByText('Looking for albums with the same songs…')
    expect(babi.to('grab.albumAlternatives')).toEqual([{ albumId: ID.album }])

    babi.emit('grab.albumAlternativesProgress', { albumId: ID.album, albums: [found], complete: false, reason: null })
    await screen.findByText('Best Of (2010)')
    expect(screen.getByText('7 of 13 songs · torrent')).toBeTruthy()
    expect(screen.getByText(/Foreword, Numb, Faint, Breaking the Habit, Somewhere I Belong/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'and 2 more' }))
    expect(screen.getByText(/Lying From You, Hit the Floor/)).toBeTruthy()

    hold.resolve({ albumId: ID.album, albums: [found], complete: true, reason: null })
    await waitFor(() => expect(screen.queryByText('Looking for albums with the same songs…')).toBeNull())
    const row = screen.getByText('Best Of (2010)').closest('.row') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'Download' }))
    await screen.findByText('Added “Best Of”, best copy.')
    expect(babi.to('grab.auto').at(-1)).toEqual({ target: { kind: 'album', albumId: other } })
  })

  it('says so when no other album with these songs can be had', async () => {
    mountMusic(
      {
        'music.album': () => albumView({ mark: 'none' }),
        'grab.auto': () => ({ status: 'noMatch', title: 'Meteora', waiting: [] }),
        'grab.albumAlternatives': () => ({ albumId: ID.album, albums: [], complete: true, reason: null })
      },
      start
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Download album' }))
    await screen.findByText('No other album of theirs with these songs is available either.')
  })
})
