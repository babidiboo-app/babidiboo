import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { browserSays } from './browserSays'
import { Poster, POSTER_PATIENCE_MS } from './Poster'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const box = (container: HTMLElement) => container.querySelector('.cv') as HTMLElement

describe('Poster', () => {
  // The Game of Thrones bug: the list had just shown the poster, so the browser held it, the image
  // was complete before React attached onLoad, no load event came, and the box stayed on "...".
  it('shows a picture the browser already holds, without waiting for a load event', () => {
    browserSays(true, 342)
    const { container } = render(<Poster src="babi-img://tmdb/w342/got.jpg" width={150} height={225} />)
    expect(box(container).className).toBe('cv ok')
  })

  it('shows the grey box for a picture the browser already holds but cannot draw', () => {
    browserSays(true, 0)
    const { container } = render(<Poster src="babi-img://tmdb/w342/got.jpg" width={150} height={225} />)
    expect(box(container).className).toBe('cv miss')
  })

  it('waits with "..." while the picture is on its way, then shows it when it arrives', () => {
    browserSays(false, 0)
    const { container } = render(<Poster src="babi-img://tmdb/w342/a.jpg" width={150} height={225} />)
    expect(box(container).className).toBe('cv loading')
    fireEvent.load(container.querySelector('img')!)
    expect(box(container).className).toBe('cv ok')
  })

  it('shows the grey box when the picture fails', () => {
    browserSays(false, 0)
    const { container } = render(<Poster src="babi-img://tmdb/w342/a.jpg" width={150} height={225} />)
    fireEvent.error(container.querySelector('img')!)
    expect(box(container).className).toBe('cv miss')
  })

  it('shows the grey box, never a stuck "...", when the picture never answers', () => {
    vi.useFakeTimers()
    browserSays(false, 0)
    const { container } = render(<Poster src="babi-img://tmdb/w342/a.jpg" width={150} height={225} />)
    expect(box(container).className).toBe('cv loading')
    act(() => void vi.advanceTimersByTime(POSTER_PATIENCE_MS))
    expect(box(container).className).toBe('cv miss')
    // a late arrival still wins over the grey box
    fireEvent.load(container.querySelector('img')!)
    expect(box(container).className).toBe('cv ok')
  })

  it('shows the grey box when there is no picture at all', () => {
    const { container } = render(<Poster src={null} width={150} height={225} />)
    expect(box(container).className).toBe('cv miss')
    expect(container.querySelector('img')).toBeNull()
  })

  it('starts afresh when the picture changes', () => {
    browserSays(true, 342)
    const { container, rerender } = render(<Poster src="babi-img://tmdb/w342/a.jpg" width={150} height={225} />)
    expect(box(container).className).toBe('cv ok')
    browserSays(false, 0)
    rerender(<Poster src="babi-img://tmdb/w342/b.jpg" width={150} height={225} />)
    expect(box(container).className).toBe('cv loading')
    rerender(<Poster src={null} width={150} height={225} />)
    expect(box(container).className).toBe('cv miss')
  })

  // The browser hands one request to every box showing the same address: a page that shows a cover
  // the page just left was still waiting for receives that page's drop (1×1 answer, see protocol.ts).
  it('asks again for a picture dropped with the page that wanted it, then shows it', () => {
    browserSays(false, 0)
    const { container } = render(<Poster src="babi-img://music/cover/a" width={48} height={48} />)
    const img = container.querySelector('img')!
    browserSays(true, 1)
    fireEvent.load(img)
    expect(box(container).className).toBe('cv loading')
    expect(img.getAttribute('src')).toBe('babi-img://music/cover/a?again=1')
    browserSays(true, 250)
    fireEvent.load(img)
    expect(box(container).className).toBe('cv ok')
  })

  it('asks again for a dropped picture the browser still holds when the box appears', () => {
    browserSays(true, 1)
    const { container } = render(<Poster src="babi-img://music/cover/a" width={48} height={48} />)
    expect(box(container).className).toBe('cv loading')
    expect(container.querySelector('img')!.getAttribute('src')).toBe('babi-img://music/cover/a?again=1')
  })

  it('asks again each time the picture is dropped, never with a stale address', () => {
    browserSays(false, 0)
    const { container } = render(<Poster src="babi-img://music/cover/a" width={48} height={48} />)
    const img = container.querySelector('img')!
    browserSays(true, 1)
    fireEvent.load(img)
    fireEvent.load(img)
    expect(img.getAttribute('src')).toBe('babi-img://music/cover/a?again=2')
  })
})
