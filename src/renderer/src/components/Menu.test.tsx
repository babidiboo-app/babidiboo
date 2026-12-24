import { useState } from 'react'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AppError } from '@shared/errors'
import type { AutoLanguages, DownloadRow, GrabOutcome, GrabTarget } from '@shared/types'
import { useNav } from '../app/nav'
import { sayLocally } from '../lib/localNotes'
import { ID, albumView } from '../screens/music/testing'
import { fakeMain, movieHit, renderScreens } from '../test/harness'
import { Menu } from './Menu'
import { MessageBar } from './MessageBar'

const row = (over: Partial<DownloadRow> = {}): DownloadRow => ({
  id: 1, title: 'Dune: Part Two', media: 'movie', artwork: null, state: 'downloading', progress: 0.42, stage: 'downloading', speed: null, eta: null, giveUpAt: null, nextCopy: false,
  target: { kind: 'movie', tmdbId: 2 }, items: [{ kind: 'movie', tmdbId: 2 }], service: null, failure: null, destPath: null,
  createdAt: '', finishedAt: null, extraLanguages: null, languages: null, brokenCopy: false, pictureFix: null, loginAsked: false, ...over
})

const beside = (
  <>
    <Menu />
    <MessageBar visible onHide={() => undefined} />
  </>
)

const downloadsEntry = () => within(screen.getByRole('navigation', { name: /menu/i })).getAllByRole('button')[4]!
const stamp = () => downloadsEntry().querySelector('.count')

describe('the count beside Downloads in the menu', () => {
  it('is hidden when nothing is running or waiting: done, failed and paused rows do not count', async () => {
    const main = fakeMain({
      'downloads.list': () => [row({ id: 1, state: 'done' }), row({ id: 2, state: 'failed' }), row({ id: 3, state: 'paused' })]
    })
    renderScreens('downloads', 'en', beside)
    await screen.findAllByText('Dune: Part Two')
    expect(main.calls.some((c) => c.method === 'downloads.list')).toBe(true)
    expect(stamp()).toBeNull()
    expect(downloadsEntry().getAttribute('aria-label')).toBeNull()
  })

  it('counts only the rows waiting in line or downloading, at any stage up to moving to the library', async () => {
    fakeMain({
      'downloads.list': () => [
        row({ id: 1, state: 'waiting', stage: null }),
        row({ id: 2, stage: 'searching' }),
        row({ id: 3, stage: 'moving', progress: 1 }),
        row({ id: 4, state: 'paused' }),
        row({ id: 5, state: 'done' }),
        row({ id: 6, state: 'failed' })
      ]
    })
    renderScreens('movies', 'en', beside)
    await waitFor(() => expect(stamp()?.textContent).toBe('3'))
    expect(screen.getByRole('button', { name: 'Downloads, 3 active' })).toBe(downloadsEntry())
    // the first list sets the number without the pop
    expect(stamp()!.classList.contains('pop-in')).toBe(false)
  })

  it('follows the download events live, pops when it goes up, and hides again at 0', async () => {
    const main = fakeMain({ 'downloads.list': () => [] })
    // On the Downloads tab the first list shows as its empty message: a row that comes after it is a new one.
    renderScreens('downloads', 'en', beside)
    await screen.findByText('Nothing here yet. Go find something good!')
    expect(stamp()).toBeNull()

    act(() => main.emit('downloads.updated', row({ id: 1, state: 'waiting', stage: null })))
    await waitFor(() => expect(stamp()?.textContent).toBe('1'))
    // The stamp pops in a moment after the number changes.
    await waitFor(() => expect(stamp()!.classList.contains('pop-in')).toBe(true))
    expect(screen.getByRole('button', { name: 'Downloads, 1 active' })).toBeTruthy()

    act(() => main.emit('downloads.updated', row({ id: 2 })))
    await waitFor(() => expect(stamp()?.textContent).toBe('2'))

    act(() => main.emit('downloads.updated', row({ id: 1, state: 'paused' })))
    await waitFor(() => expect(stamp()?.textContent).toBe('1'))
    act(() => main.emit('downloads.updated', row({ id: 2, state: 'done', stage: null, progress: 1 })))
    await waitFor(() => expect(stamp()).toBeNull())

    act(() => main.emit('downloads.updated', row({ id: 1, state: 'downloading' })))
    await waitFor(() => expect(stamp()?.textContent).toBe('1'))
    act(() => main.emit('downloads.removed', { id: 1 }))
    await waitFor(() => expect(stamp()).toBeNull())
  })
})

