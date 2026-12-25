import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Method } from '@shared/ipc/contract'
import type { EventMap, EventName } from '@shared/ipc/events'
import type { DownloadRow, ListCounts, ListSummary } from '@shared/types'
import { NavProvider, useNav } from '../../app/nav'
import { DownloadActivityProvider } from '../../lib/DownloadActivity'
import { createI18n } from '../../lib/i18n'
import { Downloads } from '.'
import { HOVER_NOTE_MS } from './IconButton'
import { TracksWindow } from '../../components/TracksWindow'

type Listener = (payload: never) => void

let rows: DownloadRow[]
/** Main's music lists, for lists.all. */
let lists: ListSummary[]
let calls: Array<[string, unknown]>
let failing: Set<string>
let answers: Map<string, unknown>
let listeners: Map<string, Set<Listener>>
let listResolver: ((rows: DownloadRow[]) => void) | null
/** What main sends while a call runs (the row's next state), before the call answers: as main does. */
let followUps: Map<string, () => void>

const row = (over: Partial<DownloadRow> & { id: number }): DownloadRow => ({
  title: `Title ${over.id}`,
  media: 'movie',
  artwork: null,
  state: 'downloading',
  progress: 0.4,
  stage: 'downloading',
  speed: null,
  eta: null,
  giveUpAt: null,
  nextCopy: false,
  target: { kind: 'movie', tmdbId: over.id },
  items: [],
  service: null,
  failure: null,
  destPath: null,
  createdAt: '2026-10-20T10:00:00Z',
  finishedAt: null,
  extraLanguages: null,
  languages: null,
  brokenCopy: false,
  pictureFix: null,
  loginAsked: false,
  ...over
})

function emit<E extends EventName>(event: E, payload: EventMap[E]) {
  act(() => {
    for (const l of listeners.get(event) ?? []) (l as (p: EventMap[E]) => void)(payload)
  })
}

beforeEach(() => {
  rows = []
  lists = []
  calls = []
  answers = new Map()
  followUps = new Map()
  failing = new Set()
  listeners = new Map()
  listResolver = null
  window.babi = {
    call: vi.fn(async (method: Method, payload: unknown) => {
      calls.push([method, payload])
      const followUp = followUps.get(method)
      if (followUp) {
        await Promise.resolve()
        followUp()
      }
      if (answers.has(method)) return { ok: true, value: answers.get(method) }
      if (failing.has(method)) return { ok: false, error: { code: 'unknown', message: 'boom' } }
      if (method === 'downloads.list') {
        if (listResolver === null && !holdList) return { ok: true, value: rows }
        return new Promise((resolve) => {
          listResolver = (r) => resolve({ ok: true, value: r })
        })
      }
      if (method === 'lists.all') return { ok: true, value: lists }
      return { ok: true, value: undefined }
    }) as never,
    on: ((event: string, listener: Listener) => {
      const set = listeners.get(event) ?? new Set()
      set.add(listener)
      listeners.set(event, set)
      return () => set.delete(listener)
    }) as never
  }
  holdList = false
})
let holdList = false

afterEach(() => {
  vi.useRealTimers()
})

/** Where the app is, so a test can see where a click went. */
function Place() {
  const { place } = useNav()
  return <div data-testid="place" data-screen={place.screen} data-params={JSON.stringify(place.params)} />
}

/** The app around the Downloads screen: its language, where it is, and the download activity. */
function Shell({ language = 'en', children }: { language?: 'en' | 'fr'; children: ReactNode }) {
  return (
    <I18nextProvider i18n={createI18n(language)}>
      <NavProvider initial="downloads">
        <DownloadActivityProvider>
          <Place />
          {children}
        </DownloadActivityProvider>
      </NavProvider>
    </I18nextProvider>
  )
}

async function show(language: 'en' | 'fr' = 'en') {
  const view = render(
    <Shell language={language}>
      <Downloads />
    </Shell>
  )
  // The rows come a moment after the page is on screen: wait for the list, its empty message or the load error.
  if (!holdList) await waitFor(() => expect(view.container.querySelector('ul.list, .empty, [role="alert"]')).not.toBeNull())
  await act(async () => {})
  return view
}

const rowOf = (title: string) => screen.getByText(title).closest('li')!
const buttons = (li: HTMLElement) => within(li).queryAllByRole('button').map((b) => b.getAttribute('aria-label'))

