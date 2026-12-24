import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AppError } from '@shared/errors'
import type { SongView } from '@shared/types'
import { ID, albumView, gate, mountMusic, songView } from './testing'

const start = { screen: 'song', params: { id: ID.song } } as const
const queued = () => ({ status: 'queued' as const, title: 'Numb', downloadIds: [1] })

describe('song page', () => {
  it('shows the facts and the albums strip, with original and downloaded marked; the strip opens albums', async () => {
    mountMusic({ 'music.song': () => songView({ mark: 'partly' }), 'music.album': () => albumView() }, start)
    await screen.findByRole('heading', { name: /Numb/ })
    expect(screen.getByText('3:07 · first released 2003-03-24 · 2.62 M plays')).toBeTruthy()
    expect(screen.getByText('Partly downloaded')).toBeTruthy()
    expect(screen.getByText('Album · 2003 · original')).toBeTruthy()
    expect(screen.getByText('Single · 2003')).toBeTruthy()
    expect(screen.getAllByText('Downloaded')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Open Meteora' }))
    await screen.findByRole('button', { name: 'Download album' })
  })

  it('on several albums, Download asks which album and one click on a cover starts right away', async () => {
    const { babi } = mountMusic({ 'music.song': () => songView(), 'grab.auto': queued }, start)
    fireEvent.click(await screen.findByRole('button', { name: 'Download' }))

    const box = await screen.findByRole('dialog', { name: 'Which album should “Numb” come from?' })
    expect(within(box).getByText('Album · 2003 · original')).toBeTruthy()
    expect(within(box).getByText('Downloaded')).toBeTruthy()
    expect(babi.to('grab.auto')).toHaveLength(0)

    fireEvent.click(within(box).getByRole('button', { name: /^Numb/ }))
    await screen.findByText('Added “Numb”, best copy.')
    expect(babi.to('grab.auto')).toEqual([{ target: { kind: 'song', recordingId: ID.song, albumId: ID.album2 } }])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('Cancel, Escape and a click outside close the box without doing anything', async () => {
    const { babi } = mountMusic({ 'music.song': () => songView(), 'grab.auto': queued }, start)
    const open = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Download' }))
      return screen.findByRole('dialog')
    }

    const first = await open()
    fireEvent.click(within(first).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    await open()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()

    const third = await open()
    fireEvent.mouseDown(third.parentElement!)
    expect(screen.queryByRole('dialog')).toBeNull()

    expect(babi.to('grab.auto')).toHaveLength(0)
  })

  it('a click inside the box does not close it', async () => {
    mountMusic({ 'music.song': () => songView() }, start)
    fireEvent.click(await screen.findByRole('button', { name: 'Download' }))
    const box = await screen.findByRole('dialog')
    fireEvent.mouseDown(within(box).getByText('Click one. The song is filed under that album.'))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('a song on one album skips the box', async () => {
    const one = songView().albums.slice(0, 1)
    const { babi } = mountMusic({ 'music.song': () => songView({ albums: one }), 'grab.auto': queued }, start)
    fireEvent.click(await screen.findByRole('button', { name: 'Download' }))
    await screen.findByText('Added “Numb”, best copy.')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(babi.to('grab.auto')).toEqual([{ target: { kind: 'song', recordingId: ID.song, albumId: ID.album } }])
  })

  it('Interactive on several albums picks the album, then opens the copies list for it', async () => {
    mountMusic({ 'music.song': () => songView() }, start)
    fireEvent.click(await screen.findByRole('button', { name: 'Interactive' }))
    const box = await screen.findByRole('dialog')
    fireEvent.click(within(box).getByRole('button', { name: /^Meteora/ }))

    const there = await screen.findByTestId('elsewhere')
    expect(there.dataset.screen).toBe('interactive')
    expect(JSON.parse(there.dataset.params!)).toMatchObject({
      target: JSON.stringify({ kind: 'song', recordingId: ID.song, albumId: ID.album }),
      title: 'Numb',
      from: 'song'
    })
  })

  it('already downloaded: Auto asks first, and Yes sends the choice', async () => {
    const answers: Array<string | undefined> = []
    const { babi } = mountMusic(
      {
        'music.song': () => songView({ albums: songView().albums.slice(0, 1), mark: 'downloaded' }),
        'grab.auto': (req) => {
          answers.push(req.choice)
          return req.choice ? queued() : { status: 'needsChoice', title: 'Numb', prompt: { kind: 'again' } }
        }
      },
      start
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Download' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, get it again' }))
    await screen.findByText('Added “Numb”, best copy.')
    expect(answers).toEqual([undefined, 'again'])
    expect(babi.to('grab.auto').at(-1)).toEqual({
      target: { kind: 'song', recordingId: ID.song, albumId: ID.album },
      choice: 'again'
    })
  })

  it('cannot download a song with no known album', async () => {
    mountMusic({ 'music.song': () => songView({ albums: [] }) }, start)
    const button = await screen.findByRole('button', { name: 'Download' })
    expect((button as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/not on any album I know/)).toBeTruthy()
  })

  it('shows a failed Auto in plain words instead of a raw error', async () => {
    mountMusic(
      {
        'music.song': () => songView({ albums: songView().albums.slice(0, 1) }),
        'grab.auto': () => {
          throw new AppError('SERVICE_BUSY', 'x')
        }
      },
      start
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Download' }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('busy'))
  })

  it('while MusicBrainz is busy, says it is retrying instead of showing an error, then loads', async () => {
    const answer = gate<SongView>()
    const { babi } = mountMusic({ 'music.song': () => answer.promise }, start)
    await screen.findByText('Loading…')
    babi.emit('music.busy', { busy: true })
    expect(screen.getByRole('status').textContent).toBe('MusicBrainz is busy, retrying…')
    expect(screen.queryByRole('alert')).toBeNull()
    babi.emit('music.busy', { busy: false })
    expect(screen.getByRole('status').textContent).toBe('Loading…')
    answer.resolve(songView())
    await screen.findByRole('heading', { name: /Numb/ })
  })

  it('a load dropped for a newer page shows no error', async () => {
    mountMusic({ 'music.song': () => Promise.reject(new AppError('CANCELLED', 'left')) }, start)
    await screen.findByText('Loading…')
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows the song as soon as its recording is known, and lets it download once every album is in', async () => {
    const answer = gate<SongView>()
    const { babi } = mountMusic({ 'music.song': () => answer.promise }, start)
    await screen.findByText('Loading…')
    const whole = songView()
    babi.emit('music.songProgress', { id: 'some-other-song', song: { ...whole, title: 'Faint' } })
    expect(screen.queryByRole('heading', { name: /Faint/ })).toBeNull()
    babi.emit('music.songProgress', { id: ID.song, song: { ...whole, listens: 0, albums: whole.albums.slice(0, 1) } })
    await screen.findByRole('heading', { name: /Numb/ })
    expect(screen.getByRole('status').textContent).toBe('Looking for the other albums this song is on…')
    expect(screen.getByRole('button', { name: 'Download' })).toHaveProperty('disabled', true)

    answer.resolve(whole)
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    expect(screen.getByText('3:07 · first released 2003-03-24 · 2.62 M plays')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Download' })).toHaveProperty('disabled', false)
  })
})