describe('Auto keeps going after the person leaves the screen', () => {
  const part2 = movieHit({ tmdbId: 2, title: 'Dune: Part Two', year: '2024', tagline: '' })
  const AUTO = 'Auto: download the best copy'

  /** Presses Auto on Dune and leaves for Music while main searches. Later grab.auto calls (answers) get `then`, in turn. */
  async function pressAutoThenLeave(...then: GrabOutcome[]) {
    let answer: (o: GrabOutcome) => void = () => undefined
    let calls = 0
    const main = fakeMain({
      'movies.search': () => [part2],
      'downloads.list': () => [],
      'grab.auto': () =>
        calls++ === 0 ? new Promise<GrabOutcome>((resolve) => (answer = resolve)) : (then.shift() ?? { status: 'queued', title: 'Dune: Part Two', downloadIds: [2] })
    })
    renderScreens('movies', 'en', beside)
    fireEvent.change(screen.getByRole('combobox', { name: 'Search for a movie' }), { target: { value: 'dune' } })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    const card = await screen.findByRole('article')
    fireEvent.click(await within(card).findByRole('button', { name: AUTO }))
    await waitFor(() => expect(main.payloads('grab.auto')).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: /^Music/ }))
    await waitFor(() => expect(screen.getByTestId('place').textContent).toBe('music|music'))
    return { main, answer: (o: GrabOutcome) => answer(o) }
  }
  const bar = () => document.getElementById('say')!

  it('the row lands while on Music, the count goes up, and Movies shows its live status on the way back', async () => {
    const { main, answer } = await pressAutoThenLeave()
    expect(stamp()).toBeNull()

    // Coming back while main is still searching: the button is still busy, not a fresh Auto.
    fireEvent.click(screen.getByRole('button', { name: /^Movies/ }))
    let card = await screen.findByRole('article')
    expect(within(card).queryByRole('button', { name: AUTO })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^Music/ }))
    await waitFor(() => expect(screen.getByTestId('place').textContent).toBe('music|music'))

    await act(async () => {
      answer({ status: 'queued', title: 'Dune: Part Two', downloadIds: [1] })
      main.emit('downloads.updated', row({ id: 1, state: 'waiting', stage: null, progress: 0 }))
    })
    await waitFor(() => expect(stamp()?.textContent).toBe('1'))
    expect(stamp()!.classList.contains('pop-in')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: /^Movies/ }))
    card = await screen.findByRole('article')
    await within(card).findByText('Waiting in line')
    expect(within(card).queryByRole('button', { name: AUTO })).toBeNull()
    // The bar says it was added, wherever the person is.
    expect(within(bar()).getByText('Added “Dune: Part Two”, best copy.')).toBeTruthy()
    fireEvent.click(within(bar()).getByRole('button', { name: 'See Downloads' }))
    await waitFor(() => expect(screen.getByTestId('place').textContent).toBe('downloads|downloads'))
  })

  it('no good match is said in the message bar with the title, and Interactive opens from there', async () => {
    const { answer } = await pressAutoThenLeave()
    await act(async () => answer({ status: 'noMatch', title: 'Dune: Part Two', waiting: [] }))
    await within(bar()).findByText('No good match for “Dune: Part Two”, try Interactive.')
    expect(stamp()).toBeNull()
    fireEvent.click(within(bar()).getByRole('button', { name: 'Interactive' }))
    await waitFor(() => expect(screen.getByTestId('place').textContent).toMatch(/^interactive\|/))
  })

  it('a question Auto had to ask waits in the bar, and "Answer now" asks it and finishes the download', async () => {
    const { main, answer } = await pressAutoThenLeave({ status: 'queued', title: 'Dune: Part Two', downloadIds: [2] })
    await act(async () => answer({ status: 'needsVpnConfirm', title: 'Dune: Part Two' }))
    await within(bar()).findByText('“Dune: Part Two” needs an answer from you before it can download.')
    // Still on Music: nothing opens over it until the person asks.
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByTestId('place').textContent).toBe('music|music')

    fireEvent.click(within(bar()).getByRole('button', { name: 'Answer now' }))
    const vpn = await screen.findByRole('dialog')
    fireEvent.click(within(vpn).getByRole('button', { name: 'Continue anyway' }))
    await waitFor(() => expect(main.payloads('grab.auto')).toHaveLength(2))
    expect(main.payloads('grab.auto')[1]).toEqual({ target: { kind: 'movie', tmdbId: 2 }, vpnAccepted: true })
    await within(bar()).findByText('Added “Dune: Part Two”, best copy.')
  })

  it('a question about what to download again is answered from the bar with the same request plus the answer', async () => {
    const { main, answer } = await pressAutoThenLeave()
    await act(async () =>
      answer({ status: 'needsChoice', title: 'Dune: Part Two', prompt: { kind: 'partly', have: 1, total: 3, unit: 'episodes' } } as GrabOutcome)
    )
    fireEvent.click(await within(bar()).findByRole('button', { name: 'Answer now' }))
    fireEvent.click(await screen.findByRole('button', { name: /Only the missing 2/ }))
    await waitFor(() => expect(main.payloads('grab.auto')).toHaveLength(2))
    expect(main.payloads('grab.auto')[1]).toEqual({ target: { kind: 'movie', tmdbId: 2 }, choice: 'missing' })
  })

  it('a failure after leaving is said in the bar', async () => {
    let fail: (e: Error) => void = () => undefined
    const main = fakeMain({
      'movies.search': () => [part2],
      'grab.auto': () => new Promise<GrabOutcome>((_, reject) => (fail = reject))
    })
    renderScreens('movies', 'en', beside)
    fireEvent.change(screen.getByRole('combobox', { name: 'Search for a movie' }), { target: { value: 'dune' } })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    fireEvent.click(await within(await screen.findByRole('article')).findByRole('button', { name: AUTO }))
    await waitFor(() => expect(main.payloads('grab.auto')).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: /^Music/ }))
    await waitFor(() => expect(screen.getByTestId('place').textContent).toBe('music|music'))
    await act(async () => fail(new AppError('NETWORK', 'offline')))
    await within(bar()).findByText(/^A download you asked for was not added: /)
  })

  it('Auto still runs again when a site’s check passes after the screen was left', async () => {
    let calls = 0
    const main = fakeMain({
      'movies.search': () => [part2],
      'grab.auto': (): GrabOutcome =>
        calls++ === 0 ? { status: 'noMatch', title: 'Dune: Part Two', waiting: ['1337x'] } : { status: 'queued', title: 'Dune: Part Two', downloadIds: [3] }
    })
    renderScreens('movies', 'en', beside)
    fireEvent.change(screen.getByRole('combobox', { name: 'Search for a movie' }), { target: { value: 'dune' } })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    fireEvent.click(await within(await screen.findByRole('article')).findByRole('button', { name: AUTO }))
    await screen.findByText(/^No good match yet\. 1337x is waiting/)
    fireEvent.click(screen.getByRole('button', { name: /^Music/ }))
    await waitFor(() => expect(screen.getByTestId('place').textContent).toBe('music|music'))

    await act(async () => main.emit('cloudflare.check', { site: '1337x', state: 'passed' }))
    await waitFor(() => expect(main.payloads('grab.auto')).toHaveLength(2))
    await within(bar()).findByText('Added “Dune: Part Two”, best copy.')
  })

  const part1 = movieHit({ tmdbId: 1, title: 'Dune', year: '2021', tagline: '' })
  const titleOf = (target: GrabTarget) => ('tmdbId' in target && target.tmdbId === 1 ? 'Dune' : 'Dune: Part Two')
  const searchDune = async () => {
    fireEvent.change(screen.getByRole('combobox', { name: 'Search for a movie' }), { target: { value: 'dune' } })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    await screen.findAllByRole('article')
  }
  const autoOn = async (title: string) => {
    const card = (await screen.findAllByRole('article')).find((a) => within(a).queryByRole('heading', { name: new RegExp(`^${title}`) }))!
    fireEvent.click(await within(card).findByRole('button', { name: AUTO }))
  }
  const leave = async () => {
    fireEvent.click(screen.getByRole('button', { name: /^Music/ }))
    await waitFor(() => expect(screen.getByTestId('place').textContent).toBe('music|music'))
  }

  it('two screens left waiting for different sites each run Auto again when their own site passes', async () => {
    let calls = 0
    const main = fakeMain({
      'movies.search': () => [part1, part2],
      'grab.auto': ({ target }): GrabOutcome =>
        calls++ < 2
          ? { status: 'noMatch', title: titleOf(target), waiting: [titleOf(target) === 'Dune' ? '1337x' : 'eztv'] }
          : { status: 'queued', title: titleOf(target), downloadIds: [calls] }
    })
    renderScreens('movies', 'en', beside)
    await searchDune()
    await autoOn('Dune')
    await screen.findByText(/^No good match yet\. 1337x is waiting/)
    await leave()
    fireEvent.click(screen.getByRole('button', { name: /^Movies/ }))
    await autoOn('Dune: Part Two')
    await screen.findByText(/^No good match yet\. eztv is waiting/)
    await leave()

    await act(async () => main.emit('cloudflare.check', { site: '1337x', state: 'passed' }))
    await waitFor(() => expect(main.payloads('grab.auto')).toHaveLength(3))
    expect(main.payloads('grab.auto')[2]).toEqual({ target: { kind: 'movie', tmdbId: 1 } })
    await within(bar()).findByText('Added “Dune”, best copy.')
    // Dune's run again did not drop Part Two's: its site passing still runs it.
    await act(async () => main.emit('cloudflare.check', { site: 'eztv', state: 'passed' }))
    await waitFor(() => expect(main.payloads('grab.auto')).toHaveLength(4))
    expect(main.payloads('grab.auto')[3]).toEqual({ target: { kind: 'movie', tmdbId: 2 } })
    await within(bar()).findByText('Added “Dune: Part Two”, best copy.')
  })

  it('two Auto runs still going after the screen closed both say their answer, the older one too', async () => {
    const languagesFor: ((info: AutoLanguages) => void)[] = []
    const answers = new Map<number, (o: GrabOutcome) => void>()
    const main = fakeMain({
      'movies.search': () => [part1, part2],
      'grab.languages': () => new Promise<AutoLanguages>((resolve) => languagesFor.push(resolve)),
      'grab.auto': ({ target }) => new Promise<GrabOutcome>((resolve) => answers.set('tmdbId' in target ? target.tmdbId : 0, resolve))
    })
    renderScreens('movies', 'en', beside)
    await searchDune()
    await autoOn('Dune')
    await autoOn('Dune: Part Two')
    await waitFor(() => expect(main.payloads('grab.languages')).toHaveLength(2))
    await leave()

    const info: AutoLanguages = { ask: false, title: '', originalLanguage: null, mine: { audio: [{ lang: 'en', need: 'must' }], playsFirst: 'en', subtitles: [] }, previous: null }
    await act(async () => languagesFor.forEach((resolve) => resolve(info)))
    await waitFor(() => expect(answers.size).toBe(2))
    // The newer run answers first; the older one's answer is still said when it lands.
    await act(async () => answers.get(2)!({ status: 'queued', title: 'Dune: Part Two', downloadIds: [2] }))
    await within(bar()).findByText('Added “Dune: Part Two”, best copy.')
    await act(async () => answers.get(1)!({ status: 'queued', title: 'Dune', downloadIds: [1] }))
    await within(bar()).findByText('Added “Dune”, best copy.')
  })

  it('a pass from before the run does not start a handed-over rerun: only a new one does', async () => {
    let calls = 0
    const main = fakeMain({
      'movies.search': () => [part2],
      'grab.auto': (): GrabOutcome =>
        calls++ === 0 ? { status: 'noMatch', title: 'Dune: Part Two', waiting: ['1337x'] } : { status: 'queued', title: 'Dune: Part Two', downloadIds: [3] }
    })
    renderScreens('movies', 'en', beside)
    // An earlier search's check passed long ago: the app-wide scope heard it.
    await act(async () => main.emit('cloudflare.check', { site: '1337x', state: 'passed' }))
    await searchDune()
    await autoOn('Dune: Part Two')
    await screen.findByText(/^No good match yet\. 1337x is waiting/)
    await leave()
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(main.payloads('grab.auto')).toHaveLength(1)

    await act(async () => main.emit('cloudflare.check', { site: '1337x', state: 'passed' }))
    await waitFor(() => expect(main.payloads('grab.auto')).toHaveLength(2))
  })

  it('a song left waiting for a check on an album page runs again from the background when it passes', async () => {
    function ToAlbum() {
      const nav = useNav()
      return <button onClick={() => nav.go('album', { id: ID.album })}>open album</button>
    }
    let answer: (o: GrabOutcome) => void = () => undefined
    let calls = 0
    const main = fakeMain({
      'music.album': () => albumView(),
      'music.similarArtists': () => [],
      'music.albumsLike': ({ artistId }) => ({ artistId, albums: [], complete: true }),
      'grab.auto': () =>
        calls++ === 0 ? new Promise<GrabOutcome>((resolve) => (answer = resolve)) : { status: 'queued', title: 'Numb', downloadIds: [4] }
    })
    renderScreens('music', 'en', (
      <>
        {beside}
        <ToAlbum />
      </>
    ))
    fireEvent.click(screen.getByRole('button', { name: 'open album' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Download Numb' }))
    await waitFor(() => expect(main.payloads('grab.auto')).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: /^Movies/ }))
    await waitFor(() => expect(screen.getByTestId('place').textContent).toBe('movies|movies'))

    await act(async () => answer({ status: 'noMatch', title: 'Numb', waiting: ['1337x'] }))
    await within(bar()).findByText(/^No good match for “Numb” yet\. 1337x is waiting/)
    await act(async () => main.emit('cloudflare.check', { site: '1337x', state: 'passed' }))
    await waitFor(() => expect(main.payloads('grab.auto')).toHaveLength(2))
    expect(main.payloads('grab.auto')[1]).toEqual({ target: { kind: 'song', recordingId: ID.song, albumId: ID.album } })
    await within(bar()).findByText('Added “Numb”, best copy.')
  })

  it('a check passed after leaving, while main was still searching, runs Auto again as soon as main says that site was waiting', async () => {
    const { main, answer } = await pressAutoThenLeave()
    await act(async () => main.emit('cloudflare.check', { site: '1337x', state: 'passed' }))
    await act(async () => answer({ status: 'noMatch', title: 'Dune: Part Two', waiting: ['1337x'] }))
    await waitFor(() => expect(main.payloads('grab.auto')).toHaveLength(2))
    await within(bar()).findByText('Added “Dune: Part Two”, best copy.')
  })

  it('another run in the background does not make a waiting rerun forget a check that already failed', async () => {
    let calls = 0
    const main = fakeMain({
      'movies.search': () => [part1, part2],
      'grab.auto': ({ target }): GrabOutcome =>
        calls++ < 2
          ? { status: 'noMatch', title: titleOf(target), waiting: titleOf(target) === 'Dune' ? ['1337x', 'eztv'] : ['yts'] }
          : { status: 'queued', title: titleOf(target), downloadIds: [calls] }
    })
    renderScreens('movies', 'en', beside)
    await searchDune()
    await autoOn('Dune')
    await screen.findByText(/^No good match yet\. 1337x, eztv are waiting/)
    await leave()
    await act(async () => main.emit('cloudflare.check', { site: '1337x', state: 'failed' }))
    fireEvent.click(screen.getByRole('button', { name: /^Movies/ }))
    await autoOn('Dune: Part Two')
    await screen.findByText(/^No good match yet\. yts is waiting/)
    await leave()

    // Part Two runs again in the background; Dune still remembers that 1337x failed.
    await act(async () => main.emit('cloudflare.check', { site: 'yts', state: 'passed' }))
    await within(bar()).findByText('Added “Dune: Part Two”, best copy.')
    await act(async () => main.emit('cloudflare.check', { site: 'eztv', state: 'failed' }))
    await within(bar()).findByText('No good match for “Dune”, try Interactive.')
  })
})

