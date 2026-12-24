// The catalog behind the Books tab: books and comics from Open Library, manga from AniList, as one list.
import { AppError } from '@shared/errors'
import type { BookDetails, BookHit, BookVolume } from '@shared/types'
import { fold, sameName } from '@shared/fuzzy'
import type { ServiceDeps } from '../deps'
import { titleFit } from '../tmdb/rank'
import type { ZlibraryService } from '../zlibrary/types'
import { createAniList, type Manga } from './anilist'
import { fillVolumes, groupWorks, isKnockOff, labelOf, sharesAuthor, type Group } from './groups'
import { createBookPictures, openLibraryCover } from './images'
import { collectedBase, isLatin, isStudyGuide } from './labels'
import { bookMark, downloadedVolumes, loadHistory, type BookHistory } from './marks'
import { matchBook, volumesOf } from './match'
import { createOpenLibrary, type Work } from './openLibrary'
import type { BookPictures, BooksService } from './types'

const MINUTE = 60_000
const TTL = { search: 10 * MINUTE, details: 60 * MINUTE }
const CACHE_LIMIT = 200
/** One slow catalog must not hold back the other's answers. */
const PATIENCE_MS = 20_000
const HIT_LIMIT = 40
/** AniList counts its members, Open Library its readers: this many members weigh one reader. */
const MEMBERS_PER_READER = 25
/** An exact title read this many times less than one that starts with the same words loses its lead. */
const UNREAD = 20
/** "MisÃ©rables": a title read in the wrong character set. */
const GARBLED = /Ã[\u0080-\u00bf]/

/** A search result before its mark, with what ranks it. */
interface Card {
  hit: Omit<BookHit, 'mark'>
  titles: string[]
  popularity: number
  /** Catalog ids it stands for, with the volume number of those that are one volume. */
  members: Map<string, number | null>
  /** null for a book on its own; empty for a series whose volumes are not known yet. */
  volumes: number[] | null
}

export interface BooksOptions {
  zlibrary: Pick<ZlibraryService, 'search'>
  now?: () => Date
  /** Tests answer late on purpose. */
  patienceMs?: number
}

const lowestNumber = (work: Work): number => Number(work.id.slice(2, -1))

/** A series is known by its first volume, so that it keeps its id from one search to the next. */
function groupId(group: Group): string {
  const candidates = group.volumes ? group.volumes.get(Math.min(...group.volumes.keys()))!.map((v) => v.work) : [group.works[0]!]
  return `ol:${candidates.reduce((a, b) => (lowestNumber(b) < lowestNumber(a) ? b : a)).id}`
}

function membersOf(group: Group): Map<string, number | null> {
  const members = new Map<string, number | null>(group.works.map((work) => [`ol:${work.id}`, null]))
  for (const [number, entries] of group.volumes ?? []) for (const { work } of entries) members.set(`ol:${work.id}`, number)
  return members
}

function groupCard(group: Group): Card {
  const first = group.works[0]!
  const years = group.works.flatMap((work) => work.year ?? [])
  const opening = group.volumes?.get(Math.min(...group.volumes.keys()))?.find((v) => v.work.coverId !== null)?.work
  return {
    hit: {
      id: groupId(group),
      kind: group.kind,
      title: group.title,
      authors: first.authors,
      year: group.volumes && years.length > 0 ? Math.min(...years) : first.year,
      coverUrl: openLibraryCover((opening ?? group.works.find((work) => work.coverId !== null))?.coverId ?? null)
    },
    titles: group.names,
    popularity: group.works.reduce((sum, work) => sum + work.readers, 0),
    members: membersOf(group),
    volumes: group.volumes && fillVolumes(group.volumes.keys())
  }
}

function mangaCard(manga: Manga, entries: readonly Group[]): Card {
  const members = new Map<string, number | null>([[`al:${manga.id}`, null]])
  for (const group of entries) for (const [id, number] of membersOf(group)) members.set(id, number)
  return {
    hit: { id: `al:${manga.id}`, kind: 'manga', title: manga.title, authors: manga.authors, year: manga.year, coverUrl: manga.coverUrl },
    titles: manga.titles,
    popularity: manga.popularity / MEMBERS_PER_READER,
    members,
    volumes: manga.oneBook ? null : fillVolumes([], manga.volumeCount ?? 0)
  }
}

