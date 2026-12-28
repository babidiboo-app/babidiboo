import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AppError } from '@shared/errors'
import type { EventMap } from '@shared/ipc/events'
import type { GrabOutcome, GrabTarget, ListFilters, ListWants, ReleaseJoin, ReleaseList, ReleaseRow } from '@shared/types'
import { interactiveParams } from '../../components/media'
import { useNav } from '../../app/nav'
import { fakeMain, movieHit, renderScreens } from '../../test/harness'

const target: GrabTarget = { kind: 'movie', tmdbId: 2 }
const row = (over: Partial<ReleaseRow>): ReleaseRow => ({
  id: 'a', media: 'video', source: 'torrent', qualityLabel: '1080p', codec: null, guessedCodec: null, qualityPips: 4, smallerFile: false, becomesMp3: false,
  sizeBytes: 6_200_000_000, languages: ['en'], languageGuess: null, resolution: '1080p', missingMust: [], trust: 'veryPopular', trustPips: 3, best: false, downloaded: false, version: null,
  rawName: 'Dune.Part.Two.2024.1080p.BluRay.x264-GRP', site: 'SomeSite', ...over
})
const list = (rows: ReleaseRow[], over: Partial<ReleaseList> = {}): ReleaseList => ({
  target, title: 'Dune: Part Two', rows, bestId: rows.find((r) => r.best)?.id ?? null, waiting: [], sites: [], filters: null, ...over
})

/** Opens the Interactive list from the Movies results, the way a user does. */
async function openList(handlers: Parameters<typeof fakeMain>[0], language: 'en' | 'fr' = 'en') {
  const main = fakeMain({ 'movies.search': () => [movieHit({ tmdbId: 2, title: 'Dune: Part Two' })], ...handlers })
  renderScreens('movies', language)
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'dune' } })
  fireEvent.click(screen.getByRole('button', { name: language === 'en' ? 'Search' : 'Chercher' }))
  fireEvent.click(await screen.findByRole('button', { name: /^Interactive|^Interactif/ }))
  return main
}

