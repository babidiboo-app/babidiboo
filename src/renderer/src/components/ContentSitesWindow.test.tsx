import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Note } from '@shared/types'
import { onLocalNote } from '../lib/localNotes'
import { FakeMain, renderEn, tr } from '../screens/settings/testkit'
import { ContentSitesWindow } from './ContentSitesWindow'

let main: FakeMain
let notes: Note[]
let stopListening: () => void
const onSettings = vi.fn()

beforeEach(() => {
  main = new FakeMain()
  notes = []
  stopListening = onLocalNote((note) => void ('key' in note && notes.push(note)))
  onSettings.mockClear()
})
afterEach(() => stopListening())

const text = (key: string, options?: Record<string, unknown>) => tr('settings', key, options)
const animeButton = () => screen.getByRole('button', { name: new RegExp(`^${text('sites.contents.anime')}`) })

async function openWindow() {
  renderEn(<ContentSitesWindow onSettings={onSettings} />)
  await screen.findByRole('dialog', { name: text('contentWindow.title') })
}

describe('the content sites window', () => {
  it('shows only the content cards, all closed', async () => {
    await openWindow()
    expect(animeButton().getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('button', { name: /^French/ })).toBeNull()
  })

  it('Done after a tick remembers the window was shown and says what was added', async () => {
    await openWindow()
    fireEvent.click(animeButton())
    fireEvent.click(screen.getByRole('checkbox', { name: 'Nyaa' }))
    await waitFor(() => expect(main.accounts.map((a) => a.definitionId)).toEqual(['nyaasi']))
    fireEvent.click(screen.getByRole('button', { name: text('contentWindow.done') }))
    await waitFor(() => expect(onSettings).toHaveBeenCalled())
    expect(main.settings.contentSitesOffered).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(notes.map((n) => [n.key, n.params])).toEqual([['settings:contentWindow.added', { names: 'Nyaa' }]])
  })

  it('Not now remembers it too and says nothing was added; a site already there is not news', async () => {
    main.accounts = [{ id: 1, definitionId: 'nyaasi', name: 'Nyaa.si', enabled: true, private: false }]
    await openWindow()
    await waitFor(() => expect(animeButton().textContent).toContain(text('sites.addedShow', { count: 1 })))
    fireEvent.click(screen.getByRole('button', { name: text('contentWindow.notNow') }))
    await waitFor(() => expect(main.settings.contentSitesOffered).toBe(true))
    expect(notes.map((n) => n.key)).toEqual(['settings:contentWindow.nothingAdded'])
  })

  it('a feed with no content sites shows nothing and is not asked again', async () => {
    main.recommended = { ...main.recommended, contents: undefined }
    renderEn(<ContentSitesWindow onSettings={onSettings} />)
    await waitFor(() => expect(main.settings.contentSitesOffered).toBe(true))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(notes).toEqual([])
  })
})
