import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fakeMain, movieHit } from '../../test/harness'
import { HitPoster, resetShownPosters } from './HitPoster'

beforeEach(() => resetShownPosters())
afterEach(() => cleanup())

/** A 'movies.poster' main that answers only when the test says so. */
function slowPosters() {
  const pending: { tmdbId: number; answer(url: string | null): void }[] = []
  const main = fakeMain({
    'movies.poster': ({ tmdbId }) => new Promise<string | null>((answer) => pending.push({ tmdbId, answer }))
  })
  /** Main answers its `n`th ask (0-based). */
  const answer = (n: number, url: string | null) =>
    act(async () => {
      const ask = pending[n]
      if (!ask) throw new Error(`no ask #${n}`)
      ask.answer(url)
    })
  return { main, pending, answer }
}

/** Each poster box: its picture address, or "..." while it waits, or "grey" when it has none. */
const boxes = (container: HTMLElement) =>
  [...container.querySelectorAll('.cv')].map((box) => box.querySelector('img')?.getAttribute('src') ?? (box.classList.contains('loading') ? '...' : 'grey'))

const hits = [1, 2, 3].map((id) => movieHit({ tmdbId: id, posterUrl: `babi-img://tmdb/w342/ui-${id}.jpg`, posterLanguage: 'fr' }))

function List({ ids = [1, 2, 3] }: { ids?: number[] }) {
  return (
    <>
      {hits
        .filter((h) => ids.includes(h.tmdbId))
        .map((h) => (
          <HitPoster key={h.tmdbId} kind="movie" hit={h} width={84} height={126} />
        ))}
    </>
  )
}

describe('HitPoster (original-language posters fill in after the results)', () => {
  it('shows the cards at once with "..." posters, then fills each in as its answer comes, asking one at a time', async () => {
    const { main, pending, answer } = slowPosters()
    const { container } = render(<List />)
    expect(boxes(container)).toEqual(['...', '...', '...'])
    await waitFor(() => expect(pending).toHaveLength(1))
    expect(main.payloads('movies.poster')).toEqual([{ tmdbId: 1, language: 'fr' }])

    await answer(0, 'babi-img://tmdb/w342/fr-1.jpg')
    expect(boxes(container)).toEqual(['babi-img://tmdb/w342/fr-1.jpg', '...', '...'])
    await waitFor(() => expect(pending).toHaveLength(2))
    expect(pending[1]?.tmdbId).toBe(2)

    // No picture in that language: the card shows the app-language one it came with.
    await answer(1, null)
    await waitFor(() => expect(pending).toHaveLength(3))
    await answer(2, 'babi-img://tmdb/w342/fr-3.jpg')
    expect(boxes(container)).toEqual(['babi-img://tmdb/w342/fr-1.jpg', 'babi-img://tmdb/w342/ui-2.jpg', 'babi-img://tmdb/w342/fr-3.jpg'])
    expect(main.payloads('movies.poster')).toHaveLength(3)
  })

  it('drops the asks of cards that left the screen before their turn', async () => {
    const { main, pending, answer } = slowPosters()
    const { unmount } = render(<List />)
    await waitFor(() => expect(pending).toHaveLength(1))
    unmount()
    await answer(0, 'babi-img://tmdb/w342/fr-1.jpg')
    await new Promise((r) => setTimeout(r, 20))
    expect(main.payloads('movies.poster')).toEqual([{ tmdbId: 1, language: 'fr' }])
  })

  it('lets a card that leaves and comes back while its ask is out join that ask, not queue a new one', async () => {
    const { main, pending, answer } = slowPosters()
    const first = render(<List ids={[1, 2]} />)
    await waitFor(() => expect(pending).toHaveLength(1))
    first.unmount()

    const again = render(<List ids={[1, 2]} />)
    await answer(0, 'babi-img://tmdb/w342/fr-1.jpg')
    expect(boxes(again.container)).toEqual(['babi-img://tmdb/w342/fr-1.jpg', '...'])
    await waitFor(() => expect(pending).toHaveLength(2))
    expect(main.payloads('movies.poster')).toEqual([
      { tmdbId: 1, language: 'fr' },
      { tmdbId: 2, language: 'fr' }
    ])
  })

  it('shows a poster already had straight away when the card comes back, without asking again', async () => {
    const { main, pending, answer } = slowPosters()
    const first = render(<List ids={[1]} />)
    await waitFor(() => expect(pending).toHaveLength(1))
    await answer(0, 'babi-img://tmdb/w342/fr-1.jpg')
    first.unmount()

    const again = render(<List ids={[1]} />)
    expect(boxes(again.container)).toEqual(['babi-img://tmdb/w342/fr-1.jpg'])
    expect(main.payloads('movies.poster')).toHaveLength(1)
  })

  it('keeps the app-language poster when main cannot answer', async () => {
    fakeMain({ 'movies.poster': () => Promise.reject(new Error('offline')) })
    const { container } = render(<List ids={[2]} />)
    await waitFor(() => expect(boxes(container)).toEqual(['babi-img://tmdb/w342/ui-2.jpg']))
  })

  it('never asks when the hit names no poster language', async () => {
    const main = fakeMain({})
    const { container } = render(<HitPoster kind="movie" hit={movieHit()} width={84} height={126} />)
    expect(boxes(container)).toEqual(['babi-img://tmdb/w342/dune.jpg'])
    await new Promise((r) => setTimeout(r, 20))
    expect(main.calls).toEqual([])
  })
})
