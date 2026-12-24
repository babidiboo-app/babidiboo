import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { browserSays } from '../../components/media/browserSays'
import { Cover } from './parts'

const box = (container: HTMLElement) => container.querySelector('.cv') as HTMLElement

describe('Cover', () => {
  // Discovery's cover on its song page stayed on "...": the search list had just shown it, so the
  // browser held it and it was complete before the page listened; the box then reset itself to
  // loading after the load and waited for an event that had already passed.
  it('shows a cover the browser already holds at once, never a stuck "..."', () => {
    browserSays(true, 250)
    const { container } = render(<Cover src="babi-img://music/cover/discovery" size={150} />)
    expect(box(container).className).toBe('cv ok')
  })

  it('is a grey box when there is no cover', () => {
    const { container } = render(<Cover src={null} size={48} />)
    expect(box(container).className).toBe('cv miss')
  })
})