describe('Interactive list', () => {
  it('lists the copies best first in plain words, and asks main for exactly that target', async () => {
    const main = await openList({
      'releases.list': () =>
        list([
          row({ id: 'best', best: true, qualityLabel: '4K HDR', sizeBytes: 12_400_000_000 }),
          row({ id: 'hevc', qualityLabel: '1080p', smallerFile: true, trust: 'popular', trustPips: 2 }),
          row({ id: 'risk', qualityLabel: '720p', sizeBytes: 900_000_000, trust: 'risky', trustPips: 0 })
        ])
    })
    await screen.findByText('4K HDR')
    expect(main.payloads('releases.list')).toEqual([{ target }])
    expect(screen.getByText('For Dune: Part Two. The best one is on top.')).toBeTruthy()

    const rows = [...document.querySelectorAll<HTMLElement>('.shop-r')]
    expect(rows).toHaveLength(3)
    expect(within(rows[0]!).getByText('Best match')).toBeTruthy()
    expect(within(rows[0]!).getByText('12.4 GB')).toBeTruthy()
    expect(within(rows[0]!).getByText('Very popular')).toBeTruthy()
    expect(within(rows[1]!).getByText('same video quality, less space')).toBeTruthy()
    expect(within(rows[1]!).getByText('Popular')).toBeTruthy()
    expect(within(rows[2]!).getByText('900 MB')).toBeTruthy()
    expect(within(rows[2]!).getByText('Risky')).toBeTruthy()
    expect(within(rows[1]!).queryByText('Best match')).toBeNull()
  })

  it('tags each copy of another version with its name; the standard version carries no tag', async () => {
    await openList({
      'releases.list': () =>
        list([
          row({ id: 'ext', best: true, version: 'extended' }),
          row({ id: 'dc', version: 'directorsCut' }),
          row({ id: 'std', version: 'standard' })
        ])
    })
    await screen.findByText('Extended')
    const [ext, dc, std] = [...document.querySelectorAll<HTMLElement>('.shop-r')]
    expect(within(ext!).getByText('Extended')).toBeTruthy()
    expect(within(dc!).getByText("Director's Cut")).toBeTruthy()
    expect(std!.querySelector('.chip.kind')).toBeNull()
    expect(screen.queryByText('Several versions', { exact: false })).toBeNull()
  })

  it('always shows the language column, with a flag and the language’s own name; MULTi shows both', async () => {
    await openList({
      'releases.list': () => list([row({ id: 'a', best: true, languages: ['fr', 'en'] }), row({ id: 'b', languages: ['en'] })])
    })
    await screen.findByText('Language')
    const [first, second] = [...document.querySelectorAll<HTMLElement>('.shop-r')]
    expect(first!.querySelector('.l')!.textContent).toBe('English+ Français')
    expect(first!.querySelectorAll('img.flag')).toHaveLength(2)
    expect(within(second!).getByText('English')).toBeTruthy()
  })

  it('names each language in its own words for a French user too', async () => {
    await openList({ 'releases.list': () => list([row({ id: 'a', best: true })]) }, 'fr')
    await screen.findByText('Langue')
    expect(screen.getByText('English')).toBeTruthy()
    expect(screen.getByText('6,2 Go')).toBeTruthy()
  })

  it('a copy that does not say what it speaks reads "Not stated", with its likely language and why', async () => {
    await openList({
      'releases.list': () =>
        list(
          [
            row({ id: 'site', best: true, site: 'YggTorrent', languages: null, languageGuess: [{ lang: 'fr', chance: 0.8, reasons: ['site'] }] }),
            row({ id: 'orig', languages: null, languageGuess: [{ lang: 'en', chance: 0.6, reasons: ['original'] }] }),
            row({ id: 'none', languages: null, languageGuess: null })
          ],
          { filters: { defaults: { resolution: null, spoken: null }, wants: { resolution: null, spoken: null }, originalLanguage: 'en' } }
        )
    })
    await screen.findByText('Language')
    const [site, orig, none] = [...document.querySelectorAll<HTMLElement>('.shop-r')]
    expect(within(site!).getByText('Not stated')).toBeTruthy()
    expect(within(site!).getByText('probably Français')).toBeTruthy()
    expect(within(site!).getByText('YggTorrent is a site in Français')).toBeTruthy()
    expect(within(orig!).getByText('probably English')).toBeTruthy()
    expect(within(orig!).getByText('the film was made in it')).toBeTruthy()
    expect(within(none!).getByText('Not stated')).toBeTruthy()
    expect(within(none!).queryByText(/probably/)).toBeNull()
  })

  it('details arrow reveals the raw name, and hides it again; the site has its own column', async () => {
    await openList({ 'releases.list': () => list([row({ id: 'a', best: true })]) })
    await screen.findByText('Best match')
    expect(screen.queryByText('Dune.Part.Two.2024.1080p.BluRay.x264-GRP')).toBeNull()
    const toggle = screen.getByRole('button', { name: 'Details' })
    fireEvent.click(toggle)
    expect(screen.getByText('Dune.Part.Two.2024.1080p.BluRay.x264-GRP')).toBeTruthy()
    expect(screen.getAllByText('SomeSite')).toHaveLength(1)
    fireEvent.click(toggle)
    expect(screen.queryByText('Dune.Part.Two.2024.1080p.BluRay.x264-GRP')).toBeNull()
    expect(screen.getByText('SomeSite')).toBeTruthy()
  })

  it('writes the video format in brackets beside the resolution, and the resolution alone when the name does not say', async () => {
    await openList({
      'releases.list': () =>
        list([
          row({ id: 'hevc', best: true, codec: 'hevc', smallerFile: true }),
          row({ id: 'avc', codec: 'h264' }),
          row({ id: 'none', codec: null, qualityLabel: '720p' })
        ])
    })
    expect(await screen.findByText('1080p (HEVC)')).toBeTruthy()
    expect(screen.getByText('1080p (H.264)')).toBeTruthy()
    expect(screen.getByText('720p')).toBeTruthy()
  })

  it('marks a format we only guess with a question mark, a quieter row and a tooltip saying why; a named format is never marked', async () => {
    await openList({
      'releases.list': () =>
        list([
          row({ id: 'sure', best: true, codec: 'hevc' }),
          row({ id: 'g1', qualityLabel: '1080p', guessedCodec: { codec: 'hevc', confidence: 'high' } }),
          row({ id: 'g2', qualityLabel: '720p', guessedCodec: { codec: 'h264', confidence: 'medium' } })
        ])
    })
    const high = await screen.findByText('(HEVC?)')
    expect(high.getAttribute('title')).toBe('Our guess from the size: the name does not say, but a copy this size is usually HEVC.')
    expect(screen.getByText('(H.264?)').getAttribute('title')).toBe('A close call: the name does not say, and this size could be H.264.')
    const rows = [...document.querySelectorAll<HTMLElement>('.shop-r')]
    expect(rows.map((r) => r.classList.contains('guess'))).toEqual([false, true, true])
    expect(rows[0]!.textContent).not.toContain('?')
  })

  it('marks a music format we only guess the same way', async () => {
    await openList({
      'releases.list': () => list([row({ id: 'm', media: 'music', qualityLabel: '', codec: null, guessedMusic: 'mp3_320' })])
    })
    const guess = await screen.findByText('(MP3 320?)')
    expect(guess.getAttribute('title')).toBe('Our guess from the size and the length: the name does not say, but it is probably MP3 320.')
    expect(guess.closest('.shop-r')?.classList.contains('guess')).toBe(true)
    expect(guess.parentElement?.textContent).toBe('Format not stated (MP3 320?)')
  })

  it('shows the site every copy was found on in a Site column', async () => {
    await openList({
      'releases.list': () => list([row({ id: 'a', best: true, site: 'YTS' }), row({ id: 'b', site: '1337x' })])
    })
    expect(await screen.findByRole('button', { name: 'Sort by: Site' })).toBeTruthy()
    const rows = [...document.querySelectorAll<HTMLElement>('.shop-r')]
    expect(within(rows[0]!).getByText('YTS')).toBeTruthy()
    expect(within(rows[1]!).getByText('1337x')).toBeTruthy()
  })

  it('downloads with a small icon button that has an accessible name and works from the keyboard', async () => {
    const main = await openList({
      'releases.list': () => list([row({ id: 'a', best: true })]),
      'grab.pick': () => ({ status: 'queued', title: 'Dune: Part Two (2024)', downloadIds: [3] })
    })
    await screen.findByText('Best match')
    const button = screen.getByRole('button', { name: 'Download this copy' })
    expect(button.getAttribute('title')).toBe('Download this copy')
    expect(button.textContent).toBe('')
    expect(button.querySelector('svg')).toBeTruthy()
    button.focus()
    expect(document.activeElement).toBe(button)
    fireEvent.click(button)
    await waitFor(() => expect(main.payloads('grab.pick')).toEqual([{ target, releaseId: 'a' }]))
  })

  describe('sorting by a column heading', () => {
    const ids = () => [...document.querySelectorAll<HTMLElement>('.shop-r')].map((r) => r.querySelector('.q b')!.textContent)
    const rows = () =>
      list([
        row({ id: 'best', best: true, qualityLabel: '1080p', codec: 'hevc', qualityPips: 3, sizeBytes: 1_500_000_000, trust: 'veryPopular', trustPips: 3, site: 'YTS' }),
        row({ id: 'big', qualityLabel: '4K', codec: 'h264', qualityPips: 4, sizeBytes: 4_000_000_000, trust: 'few', trustPips: 1, site: 'Zooqle' }),
        row({ id: 'small', qualityLabel: '720p', qualityPips: 2, sizeBytes: 800_000_000, trust: 'popular', trustPips: 2, site: '1337x' }),
        row({ id: 'nosize', qualityLabel: '480p', qualityPips: 1, sizeBytes: null, trust: 'risky', trustPips: 0, site: 'Torlock' })
      ])
    const heading = (name: string) => screen.getByRole('button', { name: `Sort by: ${name}` })
    const open = async () => {
      await openList({ 'releases.list': rows })
      await screen.findByText('Best match')
    }
    const app = ['1080p (HEVC)', '4K (H.264)', '720p', '480p']

    it('starts in the app’s own order with no sort marked', async () => {
      await open()
      expect(ids()).toEqual(app)
      expect(document.querySelector('.shl.on')).toBeNull()
      expect(heading('Size').getAttribute('aria-pressed')).toBe('false')
    })

    it('quality: best first, then reversed, then back to the app’s order', async () => {
      await open()
      fireEvent.click(heading('Quality'))
      expect(ids()).toEqual(['4K (H.264)', '1080p (HEVC)', '720p', '480p'])
      expect(heading('Quality').getAttribute('aria-pressed')).toBe('true')
      expect(screen.getByText('For Dune: Part Two. Sorted by “Quality”. The best match stays marked.')).toBeTruthy()
      fireEvent.click(heading('Quality'))
      expect(ids()).toEqual(['480p', '720p', '1080p (HEVC)', '4K (H.264)'])
      fireEvent.click(heading('Quality'))
      expect(ids()).toEqual(app)
      expect(document.querySelector('.shl.on')).toBeNull()
      expect(screen.getByText('For Dune: Part Two. The best one is on top.')).toBeTruthy()
    })

    it('size: smallest first, copies without a size stay last both ways', async () => {
      await open()
      fireEvent.click(heading('Size'))
      expect(ids()).toEqual(['720p', '1080p (HEVC)', '4K (H.264)', '480p'])
      fireEvent.click(heading('Size'))
      expect(ids()).toEqual(['4K (H.264)', '1080p (HEVC)', '720p', '480p'])
      fireEvent.click(heading('Size'))
      expect(ids()).toEqual(app)
    })

    it('trust: most sharers first, then reversed', async () => {
      await open()
      fireEvent.click(heading('Trust'))
      expect(ids()).toEqual(['1080p (HEVC)', '720p', '4K (H.264)', '480p'])
      fireEvent.click(heading('Trust'))
      expect(ids()).toEqual(['480p', '4K (H.264)', '720p', '1080p (HEVC)'])
    })

    it('site: A to Z, then reversed', async () => {
      await open()
      fireEvent.click(heading('Site'))
      expect(ids()).toEqual(['720p', '480p', '1080p (HEVC)', '4K (H.264)'])
      fireEvent.click(heading('Site'))
      expect(ids()).toEqual(['4K (H.264)', '1080p (HEVC)', '480p', '720p'])
    })

    it('another heading starts over at its own first direction, and the arrow follows the active one', async () => {
      await open()
      fireEvent.click(heading('Size'))
      fireEvent.click(heading('Size'))
      fireEvent.click(heading('Quality'))
      expect(ids()).toEqual(['4K (H.264)', '1080p (HEVC)', '720p', '480p'])
      expect(document.querySelectorAll('.shl.on')).toHaveLength(1)
      expect(heading('Size').getAttribute('aria-pressed')).toBe('false')
      expect(heading('Quality').querySelector('svg')).toBeTruthy()
      expect(heading('Size').querySelector('svg')).toBeNull()
    })

    it('keeps the Best match marker on the app’s pick wherever it lands', async () => {
      await open()
      fireEvent.click(heading('Size'))
      const marked = [...document.querySelectorAll<HTMLElement>('.shop-r')].filter((r) => within(r).queryByText('Best match'))
      expect(marked).toHaveLength(1)
      expect(marked[0]!.querySelector('.q b')!.textContent).toBe('1080p (HEVC)')
      expect(document.querySelector('.shop-r.best')).toBe(marked[0])
    })

    it('headings are real buttons, so Enter and Space work from the keyboard', async () => {
      await open()
      const size = heading('Size')
      size.focus()
      expect(document.activeElement).toBe(size)
      expect(size.tagName).toBe('BUTTON')
    })
  })

  it('picking a row sends that release for that target, says so and marks the row Downloaded once it is done', async () => {
    const main = await openList({
      'releases.list': () => list([row({ id: 'best', best: true }), row({ id: 'other', qualityLabel: '720p' })]),
      'grab.pick': () => ({ status: 'queued', title: 'Dune: Part Two (2024)', downloadIds: [3] })
    })
    await screen.findByText('720p')
    const other = [...document.querySelectorAll<HTMLElement>('.shop-r')][1]!
    expect(within(other).queryByText('Downloaded')).toBeNull()
    fireEvent.click(within(other).getByRole('button', { name: 'Download this copy' }))

    await screen.findByText('Added “Dune: Part Two (2024)”.')
    expect(main.payloads('grab.pick')).toEqual([{ target, releaseId: 'other' }])
    // Queued is not downloaded: the mark waits for the download to finish, then matches older ones.
    expect(within(other).queryByText('Downloaded')).toBeNull()
    act(() =>
      main.emit('downloads.updated', {
        id: 3, title: 'Dune: Part Two (2024)', media: 'movie', artwork: null, state: 'done', progress: 1, stage: null, speed: null, eta: null, giveUpAt: null, nextCopy: false,
        target, items: [{ kind: 'movie', tmdbId: 2 }], service: null, failure: null, destPath: null, createdAt: '', finishedAt: 'now', extraLanguages: null, languages: null, brokenCopy: false, pictureFix: null, loginAsked: false
      })
    )
    await within(other).findByText('Downloaded')
    expect(within([...document.querySelectorAll<HTMLElement>('.shop-r')][0]!).queryByText('Downloaded')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'See Downloads' }))
    expect(screen.getByTestId('place').textContent).toBe('downloads|downloads')
  })

  it('the pressed copy turns into a busy mark and then its live status; the other copies wait, and nothing is sent twice', async () => {
    let release: (o: GrabOutcome) => void = () => undefined
    const main = await openList({
      'releases.list': () => list([row({ id: 'best', best: true }), row({ id: 'other', qualityLabel: '720p' })]),
      'grab.pick': () => new Promise<GrabOutcome>((resolve) => (release = resolve))
    })
    await screen.findByText('720p')
    const rows = () => [...document.querySelectorAll<HTMLElement>('.shop-r')]
    fireEvent.click(within(rows()[1]!).getByRole('button', { name: 'Download this copy' }))
    const busy = await within(rows()[1]!).findByRole('button', { name: 'Working on it…' })
    expect(busy.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(busy)
    fireEvent.click(within(rows()[0]!).getByRole('button', { name: 'Download this copy' }))
    expect(main.payloads('grab.pick')).toHaveLength(1)
    release({ status: 'queued', title: 'Dune: Part Two (2024)', downloadIds: [3] })
    await screen.findByText('Added “Dune: Part Two (2024)”.')
    expect(main.payloads('grab.pick')).toHaveLength(1)
  })

  it('a copy downloaded before carries the mark from the start', async () => {
    await openList({ 'releases.list': () => list([row({ id: 'a', best: true, downloaded: true })]) })
    await screen.findByText('Downloaded')
  })

  it('a pick that fails leaves the row unmarked and says why', async () => {
    await openList({
      'releases.list': () => list([row({ id: 'a', best: true })]),
      'grab.pick': () => {
        throw new AppError('NETWORK', 'x')
      }
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Download this copy' }))
    await screen.findByText(/could not reach the internet/)
    expect(screen.queryByText('Downloaded')).toBeNull()
  })

  it('says so when no copies were found, and when the search fails it can try again', async () => {
    let n = 0
    await openList({
      'releases.list': () => {
        if (n++ === 0) throw new AppError('SERVICE_BUSY', 'x')
        return list([])
      }
    })
    await screen.findByText(/busy right now/)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText('I found no copies of this.')
  })

  it('Back goes to the screen that opened it', async () => {
    await openList({ 'releases.list': () => list([row({ id: 'a', best: true })]) })
    await screen.findByText('Best match')
    fireEvent.click(screen.getByRole('button', { name: 'Back to movie results' }))
    await screen.findByRole('article')
    expect(screen.getByTestId('place').textContent).toBe('movies|movies')
  })

  describe('music copies', () => {
    it('names the source instead of a language, with the lossless note on FLAC', async () => {
      const albumTarget: GrabTarget = { kind: 'album', albumId: '11111111-1111-1111-1111-111111111111' }
      const main = fakeMain({
        'releases.list': () =>
          list(
            [
              row({ id: 'yt', media: 'music', source: 'youtubeMusic', qualityLabel: 'MP3 320', trust: null, trustPips: 0, sizeBytes: 88_000_000, best: true }),
              row({ id: 'fl', media: 'music', source: 'torrent', qualityLabel: 'FLAC (lossless)', becomesMp3: true, sizeBytes: 350_000_000 })
            ],
            { target: albumTarget, title: 'Meteora' }
          )
      })
      function Opener() {
        const nav = useNav()
        return <button onClick={() => nav.go('interactive', interactiveParams(albumTarget, { title: 'Meteora', from: 'album' }))}>open</button>
      }
      renderScreens('music', 'en', <Opener />)
      fireEvent.click(screen.getByText('open'))
      await screen.findByText('MP3 320')
      expect(main.payloads('releases.list')).toEqual([{ target: albumTarget }])
      expect(screen.getByText('YouTube Music')).toBeTruthy()
      expect(screen.getByText('Torrent')).toBeTruthy()
      expect(screen.getByText('becomes MP3 320')).toBeTruthy()
      expect(screen.getByText('88 MB')).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Back to the album' })).toBeTruthy()
      await waitFor(() => expect(screen.queryByText('Language')).toBeNull())
    })
  })

  describe('book copies', () => {
    const bookTarget: GrabTarget = { kind: 'book', bookId: 'ol:OL1W', language: 'fr' }
    function openBook(rows: ReleaseRow[]) {
      fakeMain({ 'releases.list': () => list(rows, { target: bookTarget, title: 'One Piece' }) })
      function Opener() {
        const nav = useNav()
        return <button onClick={() => nav.go('interactive', interactiveParams(bookTarget, { title: 'One Piece', from: 'book' }))}>open</button>
      }
      renderScreens('books', 'en', <Opener />)
      fireEvent.click(screen.getByText('open'))
    }

    it('an empty list names the language that was asked for', async () => {
      openBook([])
      await screen.findByText('I found no copies of this in French.')
    })

    it('tells copies apart by their printing, else by their name', async () => {
      const book = { media: 'book', qualityLabel: 'EPUB', resolution: null } as const
      openBook([
        row({ ...book, id: 'a', rawName: 'One Piece', printing: { publisher: 'Glénat', year: 2013, edition: null, pages: null, coverUrl: null } }),
        row({ ...book, id: 'b', rawName: 'One.Piece.T01.FRENCH' })
      ])
      await screen.findByText('Glénat · 2013')
      screen.getByText('One.Piece.T01.FRENCH')
    })
  })
})

describe('Interactive without a usable target', () => {
  it('shows a plain sentence instead of calling main', async () => {
    const main = fakeMain({})
    function Opener() {
      const nav = useNav()
      return <button onClick={() => nav.go('interactive', { target: '{"kind":"movie","tmdbId":-3}' })}>open</button>
    }
    renderScreens('music', 'en', <Opener />)
    fireEvent.click(screen.getByText('open'))
    await screen.findByText(/I do not know what to look for/)
    expect(main.calls).toHaveLength(0)
  })
})

describe('Interactive list and a site waiting for its human check', () => {
  const lime = row({ id: 'lime', best: true, qualityLabel: '720p', site: 'LimeTorrents' })
  const x = row({ id: 'x', best: true, qualityLabel: '4K HDR', site: '1337x' })
  const joined = (added = 1): ReleaseJoin => ({
    list: list([x, { ...lime, best: false }]),
    added
  })
  const check = (main: ReturnType<typeof fakeMain>, state: 'shown' | 'passed' | 'failed') =>
    act(() => main.emit('cloudflare.check', { site: '1337x', state }))

  it('says a site is waiting for the human check, and solving it adds its copies', async () => {
    await openList({ 'releases.list': () => list([lime], { waiting: ['1337x'] }) })
    await screen.findByText('720p')
    expect(screen.getByText('Still waiting for 1337x: it needs the human check. More copies may appear once it is passed.')).toBeTruthy()
  })

  it('shows the same line while a check window is open for a site the search did not name', async () => {
    const main = await openList({ 'releases.list': () => list([lime]) })
    await screen.findByText('720p')
    expect(screen.queryByText(/Still waiting for/)).toBeNull()
    check(main, 'shown')
    await screen.findByText(/Still waiting for 1337x/)
  })

  it('searches the site again when its check passes: the copies join the open list, re-ranked, with a note', async () => {
    const main = await openList({
      'releases.list': () => list([lime], { waiting: ['1337x'] }),
      'releases.join': () => joined()
    })
    await screen.findByText('720p')
    expect(screen.queryByText('4K HDR')).toBeNull()
    check(main, 'passed')

    await screen.findByText('4K HDR')
    expect(main.payloads('releases.join')).toEqual([{ target, site: '1337x' }])
    expect(main.payloads('releases.list')).toHaveLength(1)
    const rows = [...document.querySelectorAll<HTMLElement>('.shop-r')]
    expect(rows).toHaveLength(2)
    await waitFor(() => expect(within(rows[0]!).getByText('Best match')).toBeTruthy())
    expect(within(rows[0]!).getByText('4K HDR')).toBeTruthy()
    expect(within(rows[1]!).queryByText('Best match')).toBeNull()
    expect(screen.getByText('1337x joined the search')).toBeTruthy()
    expect(screen.queryByText(/Still waiting for|Still searching/)).toBeNull()
  })

  it('a pass seen only once is searched only once', async () => {
    const main = await openList({
      'releases.list': () => list([lime], { waiting: ['1337x'] }),
      'releases.join': () => joined()
    })
    await screen.findByText('720p')
    check(main, 'shown')
    check(main, 'passed')
    await screen.findByText('4K HDR')
    expect(main.payloads('releases.join')).toHaveLength(1)
  })

  it('a pass that lands before the list is there is acted on when the list arrives', async () => {
    let answer: (l: ReleaseList) => void = () => undefined
    const main = await openList({
      'releases.list': () => new Promise<ReleaseList>((resolve) => (answer = resolve)),
      'releases.join': () => joined()
    })
    await screen.findByText('Looking for copies…')
    check(main, 'passed')
    expect(main.payloads('releases.join')).toHaveLength(0)
    await act(async () => answer(list([lime], { waiting: ['1337x'] })))
    await screen.findByText('4K HDR')
    expect(main.payloads('releases.join')).toHaveLength(1)
  })

  it('a check that fails removes the line and searches nothing', async () => {
    const main = await openList({ 'releases.list': () => list([lime], { waiting: ['1337x'] }), 'releases.join': () => joined() })
    await screen.findByText(/Still waiting for 1337x/)
    check(main, 'failed')
    await waitFor(() => expect(screen.queryByText(/Still waiting for/)).toBeNull())
    expect(main.payloads('releases.join')).toHaveLength(0)
  })

  it('says so when the site joined but has nothing for this one', async () => {
    const main = await openList({
      'releases.list': () => list([lime], { waiting: ['1337x'] }),
      'releases.join': () => ({ list: list([lime]), added: 0 })
    })
    await screen.findByText('720p')
    check(main, 'passed')
    await screen.findByText('1337x joined the search, but has nothing for this one.')
  })

  it('a join that fails leaves the list as it was', async () => {
    const main = await openList({
      'releases.list': () => list([lime], { waiting: ['1337x'] }),
      'releases.join': () => {
        throw new AppError('NOT_FOUND', 'gone')
      }
    })
    await screen.findByText('720p')
    check(main, 'passed')
    await waitFor(() => expect(main.payloads('releases.join')).toHaveLength(1))
    expect(screen.getByText('720p')).toBeTruthy()
    expect(screen.queryByText('4K HDR')).toBeNull()
  })

  it('while a site is still pending: the line is at the top with the busy mark, no Best match, no claim that the best one is on top', async () => {
    await openList({ 'releases.list': () => list([lime], { waiting: ['1337x'] }) })
    await screen.findByText('720p')
    const pending = document.querySelector('.note.pending')!
    expect(pending.getAttribute('role')).toBe('status')
    expect(pending.querySelector('.busy-mark')).not.toBeNull()
    expect(pending.textContent).toContain('1337x')
    expect(document.querySelector('.shop-r')!.compareDocumentPosition(pending) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
    expect(screen.queryByText('Best match')).toBeNull()
    expect(document.querySelector('.shop-r.best')).toBeNull()
    expect(screen.queryByText(/The best one is on top/)).toBeNull()
    expect(screen.getByText('For Dune: Part Two. More copies may still arrive, so the order can change.')).toBeTruthy()
  })

  it('names the sites that are still searching while a join runs, and gives the badge back once it has answered', async () => {
    let answer: (j: ReleaseJoin) => void = () => undefined
    const main = await openList({
      'releases.list': () => list([lime], { waiting: ['1337x'] }),
      'releases.join': () => new Promise<ReleaseJoin>((resolve) => (answer = resolve))
    })
    await screen.findByText('720p')
    check(main, 'passed')
    await screen.findByText('Still searching 1337x… more copies may appear.')
    expect(screen.queryByText('Best match')).toBeNull()
    await act(async () => answer(joined()))
    await screen.findByText('Best match')
    expect(screen.queryByText(/Still searching/)).toBeNull()
    expect(screen.getByText('For Dune: Part Two. The best one is on top.')).toBeTruthy()
  })

  it('a site that failed to join counts as given up on: the badge comes back', async () => {
    const main = await openList({
      'releases.list': () => list([lime], { waiting: ['1337x'] }),
      'releases.join': () => {
        throw new AppError('NOT_FOUND', 'gone')
      }
    })
    await screen.findByText('720p')
    expect(screen.queryByText('Best match')).toBeNull()
    check(main, 'passed')
    await screen.findByText('Best match')
  })

  it('sorting a column still works while a site is pending, and says more copies may arrive', async () => {
    await openList({
      'releases.list': () =>
        list([{ ...lime, qualityPips: 2 }, row({ id: 'big', qualityLabel: '4K', qualityPips: 4, site: 'Zooqle' })], { waiting: ['1337x'] })
    })
    await screen.findByText('720p')
    const ids = () => [...document.querySelectorAll<HTMLElement>('.shop-r')].map((r) => r.querySelector('.q b')!.textContent)
    expect(ids()).toEqual(['720p', '4K'])
    fireEvent.click(screen.getByRole('button', { name: 'Sort by: Quality' }))
    expect(ids()).toEqual(['4K', '720p'])
    expect(screen.getByText('For Dune: Part Two. Sorted by “Quality”. More copies may still arrive.')).toBeTruthy()
    expect(screen.queryByText('Best match')).toBeNull()
  })
})

describe('Interactive list: how many sites have answered', () => {
  const lime = row({ id: 'lime', best: true, qualityLabel: '720p', site: 'LimeTorrents' })
  const said = (over: Partial<EventMap['grab.progress']>): EventMap['grab.progress'] => ({ target, phase: 'searching', total: 0, done: 0, searching: [], checks: [], pickAt: null, ...over })
  const segments = (root: Element) => [...root.querySelectorAll('.steps i')].map((s) => s.classList.contains('on'))
  let answer: (l: ReleaseList) => void = () => undefined
  const loading = () =>
    openList({
      'releases.list': () => new Promise<ReleaseList>((resolve) => (answer = resolve))
    })

  it('while the list loads: the busy mark, "3 of 5 sites answered", a segment per site, and who is still out', async () => {
    const main = await loading()
    const block = await waitFor(() => {
      const found = document.querySelector('.note.pending')
      expect(found).not.toBeNull()
      return found!
    })
    expect(block.getAttribute('role')).toBe('status')
    expect(block.querySelector('.busy-mark')).not.toBeNull()
    expect(within(block as HTMLElement).getByText('Looking for copies…')).toBeTruthy()
    // nothing is said before main says how many sites there are
    expect(block.querySelector('.steps')).toBeNull()
    act(() => main.emit('grab.progress', said({ total: 5, done: 3, searching: ['YTS', 'Knaben'] })))
    await within(block as HTMLElement).findByText('3 of 5 sites answered')
    expect(segments(block)).toEqual([true, true, true, false, false])
    expect(within(block as HTMLElement).getByText('Waiting for YTS, Knaben')).toBeTruthy()
    act(() => main.emit('grab.progress', said({ total: 5, done: 4, searching: ['YTS'], checks: ['1337x'] })))
    await within(block as HTMLElement).findByText('4 of 5 sites answered')
    expect(segments(block)).toEqual([true, true, true, true, false])
    expect(within(block as HTMLElement).getByText('Still waiting for 1337x: it needs the human check. More copies may appear once it is passed.')).toBeTruthy()
  })

  it('names nobody while many sites are still out, and says nothing of a count for one site', async () => {
    const main = await loading()
    await waitFor(() => expect(document.querySelector('.note.pending')).not.toBeNull())
    act(() => main.emit('grab.progress', said({ total: 5, done: 0, searching: ['a', 'b', 'c', 'd', 'e'] })))
    await screen.findByText('0 of 5 sites answered')
    expect(screen.queryByText(/Waiting for/)).toBeNull()
    act(() => main.emit('grab.progress', said({ total: 1, done: 0, searching: ['YTS'] })))
    await screen.findByText('Waiting for YTS')
    expect(screen.queryByText(/sites answered/)).toBeNull()
    expect(document.querySelector('.steps')).toBeNull()
  })

  it('once the list is there the loading block goes, and so does the count when every site has answered', async () => {
    const main = await loading()
    await waitFor(() => expect(document.querySelector('.note.pending')).not.toBeNull())
    act(() => main.emit('grab.progress', said({ total: 2, done: 1, searching: ['YTS'] })))
    await screen.findByText('1 of 2 sites answered')
    act(() => main.emit('grab.progress', said({ phase: 'over', total: 2, done: 2 })))
    await act(async () => answer(list([lime], { sites: ['LimeTorrents', 'YTS'] })))
    await screen.findByText('720p')
    expect(document.querySelector('.note.pending')).toBeNull()
    expect(screen.queryByText(/sites answered/)).toBeNull()
  })

  it('a loaded list with a site left out for its check says how many of its sites are in, and moves on as the site joins', async () => {
    let finish: (j: ReleaseJoin) => void = () => undefined
    const main = await openList({
      'releases.list': () => list([lime], { waiting: ['1337x'], sites: ['LimeTorrents', 'YTS', '1337x'] }),
      'releases.join': () => new Promise<ReleaseJoin>((resolve) => (finish = resolve))
    })
    await screen.findByText('720p')
    const block = document.querySelector('.note.pending')!
    expect(within(block as HTMLElement).getByText('2 of 3 sites answered')).toBeTruthy()
    expect(segments(block)).toEqual([true, true, false])
    // while the site is searched again it is still not in
    act(() => main.emit('cloudflare.check', { site: '1337x', state: 'passed' }))
    await screen.findByText('Still searching 1337x… more copies may appear.')
    expect(screen.getByText('2 of 3 sites answered')).toBeTruthy()
    await act(async () => finish({ list: list([lime], { sites: ['LimeTorrents', 'YTS', '1337x'] }), added: 0 }))
    await screen.findByText('Best match')
    expect(document.querySelector('.steps')).toBeNull()
  })

  it('a site given up on counts as in', async () => {
    const main = await openList({
      'releases.list': () => list([lime], { waiting: ['1337x'], sites: ['LimeTorrents', '1337x'] })
    })
    await screen.findByText('720p')
    expect(screen.getByText('1 of 2 sites answered')).toBeTruthy()
    act(() => main.emit('cloudflare.check', { site: '1337x', state: 'failed' }))
    await waitFor(() => expect(document.querySelector('.note.pending')).toBeNull())
  })
})

/** Opens the Interactive list for a TV target, the way the show page does. */
function openTv(t: GrabTarget, result: ReleaseList, language: 'en' | 'fr' = 'en', handlers: Parameters<typeof fakeMain>[0] = {}) {
  const main = fakeMain({ 'releases.list': () => result, ...handlers })
  function Opener() {
    const nav = useNav()
    return <button onClick={() => nav.go('interactive', interactiveParams(t, { title: 'The Bear', from: 'show' }))}>open</button>
  }
  renderScreens('music', language, <Opener />)
  fireEvent.click(screen.getByText('open'))
  return main
}

describe('Interactive list for TV: one list of episodes and packs', () => {
  const episodeTarget: GrabTarget = { kind: 'episode', tmdbId: 5, season: 2, episode: 3 }
  const seasonTarget: GrabTarget = { kind: 'season', tmdbId: 5, season: 2 }
  const tvList = (t: GrabTarget, rows: ReleaseRow[], bestId: string | null): ReleaseList => ({ target: t, title: 'The Bear', rows, bestId, waiting: [], sites: [], filters: null })
  const own = row({ id: 'own', qualityLabel: '720p', sizeBytes: 1_500_000_000, rawName: 'The.Bear.S02E03.720p', fit: { exact: true, holds: 'episode', seasons: [2], episodes: [3], episodeBytes: null } })
  const pack = row({ id: 'pack', qualityLabel: '1080p', sizeBytes: 2_100_000_000, rawName: 'The.Bear.S02.1080p', fit: { exact: false, holds: 'seasonPack', seasons: [2], episodes: [], episodeBytes: 210_000_000 } })
  const rows = () => [...document.querySelectorAll<HTMLElement>('.shop-r')]

  it('mixes the episode’s own copies and the packs that hold it, with one Best match; a pack says what is downloaded and how big that is', async () => {
    const main = openTv(episodeTarget, tvList(episodeTarget, [pack, own], 'pack'), 'en', {
      'grab.pick': () => ({ status: 'queued', title: 'The Bear S02E03', downloadIds: [3] })
    })
    await screen.findByText('1080p')
    expect(rows()).toHaveLength(2)
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.getAllByText('Best match')).toHaveLength(1)

    const [packRow, ownRow] = rows()
    expect(packRow!.classList.contains('best')).toBe(true)
    expect(within(packRow!).getByText('From the season 2 pack')).toBeTruthy()
    expect(within(packRow!).getByText('Only episode 3 is downloaded, the others are skipped.')).toBeTruthy()
    expect(within(packRow!).getByText('about 210 MB')).toBeTruthy()
    expect(within(packRow!).getByText('pack: 2.1 GB')).toBeTruthy()
    expect(within(ownRow!).getByText('1.5 GB')).toBeTruthy()
    expect(within(ownRow!).queryByText(/From the/)).toBeNull()

    const get = within(packRow!).getByRole('button', { name: 'Get ep. 3' })
    expect(get.getAttribute('title')).toBe('Download this copy of episode 3')
    expect(within(ownRow!).getByRole('button', { name: 'Get ep. 3' })).toBeTruthy()
    fireEvent.click(get)
    await waitFor(() => expect(main.payloads('grab.pick')).toEqual([{ target: episodeTarget, releaseId: 'pack' }]))
  })

  it('a season list names what single episodes and bigger packs bring, in the person’s language', async () => {
    const seasonPack = row({ id: 'sp', rawName: 'The.Bear.S02.1080p', fit: { exact: true, holds: 'seasonPack', seasons: [2], episodes: [], episodeBytes: null } })
    const double = row({ id: 'dbl', rawName: 'The.Bear.S02E01E02.1080p', fit: { exact: false, holds: 'episode', seasons: [2], episodes: [1, 2], episodeBytes: null } })
    const multi = row({ id: 'multi', rawName: 'The.Bear.S01-S03.1080p', fit: { exact: false, holds: 'biggerPack', seasons: [1, 2, 3], episodes: [], episodeBytes: null } })
    openTv(seasonTarget, tvList(seasonTarget, [seasonPack, double, multi], 'sp'), 'fr')
    expect(await screen.findByText('Épisodes 1 + 2 seuls')).toBeTruthy()
    expect(screen.getByText('Pack de plusieurs saisons : seule la saison 2 est téléchargée')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Télécharger cette copie' })).toHaveLength(3)
  })
})

describe('Interactive list filters: one look at this list, the settings untouched', () => {
  const defaults: ListWants = { resolution: '1080p', spoken: [{ lang: 'original', need: 'must' }] }
  const filtersFor = (wants: ListWants, originalLanguage: string | null = 'en'): ListFilters => ({ defaults, wants, originalLanguage })
  const shown = () => [...document.querySelectorAll<HTMLElement>('.shop-r')]
  const bestRow = () => document.querySelector<HTMLElement>('.shop-r.best')
  const pickIn = (name: string, value: string) => fireEvent.change(screen.getByRole('combobox', { name }), { target: { value } })

  it('Quality 4K ranks the copies already found for 4K and hides the others; Back to my defaults gives the default Best match back', async () => {
    const hd = row({ id: 'hd', rawName: 'Dune.1080p.x264' })
    const uhd = row({ id: 'uhd', qualityLabel: '4K HDR', resolution: '2160p', sizeBytes: 18_000_000_000, rawName: 'Dune.2160p.x265' })
    const ranked = (wants: ListWants) => {
      const best = wants.resolution === '2160p' ? 'uhd' : 'hd'
      return list([hd, uhd].map((r) => ({ ...r, best: r.id === best })), { filters: filtersFor(wants) })
    }
    const main = await openList({ 'releases.list': () => ranked(defaults), 'releases.rerank': (p) => ranked(p.wants) })
    await screen.findByText('Best match')
    expect((screen.getByRole('combobox', { name: 'Quality' }) as HTMLSelectElement).value).toBe('1080p')
    expect(shown()).toHaveLength(1)
    expect(screen.getByRole('button', { name: '1 more copy hidden by your filters' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Back to my defaults' })).toBeNull()

    pickIn('Quality', '2160p')
    await waitFor(() => expect(within(bestRow()!).getByText('4K HDR')).toBeTruthy())
    expect(main.payloads('releases.rerank')).toEqual([{ target, wants: { ...defaults, resolution: '2160p' } }])
    expect(main.payloads('releases.list')).toHaveLength(1)
    expect(shown()).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Back to my defaults' }))
    await waitFor(() => expect(within(bestRow()!).getByText('1080p')).toBeTruthy())
    expect(main.payloads('releases.rerank').at(-1)).toEqual({ target, wants: defaults })
    expect(screen.queryByRole('button', { name: 'Back to my defaults' })).toBeNull()
  })

  it('the quality count line shows every quality and leaves the languages alone', async () => {
    const hd = row({ id: 'hd', best: true })
    const sd = row({ id: 'sd', qualityLabel: '720p', resolution: '720p' })
    const main = await openList({
      'releases.list': () => list([hd, sd], { filters: filtersFor(defaults) }),
      'releases.rerank': (p) => list([hd, sd], { filters: filtersFor(p.wants) })
    })
    fireEvent.click(await screen.findByRole('button', { name: '1 more copy hidden by your filters' }))
    await waitFor(() => expect(shown()).toHaveLength(2))
    expect(main.payloads('releases.rerank')).toEqual([{ target, wants: { resolution: null, spoken: defaults.spoken } }])
    expect(screen.getByRole('button', { name: /English/, pressed: true })).toBeTruthy()
  })

  it('spoken-language chips: the asked ones and every language a copy has; pressing one hides copies that clearly lack it, never the ones that do not say', async () => {
    const en = row({ id: 'en', qualityLabel: '1080p EN' })
    const fr = row({ id: 'fr', qualityLabel: '1080p FR', languages: ['fr'] })
    const multi = row({ id: 'multi', qualityLabel: '1080p MULTi', languages: ['fr', 'en'] })
    const silent = row({ id: 'silent', qualityLabel: '1080p ??', languages: null, languageGuess: [{ lang: 'en', chance: 0.6, reasons: ['original'] }] })
    const ranked = (wants: ListWants) => {
      const musts = (wants.spoken ?? []).filter((s) => s.need === 'must').map((s) => (s.lang === 'original' ? 'en' : s.lang))
      return list(
        [en, fr, multi, silent].map((r) => ({ ...r, best: r.id === 'multi', missingMust: r.languages ? musts.filter((m) => !r.languages!.includes(m)) : [] })),
        { filters: filtersFor(wants) }
      )
    }
    const main = await openList({ 'releases.list': () => ranked(defaults), 'releases.rerank': (p) => ranked(p.wants) })
    await screen.findByText('Best match')
    const chips = within(screen.getByRole('group', { name: 'Spoken languages' })).getAllByRole('button')
    expect(chips.map((c) => c.textContent)).toEqual(['Englishoriginalmust have', 'Français'])
    expect(chips.map((c) => c.getAttribute('aria-pressed'))).toEqual(['true', 'false'])
    // the French-only copy clearly lacks the original English; the copy that says nothing stays
    expect(shown().map((r) => r.querySelector('.q b')!.textContent)).toEqual(['1080p EN', '1080p MULTi', '1080p ??'])
    expect(screen.getByText(/1 copy hidden because it lacks English\./)).toBeTruthy()

    fireEvent.click(chips[1]!)
    await waitFor(() => expect(shown()).toHaveLength(2))
    expect(main.payloads('releases.rerank')).toEqual([
      { target, wants: { resolution: '1080p', spoken: [{ lang: 'original', need: 'must' }, { lang: 'fr', need: 'must' }] } }
    ])
    expect(shown().map((r) => r.querySelector('.q b')!.textContent)).toEqual(['1080p MULTi', '1080p ??'])
    expect(screen.getByText(/2 copies hidden because they lack English or Français\./)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Show them' }))
    expect(shown()).toHaveLength(4)
    expect(screen.getByText('no Français')).toBeTruthy()
    expect(screen.queryByText(/copies hidden because/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Hide them again' }))
    expect(shown()).toHaveLength(2)
  })

  it('a list where every copy says nothing about its languages hides none of them', async () => {
    const silent = (id: string) => row({ id, best: id === 'a', languages: null })
    await openList({ 'releases.list': () => list([silent('a'), silent('b')], { filters: filtersFor(defaults) }) })
    await screen.findByText('Best match')
    expect(shown()).toHaveLength(2)
    expect(screen.getAllByText('Not stated')).toHaveLength(2)
    expect(screen.queryByText(/hidden because/)).toBeNull()
  })
})
