import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LibraryFile } from '@shared/types'
import { FakeMain, renderEn, tr } from '../screens/settings/testkit'
import { LibraryWindow } from './LibraryWindow'

let main: FakeMain
const onSettings = vi.fn()
const onClose = vi.fn()

beforeEach(() => {
  main = new FakeMain()
  onSettings.mockClear()
  onClose.mockClear()
})

const text = (key: string, options?: Record<string, unknown>) => tr('downloads', key, options)
const file = (itemId: number, over: Partial<LibraryFile> = {}): LibraryFile => ({
  itemId,
  fileName: `File ${itemId}.mkv`,
  dropsAudio: [],
  dropsSubtitles: [],
  renames: false,
  ...over
})

async function openWindow() {
  renderEn(<LibraryWindow onSettings={onSettings} onClose={onClose} />)
  return screen.findByRole('dialog', { name: text('library.title') })
}

describe('the one-time library window', () => {
  it('lists each file with what would change, all ticked, and tidies only the ones left ticked', async () => {
    main.library = [file(1, { fileName: 'Dune.mkv', dropsAudio: ['it', 'de'], dropsSubtitles: ['es'] }), file(2, { fileName: 'Up.mp4', renames: true })]
    const dialog = await openWindow()
    expect(within(dialog).getByText('Removes spoken Italian, German · Removes subtitles in Spanish')).toBeTruthy()
    expect(within(dialog).getByText('Gives the tracks clear names')).toBeTruthy()
    const up = within(dialog).getByRole<HTMLInputElement>('checkbox', { name: /Up\.mp4/ })
    expect(within(dialog).getByRole<HTMLInputElement>('checkbox', { name: /Dune\.mkv/ }).checked).toBe(true)
    fireEvent.click(up)

    fireEvent.click(within(dialog).getByRole('button', { name: 'Tidy this file' }))
    await waitFor(() => expect(main.callsTo('tracks.tidyLibrary')).toEqual([{ itemIds: [1] }]))
    expect(main.settings.tracksLibraryOffered).toBe(true)
    expect(await screen.findByText('Done: one file tidied.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('cannot be closed without an answer; "leave them all" changes nothing and is not asked again', async () => {
    main.library = [file(1, { dropsAudio: ['it'] })]
    const dialog = await openWindow()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Leave them all as they are' }))
    await waitFor(() => expect(main.settings.tracksLibraryOffered).toBe(true))
    expect(main.callsTo('tracks.tidyLibrary')).toEqual([{ itemIds: [] }])
    expect(onClose).toHaveBeenCalled()
  })

  it('shows nothing when nothing needs tidying, and is not asked again', async () => {
    renderEn(<LibraryWindow onSettings={onSettings} onClose={onClose} />)
    await waitFor(() => expect(main.settings.tracksLibraryOffered).toBe(true))
    expect(onClose).toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
