import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { EventMap } from '@shared/ipc/events'
import type { DownloadRow } from '@shared/types'
import { fakeMain, movieHit, renderScreens } from '../../test/harness'

const part2 = movieHit({ tmdbId: 2, title: 'Dune: Part Two', year: '2024', tagline: '' })

const row = (over: Partial<DownloadRow> = {}): DownloadRow => ({
  id: 1, title: 'Dune: Part Two', media: 'movie', artwork: null, state: 'downloading', progress: 0.42, stage: 'downloading', speed: null, eta: null, giveUpAt: null, nextCopy: false,
  target: { kind: 'movie', tmdbId: 2 }, items: [{ kind: 'movie', tmdbId: 2 }], service: null, failure: null, destPath: null,
  createdAt: '', finishedAt: null, extraLanguages: null, languages: null, brokenCopy: false, pictureFix: null, loginAsked: false, ...over
})

async function openCard(rows: DownloadRow[]) {
  const main = fakeMain({ 'movies.search': () => [part2], 'downloads.list': () => rows })
  renderScreens('movies')
  fireEvent.change(screen.getByRole('combobox', { name: 'Search for a movie' }), { target: { value: 'dune' } })
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
  const card = await screen.findByRole('article')
  return { main, card }
}

const AUTO = 'Auto: download the best copy'

describe('a download in progress replaces the buttons on every screen that shows the item', () => {
  it.each([
    [{ state: 'waiting', stage: null, progress: 0 }, 'Waiting in line'],
    [{ stage: 'searching', progress: 0 }, 'Searching for a copy'],
    [{ stage: 'resolving', progress: 0 }, 'Getting the link'],
    [{ stage: 'connecting', progress: 0 }, 'Connecting to sharers'],
    [{ stage: 'downloading', progress: 0.42 }, 'Downloading 42%'],
    [{ stage: 'preparing', progress: 1 }, 'Preparing the file'],
    [{ stage: 'moving', progress: 1 }, 'Moving to your library'],
    [{ state: 'paused', stage: null }, 'Paused']
  ] as [Partial<DownloadRow>, string][])('%j reads %s', async (over, text) => {
    const { card } = await openCard([row(over)])
    await waitFor(() => expect(within(card).getByText(text)).toBeTruthy())
    expect(within(card).queryByRole('button', { name: AUTO })).toBeNull()
    expect(within(card).queryByRole('button', { name: 'Interactive: choose a copy yourself' })).toBeNull()
    // A stage with nothing to measure never shows a frozen 0 %.
    expect(within(card).queryByText('0%')).toBeNull()
  })

  it('a live status is one real button that opens the Downloads tab', async () => {
    await openCard([row()])
    const status = await screen.findByRole('button', { name: /Downloading 42%/ })
    expect(status.hasAttribute('disabled')).toBe(false)
    fireEvent.click(status)
    await waitFor(() => expect(screen.getByTestId('place').textContent).toBe('downloads|downloads'))
  })

  it('when it finishes the live status goes and the buttons come back', async () => {
    const { main, card } = await openCard([row()])
    await within(card).findByText('Downloading 42%')
    act(() => main.emit('downloads.updated', row({ state: 'done', stage: null, progress: 1, finishedAt: 'now' })))
    await within(card).findByRole('button', { name: AUTO })
    expect(within(card).queryByText(/Downloading/)).toBeNull()
  })

  it('a failed download shows its plain reason and brings the buttons back', async () => {
    const { card } = await openCard([row({ state: 'failed', stage: null, failure: 'diskFull' })])
    await within(card).findByRole('button', { name: AUTO })
    expect(within(card).getByText(/no room left/)).toBeTruthy()
  })
})