/** The Open Library entries of a manga: its name, and its author or a manga nobody signed. The novel a manga is drawn from stays a book. */
function isManga(group: Group, manga: Manga): boolean {
  const names = [...group.names, ...group.works.flatMap((work) => (work.kind === 'book' ? [] : (collectedBase(work.title) ?? [])))]
  if (!names.some((name) => manga.titles.some((title) => sameName(name, title)))) return false
  const signed = group.works.filter((work) => work.authorKeys.size > 0)
  return signed.length === 0 ? group.kind !== 'book' : signed.some((work) => sharesAuthor(work.authorKeys, group.kind === 'book' ? manga.drawnByKeys : manga.authorKeys))
}

/** How well a card fits what was typed, 0 best, 5 not at all; the author's name counts for less than the title. */
function fitOf(card: Card, query: string): number {
  const fit = titleFit(query, card.titles)
  if (fit <= 1) return fit
  const [author] = card.hit.authors
  return author === undefined ? fit : Math.min(fit, Math.max(1, titleFit(query, [...card.hit.authors, `${card.hit.title} ${author}`])))
}

function rank(cards: readonly Card[], query: string): { card: Card; fit: number }[] {
  const fitted = cards.map((card) => ({ card, fit: fitOf(card, query) }))
  // Leaflets named just "Asterix" must not stand before the albums everyone reads.
  const liked = fitted.reduce((most, { card, fit }) => (fit <= 1 ? Math.max(most, card.popularity) : most), 0)
  for (const entry of fitted) if (entry.fit === 0 && entry.card.popularity * UNREAD < liked) entry.fit = 1
  const ranked = fitted.sort((a, b) => a.fit - b.fit || b.card.popularity - a.card.popularity)
  // Nothing alike: the catalog knows the name under a language the entry does not show.
  return ranked[0]?.fit === 5 ? ranked : ranked.filter(({ fit }) => fit < 5)
}

/** Title of a volume, when it says more than the series and its number do. */
function volumeTitle(title: string, series: readonly string[]): string | null {
  if (!isLatin(title) || /^none$/i.test(title)) return null
  return series.some((name) => fold(name) === fold(title)) ? null : title
}

