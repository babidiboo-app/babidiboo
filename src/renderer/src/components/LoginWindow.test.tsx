import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AppError } from '@shared/errors'
import type { DownloadRow, ZlibraryLogin } from '@shared/types'
import { fakeMain, renderScreens } from '../test/harness'
import { LoginWindow } from './LoginWindow'

const waiting = (id: number): DownloadRow => ({
  id, title: `Book ${id}`, media: 'book', artwork: null, state: 'paused', progress: 0, stage: null, speed: null, eta: null, giveUpAt: null, nextCopy: false,
  target: { kind: 'book', bookId: `ol:OL${id}W`, language: 'en' }, items: [], service: null, failure: null, destPath: null, createdAt: '', finishedAt: null,
  extraLanguages: null, languages: null, brokenCopy: false, pictureFix: null, loginAsked: true
})
const TITLE = 'Today’s free books are used up'
const onOpen = () => {}

async function open(handlers: Parameters<typeof fakeMain>[0] = {}) {
  const main = fakeMain({ 'downloads.list': () => [waiting(1), waiting(2)], 'downloads.answerLogin': () => undefined, ...handlers })
  renderScreens('movies', 'en', <LoginWindow onOpen={onOpen} />)
  await screen.findByRole('dialog', { name: TITLE })
  return main
}
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
function logIn(password: string) {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ada@example.org' } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } })
  press('Log in')
}

describe('the daily limit window', () => {
  it.each([
    ['Not now', 'notNow'],
    ['Don’t ask again', 'never']
  ])('%s answers once for every waiting book, and the window does not flash back while main applies it', async (button, answer) => {
    const main = await open()
    press(button)
    await waitFor(() => expect(main.payloads('downloads.answerLogin')).toEqual([{ answer }]))
    // One row moves on before the other: the second is still waiting, but it was answered too.
    act(() => main.emit('downloads.updated', { ...waiting(1), loginAsked: false, state: 'waiting' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    // The limit is met again later: that is a new question.
    act(() => main.emit('downloads.updated', { ...waiting(2), loginAsked: false, state: 'waiting' }))
    act(() => main.emit('downloads.updated', waiting(2)))
    await screen.findByRole('dialog', { name: TITLE })
  })

  it('Escape means Not now', async () => {
    const main = await open()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Email')))
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(main.payloads('downloads.answerLogin')).toEqual([{ answer: 'notNow' }]))
  })

  it('a refused login says why, keeps the window and what was typed; the right one lets the books go on', async () => {
    const main = await open({
      'zlibrary.login': ({ email, password }): ZlibraryLogin =>
        password === 'good' ? { ok: true, status: { loggedIn: true, email, perDay: 10, today: 0 } } : { ok: false, reason: 'wrongLogin' }
    })
    logIn('bad')
    expect((await screen.findByRole('alert')).textContent).toBe('Z-Library does not know this email and password. Check them and try again.')
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('ada@example.org')
    expect(main.payloads('downloads.answerLogin')).toEqual([])

    logIn('good')
    await waitFor(() => expect(main.payloads('downloads.answerLogin')).toEqual([{ answer: 'loggedIn' }]))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('comes back with an error when the answer could not be given', async () => {
    await open({
      'downloads.answerLogin': () => {
        throw new AppError('INTERNAL', 'boom')
      }
    })
    press('Not now')
    await screen.findByRole('alert')
    expect(screen.getByRole('dialog', { name: TITLE })).toBeTruthy()
  })
})