describe('a pressed Auto button says what main is doing', () => {
  const target = { kind: 'movie', tmdbId: 2 } as const
  const said = (over: Partial<EventMap['grab.progress']>): EventMap['grab.progress'] => ({ target, phase: 'searching', total: 0, done: 0, searching: [], checks: [], pickAt: null, ...over })
  let answer: (o: { status: 'noMatch'; title: string; waiting: string[] }) => void = () => undefined
  /** Presses Auto on the card and holds the answer back, so the button stays on what main says. */
  async function pressAuto() {
    const main = fakeMain({
      'movies.search': () => [part2],
      'downloads.list': () => [],
      'grab.auto': () => new Promise((resolve) => (answer = resolve))
    })
    renderScreens('movies')
    fireEvent.change(screen.getByRole('combobox', { name: 'Search for a movie' }), { target: { value: 'dune' } })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    const card = await screen.findByRole('article')
    fireEvent.click(await within(card).findByRole('button', { name: AUTO }))
    await waitFor(() => expect(main.payloads('grab.auto')).toHaveLength(1))
    return { main, card }
  }

  it('"Searching for a copy", then "Waiting for 1337x" while a check is open, and the buttons come back with the answer', async () => {
    const { main, card } = await pressAuto()
    act(() => main.emit('grab.progress', said({})))
    await within(card).findByRole('button', { name: 'Searching for a copy' })
    act(() => main.emit('grab.progress', said({ phase: 'waiting', checks: ['1337x'] })))
    await within(card).findByRole('button', { name: 'Waiting for 1337x' })
    // what main says is written on the button, even on a card that shows icons only
    expect(within(card).getByText('Waiting for 1337x')).toBeTruthy()
    expect(within(card).queryByRole('button', { name: AUTO })).toBeNull()
    act(() => main.emit('grab.progress', said({ phase: 'over' })))
    await act(async () => answer({ status: 'noMatch', title: 'Dune: Part Two', waiting: [] }))
    await within(card).findByRole('button', { name: AUTO })
    expect(within(card).queryByRole('button', { name: /Waiting for/ })).toBeNull()
  })

  it('says how many sites have answered, with a segment for each, filled as they come in', async () => {
    const { main, card } = await pressAuto()
    act(() => main.emit('grab.progress', said({ total: 5, done: 3, searching: ['YTS', 'Knaben'] })))
    const button = await within(card).findByRole('button', { name: 'Waiting for YTS, Knaben. 3 of 5 sites answered' })
    expect(within(button).getByText('3 of 5 sites answered')).toBeTruthy()
    const segments = [...button.querySelectorAll('.steps i')]
    expect(segments).toHaveLength(5)
    expect(segments.map((s) => s.classList.contains('on'))).toEqual([true, true, true, false, false])
    act(() => main.emit('grab.progress', said({ total: 5, done: 4, searching: ['YTS'] })))
    await within(card).findByRole('button', { name: 'Waiting for YTS. 4 of 5 sites answered' })
    expect([...button.querySelectorAll('.steps i.on')]).toHaveLength(4)
  })

  it('shows no count and no bar for a single site, only who it waits for', async () => {
    const { main, card } = await pressAuto()
    act(() => main.emit('grab.progress', said({ total: 1, done: 0, searching: ['YTS'] })))
    const button = await within(card).findByRole('button', { name: 'Waiting for YTS' })
    expect(button.querySelector('.steps')).toBeNull()
    expect(within(button).queryByText(/sites answered/)).toBeNull()
  })

  it('counts down the time left before Auto picks without the late site, once a second', async () => {
    const { main, card } = await pressAuto()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      act(() => main.emit('grab.progress', said({ phase: 'waiting', total: 3, done: 2, checks: ['1337x'], pickAt: Date.now() + 30_000 })))
      const name = (seconds: number) => `Waiting for 1337x. 2 of 3 sites answered. Picking in ${seconds} s if 1337x doesn't answer`
      expect(within(card).getByRole('button', { name: name(30) })).toBeTruthy()
      act(() => vi.advanceTimersByTime(6_000))
      expect(within(card).getByRole('button', { name: name(24) })).toBeTruthy()
      act(() => vi.advanceTimersByTime(60_000))
      expect(within(card).getByRole('button', { name: name(0) })).toBeTruthy()
      // the answer arrives: the countdown goes with the busy button, and nothing keeps ticking
      act(() => main.emit('grab.progress', said({ phase: 'over' })))
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