describe('thumbnail', () => {
  it('shows the poster through the picture cache, as a 2:3 box left of the title', async () => {
    rows = [row({ id: 1, title: 'Dune', artwork: 'babi-img://tmdb/w342/dune.jpg' })]
    await show()
    const li = rowOf('Dune')
    const box = li.querySelector('.cv') as HTMLElement
    expect(box.querySelector('img')?.getAttribute('src')).toBe('babi-img://tmdb/w342/dune.jpg')
    expect([box.style.width, box.style.height]).toEqual(['44px', '66px'])
    expect(box.compareDocumentPosition(within(li).getByText('Dune')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('tells an audiobook from the text of the same book', async () => {
    const book = { title: 'Emma', media: 'book' as const }
    rows = [
      row({ id: 1, ...book, target: { kind: 'book', bookId: 'ol:emma', language: 'en' } }),
      row({ id: 2, ...book, target: { kind: 'book', bookId: 'ol:emma', language: 'en', audio: true } })
    ]
    await show()
    const marked = screen.getAllByText('Emma').map((title) => within(title.closest('li')!).queryByText('Audiobook') !== null)
    expect(marked).toEqual([false, true])
  })

  it('shows an album cover as a square', async () => {
    rows = [row({ id: 1, title: 'Linkin Park — Meteora', media: 'music', artwork: 'babi-img://music/cover/abc' })]
    await show()
    const box = rowOf('Linkin Park — Meteora').querySelector('.cv') as HTMLElement
    expect(box.querySelector('img')?.getAttribute('src')).toBe('babi-img://music/cover/abc')
    expect([box.style.width, box.style.height]).toEqual(['66px', '66px'])
  })

  it('shows the plain grey box, and no picture request, when the row has no artwork', async () => {
    rows = [row({ id: 1, title: 'Old row', artwork: null })]
    await show()
    const box = rowOf('Old row').querySelector('.cv') as HTMLElement
    expect(box.className).toBe('cv miss')
    expect(box.querySelector('img')).toBeNull()
  })
})

describe('row states', () => {
  it('Downloading: percent bar, state word, pause and cancel only', async () => {
    rows = [row({ id: 1, title: 'Dune', progress: 0.42 })]
    await show()
    const li = rowOf('Dune')
    expect(within(li).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('42')
    expect(within(li).getByText('42%')).toBeTruthy()
    expect(within(li).getByText('Downloading')).toBeTruthy()
    expect(buttons(li)).toEqual(['Pause this download', 'Cancel this download'])
  })

  it('Waiting: says Waiting, can be paused or cancelled', async () => {
    rows = [row({ id: 1, title: 'Queued', state: 'waiting', progress: 0 })]
    await show()
    const li = rowOf('Queued')
    expect(within(li).getByText('Waiting in line')).toBeTruthy()
    expect(buttons(li)).toEqual(['Pause this download', 'Cancel this download'])
  })

  it('Paused: says Paused (not Waiting) and offers resume', async () => {
    rows = [row({ id: 1, title: 'Held', state: 'paused' })]
    await show()
    const li = rowOf('Held')
    expect(within(li).getByText('Paused')).toBeTruthy()
    expect(within(li).queryByText('Waiting')).toBeNull()
    expect(buttons(li)).toEqual(['Resume this download', 'Cancel this download'])
  })

  it('Done: full bar, Open folder and Clear, no cancel/pause', async () => {
    rows = [row({ id: 1, title: 'Finished', state: 'done', progress: 1, destPath: '/m/Finished' })]
    await show()
    const li = rowOf('Finished')
    expect(within(li).getByText('Done')).toBeTruthy()
    expect(within(li).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('100')
    expect(buttons(li)).toEqual(['Open folder', 'Clear from the list (the file stays)'])
  })

  it('Failed: Try again and cancel only on a failed row, with the failure sentence', async () => {
    rows = [row({ id: 1, title: 'Broken', state: 'failed', failure: 'diskFull' })]
    await show()
    const li = rowOf('Broken')
    expect(within(li).getByText('Failed')).toBeTruthy()
    expect(within(li).getByText(/no room left/)).toBeTruthy()
    expect(buttons(li)).toEqual(['Try again', 'Cancel this download'])
    expect(screen.queryAllByLabelText('Try again')).toHaveLength(1)
  })

  it('names the debrid service in the subscription failure', async () => {
    rows = [row({ id: 1, title: 'Late', state: 'failed', failure: 'subscriptionEnded', service: 'alldebrid' })]
    await show()
    expect(screen.getByText('Your AllDebrid subscription has ended')).toBeTruthy()
  })

  it('uploading to the service reads "Downloading to <service> servers"; later it reads Downloading', async () => {
    rows = [row({ id: 1, title: 'Uncached', stage: 'toService', service: 'realdebrid', progress: 0.25 })]
    await show()
    expect(screen.getByText('Downloading to Real-Debrid servers')).toBeTruthy()
    emit('downloads.updated', row({ id: 1, title: 'Uncached', stage: 'downloading', service: 'realdebrid', progress: 0.6 }))
    expect(screen.getByText('Downloading')).toBeTruthy()
    expect(screen.queryByText(/servers/)).toBeNull()
  })

  it('looks identical whatever the download method', async () => {
    rows = [
      row({ id: 1, title: 'A', media: 'movie', progress: 0.5 }),
      row({ id: 2, title: 'B', media: 'tv', progress: 0.5, service: 'alldebrid' })
    ]
    await show()
    const shape = (li: HTMLElement, title: string) => li.outerHTML.split(title).join('T').replace(/<svg.*?<\/svg>/g, '<svg/>')
    // Same markup whatever the method; only the media icon (movie vs music) may differ.
    expect(shape(rowOf('A'), 'A')).toBe(shape(rowOf('B'), 'B'))
  })

  it('clamps out-of-range progress; a value below zero is no value, so the bar says busy', async () => {
    rows = [row({ id: 1, title: 'Over', progress: 1.7 }), row({ id: 2, title: 'Under', progress: -1 })]
    await show()
    expect(within(rowOf('Over')).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('100')
    expect(within(rowOf('Under')).getByRole('progressbar').hasAttribute('aria-valuenow')).toBe(false)
  })

  it('shows the empty message, no summary and a disabled Clear finished', async () => {
    await show()
    expect(screen.getByText('Nothing here yet. Go find something good!')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Clear finished' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('renders in French', async () => {
    rows = [row({ id: 1, title: 'Dune', state: 'paused' })]
    await show('fr')
    expect(screen.getByText('En pause', { selector: '.state' })).toBeTruthy()
    expect(screen.getByRole('heading').textContent).toContain('Téléchargements')
  })

  it('a hand-picked copy with broken timing asks, looks paused and goes on only through its answer', async () => {
    rows = [row({ id: 7, title: 'Baron Noir', state: 'paused', stage: null, brokenCopy: true })]
    await show()
    const li = rowOf('Baron Noir')
    expect(within(li).getByText('This copy has broken timing and would stutter.')).toBeTruthy()
    expect(li.className).toContain('s-Paused')
    expect(within(li).queryByLabelText('Resume this download')).toBeNull()
    fireEvent.click(within(li).getByRole('button', { name: 'Use another copy' }))
    await waitFor(() => expect(calls).toContainEqual(['downloads.answerCopy', { id: 7, answer: 'switch' }]))
    fireEvent.click(within(li).getByRole('button', { name: 'Keep it and fix it' }))
    await waitFor(() => expect(calls).toContainEqual(['downloads.answerCopy', { id: 7, answer: 'keep' }]))
  })

  it('says Checking the copy with a busy bar, then Fixing the picture with its percentage', async () => {
    rows = [row({ id: 1, title: 'Peek', stage: 'checking', progress: 0 }), row({ id: 2, title: 'Fix', stage: 'fixing', progress: 0.94 })]
    await show()
    expect(within(rowOf('Peek')).getByText('Checking the copy')).toBeTruthy()
    expect(within(rowOf('Peek')).getByRole('progressbar').hasAttribute('aria-valuenow')).toBe(false)
    expect(within(rowOf('Fix')).getByText('Fixing the picture')).toBeTruthy()
    expect(within(rowOf('Fix')).getByText('94%')).toBeTruthy()
  })

  it('a done row whose picture could not be fixed says the file is unchanged and still completes', async () => {
    rows = [row({ id: 1, title: 'Unfixed', state: 'done', stage: null, progress: 1, pictureFix: 'failed' })]
    await show()
    const li = rowOf('Unfixed')
    expect(within(li).getByText('The picture could not be fixed. The file is unchanged.')).toBeTruthy()
    expect(within(li).getByText('Done')).toBeTruthy()
  })
})

describe('status line', () => {
  it('counts rows per state, including "N paused"', async () => {
    rows = [
      row({ id: 1 }),
      row({ id: 2, state: 'paused' }),
      row({ id: 3, state: 'paused' }),
      row({ id: 4, state: 'waiting' }),
      row({ id: 5, state: 'done' })
    ]
    await show()
    expect(screen.getByLabelText('Summary').textContent).toContain('1 downloading · 1 waiting · 2 paused · 1 done')
  })

  it('counts a row waiting on the broken-copy question as paused', async () => {
    rows = [row({ id: 1, brokenCopy: true })]
    await show()
    expect(screen.getByLabelText('Summary').textContent).toContain('1 paused')
    expect(screen.getByLabelText('Summary').textContent).not.toContain('downloading')
  })
})

describe('buttons call main with the row id', () => {
  const cases: Array<[string, Partial<DownloadRow>, string, string]> = [
    ['pause', { state: 'downloading' }, 'Pause this download', 'downloads.pause'],
    ['pause while waiting', { state: 'waiting' }, 'Pause this download', 'downloads.pause'],
    ['resume', { state: 'paused' }, 'Resume this download', 'downloads.resume'],
    ['cancel', { state: 'downloading' }, 'Cancel this download', 'downloads.cancel'],
    ['cancel a failed row', { state: 'failed', failure: 'unknown' }, 'Cancel this download', 'downloads.cancel'],
    ['retry', { state: 'failed', failure: 'network' }, 'Try again', 'downloads.retry'],
    ['open folder', { state: 'done' }, 'Open folder', 'downloads.openFolder'],
    ['clear one', { state: 'done' }, 'Clear from the list (the file stays)', 'downloads.clear']
  ]
  it.each(cases)('%s', async (_name, over, label, method) => {
    rows = [row({ id: 7, title: 'Target', ...over })]
    await show()
    calls.length = 0
    fireEvent.click(screen.getByRole('button', { name: label }))
    await waitFor(() => expect(calls).toEqual([[method, { id: 7 }]]))
  })

  it('Clear finished clears once and drops every finished row, keeping the rest', async () => {
    rows = [
      row({ id: 1, title: 'Old1', state: 'done' }),
      row({ id: 2, title: 'Live' }),
      row({ id: 3, title: 'Old2', state: 'done' }),
      row({ id: 4, title: 'Bad', state: 'failed', failure: 'unknown' })
    ]
    await show()
    calls.length = 0
    fireEvent.click(screen.getByRole('button', { name: 'Clear finished' }))
    await waitFor(() => expect(screen.queryByText('Old1')).toBeNull())
    expect(calls).toEqual([['downloads.clearFinished', {}]])
    expect(screen.queryByText('Old2')).toBeNull()
    expect(screen.getByText('Live')).toBeTruthy()
    expect(screen.getByText('Bad')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Clear finished' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('clearing one finished row leaves the others', async () => {
    rows = [row({ id: 1, title: 'Old1', state: 'done' }), row({ id: 2, title: 'Old2', state: 'done' })]
    await show()
    fireEvent.click(within(rowOf('Old1')).getByRole('button', { name: /Clear from the list/ }))
    await waitFor(() => expect(screen.queryByText('Old1')).toBeNull())
    expect(screen.getByText('Old2')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Clear finished' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('a refused action keeps the row and shows a plain message; the next action clears it', async () => {
    rows = [row({ id: 1, title: 'Stuck' })]
    await show()
    failing.add('downloads.pause')
    fireEvent.click(screen.getByRole('button', { name: 'Pause this download' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Something went wrong')
    expect(screen.getByText('Stuck')).toBeTruthy()
    failing.clear()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel this download' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })
})

describe('live updates', () => {
  it('progress and state follow downloads.updated, in place', async () => {
    rows = [row({ id: 1, title: 'Live', progress: 0.1 }), row({ id: 2, title: 'Other' })]
    await show()
    emit('downloads.updated', row({ id: 1, title: 'Live', progress: 0.75 }))
    expect(within(rowOf('Live')).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('75')
    emit('downloads.updated', row({ id: 1, title: 'Live', progress: 1, state: 'done' }))
    expect(buttons(rowOf('Live'))).toEqual(['Open folder', 'Clear from the list (the file stays)'])
    const order = screen.getAllByRole('listitem').map((li) => li.querySelector('b')!.textContent)
    expect(order).toEqual(['Live', 'Other'])
  })

  it('a new row appears at the end; a removed row disappears', async () => {
    rows = [row({ id: 1, title: 'First' })]
    await show()
    emit('downloads.updated', row({ id: 2, title: 'Second', state: 'waiting' }))
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    emit('downloads.removed', { id: 1 })
    expect(screen.queryByText('First')).toBeNull()
    expect(screen.getByText('Second')).toBeTruthy()
    emit('downloads.removed', { id: 2 })
    expect(screen.getByText('Nothing here yet. Go find something good!')).toBeTruthy()
  })

  it('pausing from the keyboard-free event path flips the buttons and the word', async () => {
    rows = [row({ id: 1, title: 'Flip' })]
    await show()
    emit('downloads.updated', row({ id: 1, title: 'Flip', state: 'paused' }))
    expect(within(rowOf('Flip')).getByText('Paused')).toBeTruthy()
    expect(buttons(rowOf('Flip'))[0]).toBe('Resume this download')
  })

  it('events arriving before the list lands are newer than the list', async () => {
    holdList = true
    await show()
    emit('downloads.updated', row({ id: 1, title: 'Fresh', progress: 0.9 }))
    emit('downloads.updated', row({ id: 3, title: 'Brand new' }))
    emit('downloads.removed', { id: 2 })
    await waitFor(() => expect(listResolver).not.toBeNull())
    await act(async () => {
      listResolver!([row({ id: 1, title: 'Fresh', progress: 0.2 }), row({ id: 2, title: 'Gone' })])
    })
    expect(within(rowOf('Fresh')).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('90')
    expect(screen.queryByText('Gone')).toBeNull()
    expect(screen.getByText('Brand new')).toBeTruthy()
  })

  it('stops listening when the screen closes', async () => {
    const view = await show()
    const count = () => [...listeners.values()].reduce((n, s) => n + s.size, 0)
    expect(count()).toBeGreaterThan(0)
    view.unmount()
    expect(count()).toBe(0)
  })

  it('a failed first load says so instead of claiming the list is empty', async () => {
    failing.add('downloads.list')
    render(
      <Shell>
        <Downloads />
      </Shell>
    )
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByText('Nothing here yet. Go find something good!')).toBeNull()
  })
})

describe('hover note', () => {
  it('appears after 0.6 s of hover, not before, and goes away on leave and on click', async () => {
    vi.useFakeTimers()
    rows = [row({ id: 1, title: 'Hov', state: 'done' })]
    holdList = false
    render(
      <Shell>
        <Downloads />
      </Shell>
    )
    await act(async () => {})
    const open = screen.getByRole('button', { name: 'Open folder' })
    fireEvent.mouseEnter(open)
    act(() => void vi.advanceTimersByTime(HOVER_NOTE_MS - 1))
    expect(screen.queryByRole('tooltip')).toBeNull()
    act(() => void vi.advanceTimersByTime(1))
    expect(screen.getByRole('tooltip').textContent).toContain('Open folder')
    fireEvent.mouseLeave(open)
    expect(screen.queryByRole('tooltip')).toBeNull()

    fireEvent.mouseEnter(open)
    fireEvent.mouseLeave(open)
    act(() => void vi.advanceTimersByTime(HOVER_NOTE_MS * 2))
    expect(screen.queryByRole('tooltip')).toBeNull()

    fireEvent.mouseEnter(open)
    act(() => void vi.advanceTimersByTime(HOVER_NOTE_MS))
    fireEvent.click(open)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
})

describe('the language step of a finished film or episode', () => {
  const track = (index: number, kind: 'video' | 'audio' | 'subtitle', language: string | null, over: { title?: string; default?: boolean } = {}) => ({
    index,
    kind,
    language,
    codec: 'x',
    title: over.title ?? null,
    channels: null,
    default: over.default ?? false,
    forced: false
  })
  const choice = (over: Record<string, unknown> = {}) => ({
    downloadId: 7,
    itemId: 70,
    title: 'Breaking Bad S01E01',
    fileName: 'Breaking Bad - S01E01.mkv',
    sizeBytes: 1_500_000_000,
    tracks: [track(0, 'video', null), track(1, 'audio', 'en'), track(2, 'audio', 'it', { default: true }), track(3, 'subtitle', 'en'), track(4, 'subtitle', 'it')],
    keep: [1, 3],
    asked: { audio: [{ lang: 'en', need: 'must' }, { lang: 'fr', need: 'nice' }], playsFirst: 'en', subtitles: ['en'] },
    original: null,
    sameIn: 0,
    sharing: false,
    lowSpace: false,
    renames: false,
    names: {},
    ...over
  })
  type Step = NonNullable<DownloadRow['extraLanguages']>
  const finished = (step: Partial<Step> = {}, progress = 0.9) =>
    row({
      id: 7,
      title: 'Breaking Bad S01E01',
      media: 'tv',
      state: 'done',
      progress,
      stage: null,
      finishedAt: 'now',
      extraLanguages: { state: 'offer', progress: 0, failure: null, askAt: null, drops: ['it'], renames: false, ...step }
    })
  const TITLE = 'Breaking Bad S01E01 is ready. Keep which languages?'

  function showWithWindow() {
    render(
      <Shell>
        <Downloads />
        <TracksWindow />
      </Shell>
    )
    return screen.findByRole('dialog', { name: TITLE })
  }

  it('asks by itself, ticks what the download asked for, and sends what stays ticked', async () => {
    rows = [finished()]
    answers.set('downloads.tracks', choice())
    const dialog = await showWithWindow()
    expect(within(dialog).getByText('English (must, plays first) · Français (nice to have) · English subtitles')).toBeTruthy()
    expect(within(dialog).getByText('English · Italiano · subtitles in English and Italiano')).toBeTruthy()
    expect(within(dialog).getByText(/Français was nice to have and this copy does not have it\. Nothing is missing that you required\./)).toBeTruthy()
    const spoken = within(dialog).getByRole('region', { name: 'Spoken languages' })
    const english = within(spoken).getByRole<HTMLInputElement>('checkbox', { name: /English.*asked for · plays first/ })
    expect(english.checked).toBe(true)
    expect(within(spoken).getByRole<HTMLInputElement>('checkbox', { name: /Italiano.*not asked for/ }).checked).toBe(false)

    // Unticking every spoken language is refused.
    fireEvent.click(english)
    expect(within(dialog).getByRole('alert').textContent).toBe('Keep at least one spoken language.')
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Remove what is not ticked' }).disabled).toBe(true)
    fireEvent.click(english)

    // Main moves the row on to removing before the call answers: the window closes.
    followUps.set('downloads.keepTracks', () => emit('downloads.updated', finished({ state: 'working', progress: 0 })))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove what is not ticked' }))
    await waitFor(() => expect(calls.some(([m]) => m === 'downloads.keepTracks')).toBe(true))
    const sent = calls.find(([m]) => m === 'downloads.keepTracks')![1] as { id: number; itemId: number; keep: number[]; sameForOthers: boolean }
    expect({ ...sent, keep: [...sent.keep].sort() }).toEqual({ id: 7, itemId: 70, keep: [1, 3], sameForOthers: false })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(within(rowOf('Breaking Bad S01E01')).getByText('Removing languages')).toBeTruthy()
  })

  it('names an original language the app has no choice for, and tells the other spoken languages apart', async () => {
    rows = [finished()]
    answers.set(
      'downloads.tracks',
      choice({
        tracks: [track(0, 'video', null), track(1, 'audio', 'ja'), track(2, 'audio', 'it'), track(3, 'subtitle', 'en')],
        keep: [1, 3],
        asked: { audio: [{ lang: 'original', need: 'must' }], playsFirst: 'original', subtitles: ['en'] },
        original: 'ja'
      })
    )
    const dialog = await showWithWindow()
    expect(within(dialog).getByText('日本語 (must, plays first) · English subtitles')).toBeTruthy()
    const spoken = within(dialog).getByRole('region', { name: 'Spoken languages' })
    expect(within(spoken).getByRole<HTMLInputElement>('checkbox', { name: /日本語.*asked for · plays first/ }).checked).toBe(true)
    expect(within(spoken).getByRole<HTMLInputElement>('checkbox', { name: /Italiano.*not asked for/ }).checked).toBe(false)
  })

  it('says when a required language is missing', async () => {
    rows = [finished()]
    answers.set('downloads.tracks', choice({ asked: { audio: [{ lang: 'en', need: 'nice' }, { lang: 'de', need: 'must' }], playsFirst: 'de', subtitles: [] } }))
    const dialog = await showWithWindow()
    expect(within(dialog).getByText('This copy does not have Deutsch, which you required.')).toBeTruthy()
  })

  it('cannot be closed without an answer: Escape and a click outside leave it open', async () => {
    rows = [finished()]
    answers.set('downloads.tracks', choice())
    const dialog = await showWithWindow()
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.mouseDown(dialog.parentElement!)
    expect(screen.getByRole('dialog', { name: TITLE })).toBe(dialog)
    expect(calls.some(([m]) => m === 'downloads.keepAllTracks' || m === 'downloads.keepTracks' || m === 'downloads.askTracks')).toBe(false)
  })

  it('"Ask me later" puts the question aside: the window closes and the row says when it comes back', async () => {
    rows = [finished()]
    answers.set('downloads.tracks', choice())
    const dialog = await showWithWindow()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ask me later' }))
    await waitFor(() => expect(calls).toContainEqual(['downloads.askTracks', { id: 7, later: true }]))
    expect(calls.some(([m]) => m === 'downloads.keepAllTracks' || m === 'downloads.keepTracks')).toBe(false)
    emit('downloads.updated', finished({ askAt: Date.now() + 30 * 60_000 }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(within(rowOf('Breaking Bad S01E01')).getByText('The file also holds Italiano. Asking you again in 30 minutes.')).toBeTruthy()

    // Main clears the snooze after 30 minutes: the window opens again by itself.
    emit('downloads.updated', finished())
    expect(await screen.findByRole('dialog', { name: TITLE })).toBeTruthy()
  })

  it('while it waits, the row stops at 90 %, says so in grey, and "Choose languages" opens the window now', async () => {
    rows = [finished({ askAt: Date.now() + 10 * 60_000, drops: ['it', 'es'] })]
    answers.set('downloads.tracks', choice())
    await show()
    const li = rowOf('Breaking Bad S01E01')
    expect(li.className).toContain('s-Paused')
    expect(within(li).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('90')
    expect(within(li).getByText('90%')).toBeTruthy()
    expect(within(li).getByText('Downloaded, waiting for you')).toBeTruthy()
    expect(within(li).getByText('The file also holds Español and Italiano. Asking you again in 10 minutes.')).toBeTruthy()
    expect(within(li).queryByText('Complete!')).toBeNull()
    // Not finished yet: it cannot be cleared, alone or with the finished ones.
    expect(within(li).queryByRole('button', { name: /Clear from the list/ })).toBeNull()
    expect((screen.getByRole('button', { name: 'Clear finished' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByLabelText('Summary').textContent).toBe('1 paused')

    calls.length = 0
    fireEvent.click(within(li).getByRole('button', { name: 'Choose languages' }))
    await waitFor(() => expect(calls).toEqual([['downloads.askTracks', { id: 7, later: false }]]))
  })

  it('"Choose languages" asks main again when the question could not be fetched before', async () => {
    rows = [finished()]
    failing.add('downloads.tracks')
    render(
      <Shell>
        <Downloads />
        <TracksWindow />
      </Shell>
    )
    await waitFor(() => expect(calls.filter(([m]) => m === 'downloads.tracks')).toHaveLength(1))
    expect(screen.queryByRole('dialog')).toBeNull()

    // The row does not change; the button alone brings the window.
    answers.set('downloads.tracks', choice())
    fireEvent.click(within(rowOf('Breaking Bad S01E01')).getByRole('button', { name: 'Choose languages' }))
    expect(await screen.findByRole('dialog', { name: TITLE })).toBeTruthy()
    expect(calls.filter(([m]) => m === 'downloads.tracks')).toHaveLength(2)
  })

  it('while languages are removed the row reads "Removing languages" between 90 and 100 %, then Complete', async () => {
    rows = [finished({ state: 'working', progress: 0.4, drops: ['it', 'es'], renames: true }, 0.94)]
    await show()
    const li = rowOf('Breaking Bad S01E01')
    expect(within(li).getByText('Removing languages')).toBeTruthy()
    expect(within(li).getByText('94%')).toBeTruthy()
    expect(within(li).getByText('Español, Italiano · naming the kept tracks')).toBeTruthy()
    expect(within(li).queryByText('Complete!')).toBeNull()
    emit('downloads.updated', row({ id: 7, title: 'Breaking Bad S01E01', media: 'tv', state: 'done', progress: 1, stage: null }))
    expect(within(li).getByText('Complete!')).toBeTruthy()
    expect(within(li).getByText('100%')).toBeTruthy()
  })

  it('shows the clear names, and "Leave the file as it is" answers for the whole season when ticked', async () => {
    rows = [finished({ drops: [], renames: true })]
    answers.set(
      'downloads.tracks',
      choice({
        tracks: [track(0, 'video', null), track(1, 'audio', 'en', { title: 'DDP5.1 Atmos', default: true })],
        keep: [1],
        sameIn: 5,
        renames: true,
        names: { 1: 'English 5.1' }
      })
    )
    const dialog = await showWithWindow()
    expect(within(dialog).getByText('Some tracks in Breaking Bad - S01E01.mkv have unclear names. Check the languages below: each track gets a clear name, and nothing else changes.')).toBeTruthy()
    expect(within(dialog).getByRole('checkbox', { name: /will be named “English 5\.1” · was “DDP5\.1 Atmos”/ })).toBeTruthy()
    expect(within(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'Do the same for the 5 other episodes with the same languages' }).checked).toBe(true)
    expect(within(dialog).getByRole('button', { name: 'Give the tracks clear names' })).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Leave the file as it is' }))
    await waitFor(() => expect(calls.some(([m]) => m === 'downloads.keepAllTracks')).toBe(true))
    expect(calls.find(([m]) => m === 'downloads.keepAllTracks')![1]).toEqual({ id: 7, itemId: 70, sameForOthers: true })
  })
})

describe('music lists', () => {
  const NONE: ListCounts = {
    total: 0, matching: 0, busy: 0, found: 0, close: 0, ytm: 0, notFound: 0, have: 0, failed: 0,
    sending: 0, added: 0, downloading: 0, needsYou: 0, noCopy: 0, later: 0, notAdded: 0
  }
  const summary = (id: number, over: Partial<ListSummary> = {}, counts: Partial<ListCounts> = {}): ListSummary => ({
    id,
    kind: 'playlist',
    source: 'spotify',
    name: `List ${id}`,
    createdAt: id,
    settled: false,
    counts: { ...NONE, ...counts },
    ...over
  })

  it('shows the lists under way and the ones left with something to do, newest first, in a set order', async () => {
    lists = [
      summary(1, { name: 'Road trip' }, { added: 61, downloading: 12, needsYou: 4, notFound: 3 }),
      summary(2, { name: 'All done', settled: true }, { added: 20 }),
      summary(3, { name: 'Gym', settled: true }, { added: 2, noCopy: 1 }),
      summary(4, { name: 'Checked', settled: true }, { found: 81, notFound: 2 }),
      summary(5, { name: 'One song', kind: 'song', settled: true }, { found: 1 })
    ]
    await show()
    const items = (await screen.findByRole('heading', { name: 'Lists' })).closest('section')!.querySelectorAll('li')
    expect([...items].map((li) => within(li).getAllByRole('button')[0]!.textContent)).toEqual([
      'Checked: 81 ready to download · 2 not found',
      'Gym: 2 added · 1 with no copy',
      'Road trip: 61 added · 12 downloading · 4 need you · 3 not found'
    ])
  })

  it('follows main’s changes, opens a list on its own tab, and forgets one on request', async () => {
    lists = [summary(1, { name: 'Road trip' }, { matching: 3 })]
    await show()
    await screen.findByText('Road trip: 3 being looked for')

    emit('lists.changed', summary(2, { name: 'Spotify import', kind: 'file' }, { sending: 2 }))
    emit('lists.changed', summary(1, { name: 'Road trip' }, { added: 3, downloading: 3 }))
    expect(screen.getByText('Road trip: 3 added · 3 downloading')).toBeTruthy()

    fireEvent.click(screen.getByText('Spotify import: 2 being added'))
    expect(screen.getByTestId('place').dataset.screen).toBe('import')
    expect(screen.getByTestId('place').dataset.params).toBe('{"list":2}')

    calls.length = 0
    fireEvent.click(within(screen.getByText('Road trip: 3 added · 3 downloading').closest('li')!).getByRole('button', { name: 'Forget' }))
    await waitFor(() => expect(calls).toEqual([['lists.remove', { id: 1 }]]))
    emit('lists.removed', { id: 1 })
    expect(screen.queryByText(/Road trip/)).toBeNull()
  })
})