describe('the message bar never loses a question', () => {
  function Bar() {
    const [visible, setVisible] = useState(false)
    return (
      <>
        <button onClick={() => setVisible((v) => !v)}>toggle bar</button>
        <MessageBar visible={visible} onHide={() => setVisible(false)} />
      </>
    )
  }
  const ask = (text: string) => sayLocally({ level: 'info', text, actions: [{ label: 'Answer now', primary: true, run: () => undefined }], stay: true })
  const tell = (text: string) => sayLocally({ level: 'info', text, actions: [], stay: false })
  const corner = () => document.getElementById('stamps')!

  it('a question stays in the corner however many sentences follow, and a newer note in the bar moves it there', async () => {
    renderScreens('music', 'en', <Bar />)
    // Hidden bar: the corner holds three notes, and the sentences go first.
    act(() => {
      ask('First question?')
      for (const n of [1, 2, 3, 4]) tell(`Sentence ${n}.`)
    })
    expect(within(corner()).getByText('First question?')).toBeTruthy()
    expect(within(corner()).queryByText('Sentence 2.')).toBeNull()
    expect(within(corner()).getByText('Sentence 4.')).toBeTruthy()

    // Showing the bar clears the corner's sentences, not its question.
    fireEvent.click(screen.getByRole('button', { name: 'toggle bar' }))
    await waitFor(() => expect(within(corner()).queryByText('Sentence 4.')).toBeNull())
    expect(within(corner()).getByText('First question?')).toBeTruthy()

    // A question in the bar, then a sentence: the sentence takes the bar, the question moves to the corner.
    act(() => ask('Second question?'))
    expect(within(document.getElementById('say')!).getByText('Second question?')).toBeTruthy()
    act(() => tell('Something else.'))
    expect(within(document.getElementById('say')!).getByText('Something else.')).toBeTruthy()
    expect(within(corner()).getByText('Second question?')).toBeTruthy()
    expect(within(corner()).getAllByRole('button', { name: 'Answer now' })).toHaveLength(2)
  })
})