export function createBooksService(deps: ServiceDeps, options: BooksOptions): BooksService & BookPictures {
  const now = options.now ?? (() => new Date())
  const patienceMs = options.patienceMs ?? PATIENCE_MS
  const openLibrary = createOpenLibrary(deps.http)
  const aniList = createAniList(deps.http)
  const cache = new Map<string, { at: number; value: Promise<unknown> }>()

  /** Remembered for `ttl`; identical calls at the same time share one request; failures are forgotten. */
  function cached<T>(key: string, ttl: number, ask: () => Promise<T>): Promise<T> {
    const hit = cache.get(key)
    if (hit && now().getTime() - hit.at < ttl) return hit.value as Promise<T>
    const value = ask()
    cache.delete(key)
    cache.set(key, { at: now().getTime(), value })
    value.catch(() => {
      if (cache.get(key)?.value === value) cache.delete(key)
    })
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as string)
    return value
  }

  async function inTime<T>(name: string, answer: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new AppError('SERVICE_BUSY', `${name} is taking too long`)), patienceMs)
    })
    try {
      return await Promise.race([answer, late])
    } finally {
      clearTimeout(timer)
    }
  }

  function cardsOf(works: readonly Work[], mangas: readonly Manga[], query: string): Card[] {
    const wanted = works.filter((work) => !isStudyGuide([work.title, work.subtitle ?? '', ...work.authors], query) && !isKnockOff(work, works))
    const groups = new Set(groupWorks(wanted))
    const cards: Card[] = []
    const kept: Manga[] = []
    for (const manga of [...mangas].sort((a, b) => b.popularity - a.popularity)) {
      if (kept.some((other) => other.id === manga.id || (sameName(other.title, manga.title) && sharesAuthor(other.authorKeys, manga.authorKeys)))) continue
      kept.push(manga)
      const entries = [...groups].filter((group) => isManga(group, manga))
      for (const group of entries) groups.delete(group)
      cards.push(mangaCard(manga, entries))
    }
    for (const group of groups) cards.push(groupCard(group))
    return cards
  }

  const searchAniList = (query: string): Promise<Manga[]> => inTime('AniList', cached(`al?${fold(query)}`, TTL.search, () => aniList.search(query)))

  function volumeList(numbers: readonly number[], groups: readonly Group[], names: readonly string[], got: ReadonlySet<number | null>): BookVolume[] {
    const listed = numbers.map((number): BookVolume => {
      const entries = groups.flatMap((group) => group.volumes?.get(number) ?? [])
      let title: string | null = null
      for (const entry of entries) if ((title = volumeTitle(entry.title, names)) !== null) break
      const coverId = entries.find(({ work }) => work.coverId !== null)?.work.coverId ?? null
      return { number, title, coverUrl: openLibraryCover(coverId), mark: got.has(number) ? 'downloaded' : 'none' }
    })
    // "East Blue" on volumes 1, 2 and 3 names a part of the story, not a volume.
    const uses = new Map<string, number>()
    for (const { title } of listed) if (title) uses.set(fold(title), (uses.get(fold(title)) ?? 0) + 1)
    for (const volume of listed) if (volume.title && uses.get(fold(volume.title))! > 1) volume.title = null
    return listed
  }

  function detailsOf(card: Card, groups: readonly Group[], history: BookHistory, more: { titles: readonly string[]; description: string | null }): BookDetails {
    const got = downloadedVolumes(history, card.members)
    const titles = new Map<string, string>()
    const main = fold(card.hit.title)
    for (const title of [...card.titles, ...more.titles]) {
      const key = fold(title)
      // "Dune - Collector", "Dune #1": the name again, with what the publisher added.
      if (key && !GARBLED.test(title) && key !== main && !key.startsWith(`${main} `) && !titles.has(key)) titles.set(key, title)
    }
    return {
      ...card.hit,
      mark: bookMark(got, card.volumes),
      otherTitles: [...titles.values()],
      description: more.description,
      volumes: card.volumes && volumeList(card.volumes, groups, card.titles, got)
    }
  }

  async function workDetails(id: string): Promise<BookDetails> {
    const language = deps.settings.get().language
    const work = await cached(`work/${id}?${language}`, TTL.details, () => openLibrary.work(id, language))
    if (!work) throw new AppError('NOT_FOUND', `No such book: ${id}`)
    let [group] = groupWorks([work])
    // A comic, or a numbered part of a book, may be one volume of a series.
    const label = labelOf(work)
    if (work.kind !== 'book' || label) {
      const base = label?.base ?? collectedBase(work.title) ?? work.title
      const authors = work.authors.slice(0, 2)
      const entries = await cached(`series/${fold(base)}/${authors.join('/')}?${language}`, TTL.details, () =>
        openLibrary.seriesEntries([base], authors, false, language)
      )
      const all = entries.some((entry) => entry.id === id) ? entries : [...entries, work]
      group = groupWorks(all).find((g) => g.works.some((entry) => entry.id === id))
    }
    const found = group!
    const main = found.volumes ? found.volumes.get(Math.min(...found.volumes.keys()))![0]!.work : found.works[0]!
    // The page is worth showing without them.
    const [description, titles] = await Promise.all([
      cached(`description/${main.id}`, TTL.details, () => openLibrary.description(main.id)).catch(() => null),
      found.volumes ? [] : cached(`titles/${main.id}`, TTL.details, () => openLibrary.translatedTitles(main.id)).catch(() => [])
    ])
    const card = groupCard(found)
    return detailsOf({ ...card, hit: { ...card.hit, id: `ol:${id}` } }, [found], loadHistory(deps.db), { titles, description })
  }

  /** Volume numbers of the copies Z-Library has of a manga. */
  async function copiedVolumes(manga: Manga): Promise<number[]> {
    const copies = await options.zlibrary.search({ text: manga.title })
    const authors = [...manga.authors, ...manga.nativeAuthors]
    return copies.flatMap((copy) => {
      const number = copy.volume ?? volumesOf(copy.title, manga.titles)?.to
      if (number === undefined) return []
      const name = { name: copy.title, author: copy.author, volume: copy.volume }
      return matchBook(name, { kind: 'manga', titles: manga.titles, authors, volume: number }) ? number : []
    })
  }

  async function mangaDetails(id: number): Promise<BookDetails> {
    const manga = await cached(`al/${id}`, TTL.details, () => aniList.manga(id))
    if (!manga) throw new AppError('NOT_FOUND', `No such manga: ${id}`)
    const language = deps.settings.get().language
    const running = !manga.oneBook && manga.volumeCount === null
    const names = [...new Set([manga.nativeTitle, manga.titles[0], manga.titles[1]].filter((name) => name !== null && name !== undefined))]
    const [entries, copies] = await Promise.allSettled([
      manga.oneBook
        ? []
        : inTime('Open Library', cached(`manga/${id}?${language}`, TTL.details, () => openLibrary.seriesEntries(names, manga.nativeAuthors.slice(0, 2), true, language))),
      running ? inTime('Z-Library', cached(`copies/${id}`, TTL.details, () => copiedVolumes(manga))) : []
    ])
    // AniList counts no volumes while a series runs: without the two others there is nothing honest to show.
    if (running && entries.status === 'rejected' && copies.status === 'rejected') throw entries.reason
    const groups = entries.status === 'fulfilled' ? groupWorks(entries.value).filter((group) => isManga(group, manga)) : []
    const card = mangaCard(manga, groups)
    const known = [...groups.flatMap((group) => [...(group.volumes?.keys() ?? [])]), ...(copies.status === 'fulfilled' ? copies.value : [])]
    const volumes = running ? fillVolumes(known) : card.volumes
    return detailsOf({ ...card, volumes }, groups, loadHistory(deps.db), { titles: [], description: manga.description })
  }

  return {
    ...createBookPictures(deps),

    async search(typed) {
      const query = typed.trim()
      if (!query) return { hits: [], complete: true }
      const language = deps.settings.get().language
      const key = fold(query)
      const [works, mangas] = await Promise.allSettled([
        inTime('Open Library', cached(`ol?${key}?${language}`, TTL.search, () => openLibrary.search(query, language))),
        searchAniList(query)
      ])
      for (const answer of [works, mangas]) {
        if (answer.status === 'rejected') console.warn(`[books] search went on without a catalog: ${answer.reason instanceof Error ? answer.reason.message : String(answer.reason)}`)
      }
      if (works.status === 'rejected' && mangas.status === 'rejected') throw works.reason
      const foundWorks = works.status === 'fulfilled' ? works.value : []
      const foundMangas = mangas.status === 'fulfilled' ? mangas.value : []
      let ranked = rank(cardsOf(foundWorks, foundMangas, query), query)

      // Neither catalog forgives a typo: ask again, more loosely, when nothing holds the words as typed.
      if ((ranked[0]?.fit ?? 5) > 2 && works.status === 'fulfilled' && /\p{L}{5}/u.test(query)) {
        const forgiving = await inTime('Open Library', cached(`ol~${key}?${language}`, TTL.search, () => openLibrary.searchForgiving(query, language))).catch(() => [])
        const seen = new Set(foundWorks.map((work) => work.id))
        const allWorks = [...foundWorks, ...forgiving.filter((work) => !seen.has(work.id))]
        ranked = rank(cardsOf(allWorks, foundMangas, query), query)
        const meant = ranked[0]
        if (meant && meant.fit < 5 && meant.card.hit.kind === 'manga' && meant.card.hit.id.startsWith('ol:')) {
          const more = await searchAniList(meant.card.hit.title).catch(() => [])
          ranked = rank(cardsOf(allWorks, [...foundMangas, ...more], query), query)
        }
      }

      const history = loadHistory(deps.db)
      return {
        hits: ranked.slice(0, HIT_LIMIT).map(({ card }) => ({ ...card.hit, mark: bookMark(downloadedVolumes(history, card.members), card.volumes) })),
        complete: works.status === 'fulfilled' && mangas.status === 'fulfilled'
      }
    },

    details(bookId) {
      return bookId.startsWith('al:') ? mangaDetails(Number(bookId.slice(3))) : workDetails(bookId.slice(3))
    }
  }
}
