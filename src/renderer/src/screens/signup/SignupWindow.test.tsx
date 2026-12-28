import { fireEvent, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import type { SignupSite, SignupView } from '@shared/types'
import { FakeMain, renderEn, tr } from '../settings/testkit'
import { SignupChoices } from './SignupChoices'

let main: FakeMain
beforeEach(() => {
  main = new FakeMain()
})

const button = (key: string, vars = {}) => screen.getByRole('button', { name: tr('signup', key, vars) })
const click = (key: string) => fireEvent.click(button(key))
const view = (over: Partial<SignupView>) =>
  main.emit('signup.changed', { site: 'alldebrid', step: 'allow', page: { url: 'https://alldebrid.com/pin/', status: 'ready', blocked: null }, link: null, ...over })
const shown = () => main.callsTo('signup.show')

function start(flow: 'create' | 'signin', site: SignupSite = 'alldebrid', fresh = false) {
  renderEn(<SignupChoices site={site} fresh={fresh} />)
  click(`choice.${flow}.go`)
}

describe('the sign-up window', () => {
  it('opens the first page of the way chosen, and leads on step by step', () => {
    start('create')
    expect(main.callsTo('signup.open')).toMatchObject([{ site: 'alldebrid', step: 'account', fresh: false }])
    view({ step: 'account' })
    click('next')
    view({ step: 'email' })
    fireEvent.click(screen.getByRole('button', { name: `✓ ${tr('signup', 'done.account')}` }))
    expect(shown()).toEqual([{ step: 'email' }, { step: 'account' }])
  })

  it('goes away when the user closes it early, and main is told', () => {
    start('signin')
    click('close')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(main.callsTo('signup.close')).toHaveLength(1)
  })

  it('offers a fresh code when the last one ran out', () => {
    start('signin')
    view({ link: { state: 'expired' } })
    click('link.newCode')
    expect(shown()).toEqual([{ step: 'allow' }])
  })

  it('adds the plan step for an account that has none', () => {
    start('signin')
    view({ link: { state: 'failed', reason: 'noPlan' } })
    click('steps.plan')
    view({ step: 'plan' })
    expect(within(screen.getByRole('dialog')).getAllByRole('listitem')).toHaveLength(3)
    click('next')
    expect(shown()).toEqual([{ step: 'plan' }, { step: 'allow' }])
  })

  it('closes by itself once connected', () => {
    start('signin')
    view({ link: { state: 'connected' } })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('C411: the box for the key makes way for the check, and is back with the reason when it fails', () => {
    const c411 = (link: SignupView['link']) => view({ site: 'c411', step: 'connect', link })
    renderEn(<SignupChoices site="c411" keyForm={<input aria-label="key" />} />)
    click('choice.signin.go')
    c411(null)
    expect(screen.queryByLabelText('key')).not.toBeNull()
    c411({ state: 'checking', offline: false })
    expect(screen.queryByLabelText('key')).toBeNull()
    c411({ state: 'failed', reason: 'refused' })
    expect(screen.getByRole('alert').textContent).toBe(tr('signup', 'link.key.refused', { site: 'C411' }))
    expect(screen.queryByLabelText('key')).not.toBeNull()
  })

  it('asks for a page with nobody signed in when the account is changed', () => {
    start('signin', 'realdebrid', true)
    expect(main.callsTo('signup.open')).toMatchObject([{ site: 'realdebrid', step: 'allow', fresh: true }])
  })
})
