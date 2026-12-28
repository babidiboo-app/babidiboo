import { fireEvent, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Modal } from '../screens/settings/Modal'
import { FakeMain, renderEn, tr } from '../screens/settings/testkit'
import { CheckDialog } from './CheckDialog'

let main: FakeMain
beforeEach(() => {
  main = new FakeMain()
})

const box = (site = '1337x') => screen.queryByRole('dialog', { name: tr('common', 'check.title', { site }) })
const say = (state: 'shown' | 'passed' | 'failed', site = '1337x') => main.emit('cloudflare.check', { site, state })

describe('the "I am human" box', () => {
  it.each(['passed', 'failed'] as const)('opens when a site needs a person and closes on %s, without telling main it was closed', (end) => {
    renderEn(<CheckDialog />)
    expect(box()).toBeNull()
    say('shown')
    expect(box()).not.toBeNull()
    say(end)
    expect(box()).toBeNull()
    expect(main.callsTo('check.close')).toEqual([])
  })

  it('stays open when another site is over', () => {
    renderEn(<CheckDialog />)
    say('shown')
    say('failed', 'EZTV')
    expect(box()).not.toBeNull()
  })

  it('tells main where the page goes, again when the window is resized, and no more once closed', () => {
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 300, 400))
    renderEn(<CheckDialog />)
    say('shown')
    rect.mockReturnValue(new DOMRect(5, 6, 200, 250))
    fireEvent(window, new Event('resize'))
    say('passed')
    fireEvent(window, new Event('resize'))
    rect.mockRestore()
    expect(main.callsTo('check.place')).toEqual([{ area: { x: 10, y: 20, width: 300, height: 400 } }, { area: { x: 5, y: 6, width: 200, height: 250 } }])
  })

  it('Close hides it at once and tells main; a later check opens it again', () => {
    renderEn(<CheckDialog />)
    say('shown')
    fireEvent.click(within(box()!).getByRole('button', { name: tr('common', 'check.close') }))
    expect(box()).toBeNull()
    expect(main.callsTo('check.close')).toHaveLength(1)
    say('failed')
    say('shown', 'EZTV')
    expect(box('EZTV')).not.toBeNull()
  })

  it('Escape closes it and leaves the window underneath open', () => {
    const closeUnder = vi.fn()
    renderEn(
      <>
        <Modal title="Under" onClose={closeUnder}>
          <button type="button">ok</button>
        </Modal>
        <CheckDialog />
      </>
    )
    say('shown')
    fireEvent.keyDown(box()!, { key: 'Escape' })
    expect(box()).toBeNull()
    expect(main.callsTo('check.close')).toHaveLength(1)
    expect(closeUnder).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(closeUnder).toHaveBeenCalledTimes(1)
  })
})
