// The catalog behind the Books tab: books and comics from Open Library, manga from AniList, as one list.
import { dirname, join } from 'node:path'
import { AppError } from '@shared/errors'
import { BOOK_LANGUAGES, LANGUAGES, type BookDetails, type BookEditions, type BookHit, type BookVolume, type Language, type TitlesIn } from '@shared/types'
import { fold, sameName } from '@shared/fuzzy'
import type { ServiceDeps } from '../deps'
import { titleFit } from '../tmdb/rank'
import type { TmdbService } from '../tmdb/service'
import type { ZlibraryService } from '../zlibrary/types'
import { createAniList, type Manga } from './anilist'
import { withoutAudioWords } from './audio'
import { coverOf, loadCovers, mostReadEditions, type BookCovers } from './covers'
import { listEditions, mergeEditions, type CatalogEdition } from './editions'
import { fillVolumes, groupWorks, isKnockOff, labelOf, ownSubtitle, sharesAuthor, toldApart, type Group } from './groups'
import { createBookPictures, largeCover, openLibraryCover } from './images'
import { collectedBase, isLatin, isStudyGuide } from './labels'
import { bookMark, downloadedVolumes, loadHistory, type BookHistory } from './marks'
import { holdsTitle, matchBook, volumesOf } from './match'
import { createOpenLibrary, EDITIONS_PAGE, personKey, usualTitles, type Work } from './openLibrary'
import type { BookPictures, BooksService } from './types'

const MINUTE = 60_000
const TTL = { search: 10 * MINUTE, details: 60 * MINUTE }
const CACHE_LIMIT = 200
/** One slow catalog must not hold back the other's answers. */
const PATIENCE_MS = 20_000
const HIT_LIMIT = 40
/** One book may stand under several entries of the catalog: how many are asked for their editions, and in how many pages. */
const EDITIONS_LIMIT = { entries: 8, pages: 10 }
/** Search results whose entries are remembered. */
const SIBLINGS_LIMIT = 500
/** AniList counts its members, Open Library its readers: this many members weigh one reader. */
const MEMBERS_PER_READER = 25
/** An exact title read this many times less than one that starts with the same words loses its lead. */
const UNREAD = 20
/** A word that makes up less than this share of an edition's title does not lead to it: "Das Haus an der Düne" for "dune". */
const EDITION_SHARE = 1 / 3
/** Amazon's number of a Kindle book. */
const ASIN = /^B0[0-9A-Z]{8}$/i
const ISBN = /^(?:97[89]\d{10}|\d{9}[\dX])$/

/** Who only wrote the novel a manga is drawn from, in both scripts. None when nobody else is known to have made it. */
const novelistsOf = ({ authors, nativeAuthors, drawnByKeys }: Manga): string[] =>
  drawnByKeys.size === 0 ? [] : [...authors, ...nativeAuthors].filter((name) => !drawnByKeys.has(personKey(name)))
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
  /** A name only an edition carries, often a translation; also among `titles`. */
  editionTitle: string | null
  /** The series of novels it is a part of; `number` null = the whole of it. */
  series: { name: string; number: number | null } | null
}

interface Ranked {
  card: Card
  fit: number
}

interface Found {
  ranked: Ranked[]
  /** false: a catalog did not answer. */
  complete: boolean
}

export interface BooksOptions {
  zlibrary: Pick<ZlibraryService, 'search'>
  /** Knows the name a manga's series has in the app's language, which AniList does not. */
  tmdb: Pick<TmdbService, 'asianSeries'>
  /** Default: the list shipped with the app. */
  covers?: BookCovers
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

type PickCover = (works: readonly Work[]) => string | null

function groupCard(group: Group, pickCover: PickCover): Card {
  const first = group.works[0]!
  const years = group.works.flatMap((work) => work.year ?? [])
  const opening = group.volumes?.get(Math.min(...group.volumes.keys()))?.map((v) => v.work) ?? []
  const card: Card = {
    hit: {
      id: groupId(group),
      kind: group.kind,
      title: group.title,
      authors: group.authors,
      year: group.volumes && years.length > 0 ? Math.min(...years) : first.year,
      coverUrl: pickCover(opening) ?? pickCover(group.works),
      place: null
    },
    titles: group.names,
    popularity: group.works.reduce((sum, work) => sum + work.readers, 0),
    members: membersOf(group),
    volumes: group.volumes && fillVolumes(group.volumes.keys()),
    editionTitle: group.volumes ? null : first.editionTitle,
    series: group.volumes || !first.series[0] ? null : { name: first.series[0], number: first.position }
  }
  const { span } = first
  if (card.series && span) card.hit.place = { name: card.series.name, ...span, whole: span.to > span.from && isWhole(card) }
  return card
}

function mangaCard(manga: Manga, entries: readonly Group[]): Card {
  const members = new Map<string, number | null>([[`al:${manga.id}`, null]])
  for (const group of entries) for (const [id, number] of membersOf(group)) members.set(id, number)
  return {
    hit: { id: `al:${manga.id}`, kind: 'manga', title: manga.title, authors: manga.authors, year: manga.year, coverUrl: manga.coverUrl, place: null },
    titles: manga.titles,
    popularity: manga.popularity / MEMBERS_PER_READER,
    members,
    volumes: manga.oneBook ? null : fillVolumes([], manga.volumeCount ?? 0),
    editionTitle: null,
    series: null
  }
}

/** The Open Library entries of a manga: its name, and its author or a manga nobody signed. The novel a manga is drawn from stays a book. */
function isManga(group: Group, manga: Manga): boolean {
  // "Boruto", "Naruto Next Generations, Vol. 1": the rest of the name is entered as the title of the volume.
  const inFull = [...(group.volumes?.values() ?? [])].flat().flatMap(({ title }) => (title ? `${group.title} ${title}` : []))
  const names = [...group.names, ...inFull, ...group.works.flatMap((work) => (work.kind === 'book' ? [] : (collectedBase(work.title) ?? [])))]
  if (!names.some((name) => manga.titles.some((title) => sameName(name, title)))) return false
  const signed = group.works.filter((work) => work.authorKeys.size > 0)
  return signed.length === 0 ? group.kind !== 'book' : signed.some((work) => sharesAuthor(work.authorKeys, group.kind === 'book' ? manga.drawnByKeys : manga.authorKeys))
}

/** How well a card fits what was typed, 0 best, 5 not at all; the author's name counts for less than the title. */
function fitOf(card: Card, query: string): number {
  const { editionTitle } = card
  const own = titleFit(query, card.titles.filter((title) => title !== editionTitle || title === card.hit.title))
  const small = editionTitle !== null && fold(query).length < fold(editionTitle).length * EDITION_SHARE
  const fit = Math.min(own, Math.max(small ? 2 : 0, titleFit(query, [editionTitle ?? undefined])))
  if (fit <= 1) return fit
  const [author] = card.hit.authors
  if (author === undefined) return fit
  // "monster urasawa": the family name alone, wherever it stands in the full name.
  const signed = [author, ...author.split(/\s+/)].map((name) => `${card.hit.title} ${name}`)
  return Math.min(fit, Math.max(1, titleFit(query, [...card.hit.authors, ...signed])))
}

const ARTICLE = /^(?:the|an?|les?|la|l|der|die|das|de|het|een) /
const bareName = (name: string): string => fold(name).replace(ARTICLE, '')

/** The one book that is the whole of its series: "The Lord of the Rings". */
function isWhole({ series, titles }: Card): boolean {
  return series?.number === null && titles.some((title) => sameName(bareName(title), bareName(series.name)))
}

/** The names of a card's series: its own, and those of the entry that is the whole of it ("Le Seigneur des anneaux"). */
function seriesNames(card: Card, cards: readonly Card[]): string[] {
  const { series } = card
  if (series === null || (series.number === null && !isWhole(card))) return []
  const key = fold(series.name)
  const whole = cards.filter((other) => isWhole(other) && fold(other.series!.name) === key)
  return [series.name, ...whole.flatMap((other) => other.titles)]
}

/** "lord of the rings", "lord of the rings tolkien": the words are the name of the series, with or without its author. */
function isNamed(names: readonly string[], authors: readonly string[], query: string): boolean {
  const author = new Set(authors.flatMap((name) => fold(name).split(' ')))
  const typed = fold(query)
  const withoutAuthor = typed
    .split(' ')
    .filter((word) => !author.has(word))
    .join(' ')
  return names.some((name) => [typed, withoutAuthor].some((words) => words !== '' && sameName(bareName(words), bareName(name))))
}

function rank(cards: readonly Card[], query: string): Ranked[] {
  const names = new Map(cards.map((card) => [card, seriesNames(card, cards)]))
  /** The series that was typed, whole and in volumes: they need not repeat its name ("The Two Towers"). */
  const volumes = new Set(cards.filter((card) => isNamed(names.get(card)!, card.hit.authors, query)))
  const fitted = cards.map((card): Ranked => {
    const fit = fitOf(card, query)
    return { card, fit: volumes.has(card) ? Math.min(fit, 1) : Math.min(fit, Math.max(2, titleFit(query, names.get(card)!))) }
  })
  // Leaflets named just "Asterix" must not stand before the albums everyone reads.
  const liked = fitted.reduce((most, { card, fit }) => (fit <= 1 ? Math.max(most, card.popularity) : most), 0)
  for (const entry of fitted) if (entry.fit === 0 && entry.card.popularity * UNREAD < liked) entry.fit = 1
  const ranked = fitted.sort((a, b) => a.fit - b.fit || b.card.popularity - a.card.popularity)
  // Nothing alike: the catalog knows the name under a language the entry does not show.
  if (ranked[0]?.fit === 5) return ranked
  const found = ranked.filter(({ fit }) => fit < 5)
  const first = found.findIndex(({ card }) => volumes.has(card))
  if (first === -1) return found
  const place = ({ card }: Ranked): number => (titleFit(query, [card.hit.title]) === 0 ? -1 : (card.series!.number ?? 0))
  // The volumes of the series that was typed stand together, in the order they are read.
  const together = found
    .filter(({ card }) => volumes.has(card))
    .sort((a, b) => place(a) - place(b))
  return [...found.slice(0, first), ...together, ...found.slice(first).filter(({ card }) => !volumes.has(card))]
}

/**
 * Title of a volume, when it says more than the series and its number do. A manga's volume often carries the end
 * of the series' long name ("Naruto Next Generations"); on a comic the same words are the album's own title.
 */
function volumeTitle(title: string, series: readonly string[], manga: boolean): string | null {
  if (!isLatin(title) || /^none$/i.test(title)) return null
  const key = fold(title)
  return series.some((name) => fold(name) === key || (manga && fold(name).endsWith(` ${key}`) && key.includes(' '))) ? null : title
}

export function createBooksService(deps: ServiceDeps, options: BooksOptions): BooksService & BookPictures {
  const now = options.now ?? (() => new Date())
  const patienceMs = options.patienceMs ?? PATIENCE_MS
  const openLibrary = createOpenLibrary(deps.http)
  const aniList = createAniList(deps.http)
  const pictures = createBookPictures(deps)
  let loaded: BookCovers | undefined
  // Beside the app's other shipped files.
  const covers = (): BookCovers => (loaded ??= options.covers ?? loadCovers(join(dirname(deps.paths.bin), 'book-covers.json')))
  const pickCover: PickCover = (works) => openLibraryCover(coverOf(covers(), works, deps.settings.get().language))
  const cache = new Map<string, { at: number; value: Promise<unknown> }>()
  /** Catalog entries merged into a search result, by the id of the result. */
  const siblings = new Map<string, string[]>()
  /** The cover a search result showed, by language and id: its page shows the same one. */
  const shownCovers = new Map<string, string | null>()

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
    for (const group of groups) cards.push(groupCard(group, pickCover))
    return cards
  }

  const searchAniList = (query: string): Promise<Manga[]> => inTime('AniList', cached(`al?${fold(query)}`, TTL.search, () => aniList.search(query)))

  function volumeList(numbers: readonly number[], groups: readonly Group[], names: readonly string[], manga: boolean, got: ReadonlySet<number | null>): BookVolume[] {
    const listed = numbers.map((number): BookVolume => {
      const entries = groups.flatMap((group) => group.volumes?.get(number) ?? [])
      let title: string | null = null
      for (const entry of entries) if ((title = volumeTitle(entry.title, names, manga)) !== null) break
      return { number, title, coverUrl: pickCover(entries.map(({ work }) => work)), mark: got.has(number) ? 'downloaded' : 'none' }
    })
    // "East Blue" on volumes 1, 2 and 3 names a part of the story, not a volume.
    const uses = new Map<string, number>()
    for (const { title } of listed) if (title) uses.set(fold(title), (uses.get(fold(title)) ?? 0) + 1)
    for (const volume of listed) if (volume.title && uses.get(fold(volume.title))! > 1) volume.title = null
    return listed
  }

  function detailsOf(card: Card, groups: readonly Group[], history: BookHistory, more: { titles: readonly string[]; titlesIn: TitlesIn; description: string | null }): BookDetails {
    const got = downloadedVolumes(history, card.members)
    const titles = new Map<string, string>()
    const main = fold(card.hit.title)
    // "Dune - Collector", "Dune #1": the name again, with what the publisher added.
    const says = (key: string, title: string): boolean => key !== '' && !GARBLED.test(title) && !key.startsWith(`${main} `)
    for (const title of [...card.titles, ...more.titles]) {
      const key = fold(title)
      if (key !== main && says(key, title) && !titles.has(key)) titles.set(key, title)
    }
    const titlesIn: TitlesIn = {}
    for (const language of BOOK_LANGUAGES) {
      const known: string[] = []
      // A longer form of a name already there finds nothing more.
      for (const title of more.titlesIn[language] ?? []) if (says(fold(title), title) && !holdsTitle(title, known)) known.push(title)
      if (known.length > 0) titlesIn[language] = known
    }
    return {
      ...card.hit,
      coverUrl: largeCover(card.hit.coverUrl),
      mark: bookMark(got, card.volumes),
      otherTitles: [...titles.values()],
      ...(Object.keys(titlesIn).length > 0 ? { titlesIn } : {}),
      description: more.description,
      volumes: card.volumes && volumeList(card.volumes, groups, card.titles, card.hit.kind === 'manga', got)
    }
  }

  const editionsOf = (id: string, page: number): Promise<{ size: number; entries: CatalogEdition[] }> =>
    cached(`editions/${id}/${page}`, TTL.details, () => openLibrary.editions(id, page * EDITIONS_PAGE))

  /** The entries of the same book as `id`, itself first. A search result knows them; a book opened from elsewhere is looked up. */
  async function entriesOf(id: string): Promise<string[]> {
    const known = siblings.get(id)
    if (known) return [id, ...known.filter((other) => other !== id)]
    const language = deps.settings.get().language
    const work = await cached(`work/${id}?${language}`, TTL.details, () => openLibrary.work(id, language))
    if (!work) throw new AppError('NOT_FOUND', `No such book: ${id}`)
    const named = await cached(`named/${id}?${language}`, TTL.details, () => openLibrary.seriesEntries([work.title], work.authors.slice(0, 2), false, language)).catch(() => [])
    const group = groupWorks(named).find((g) => g.volumes === null && g.works.some((entry) => entry.id === id))
    return [id, ...(group?.works.map((entry) => entry.id).filter((other) => other !== id) ?? [])]
  }

  /** Every edition listed under the entries of a book, as entered, and how many are left unread. */
  async function allEditions(id: string): Promise<{ works: string[]; entries: CatalogEdition[]; more: number }> {
    const works = (await entriesOf(id)).slice(0, EDITIONS_LIMIT.entries)
    const entries: CatalogEdition[] = []
    let more = 0
    let pages = 0
    for (const entry of works) {
      let left = 1
      for (let page = 0; left > 0 && pages < EDITIONS_LIMIT.pages; page++, pages++) {
        const answer = await editionsOf(entry, page)
        entries.push(...answer.entries)
        left = Math.max(0, answer.size - (page + 1) * EDITIONS_PAGE)
      }
      more += left
    }
    return { works, entries, more }
  }

  async function workEditions(id: string): Promise<BookEditions> {
    const { works, entries, more } = await allEditions(id)
    return { editions: listEditions(entries, mostReadEditions(covers(), works)), more }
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
      const ask = (by: string[]): Promise<Work[]> =>
        cached(`series/${fold(base)}/${by.join('/')}?${language}`, TTL.details, () => openLibrary.seriesEntries([base], by, false, language))
      // "Spirou et Fantasio" went from one team of authors to the next.
      const [own, everyone] = await Promise.all([ask(authors), work.kind !== 'book' && fold(base).includes(' ') && authors.length > 0 ? ask([]).catch(() => []) : []])
      const all = [...new Map([work, ...everyone, ...own].map((entry) => [entry.id, entry])).values()]
      group = groupWorks(all).find((g) => g.works.some((entry) => entry.id === id))
    }
    const found = group!
    const main = found.volumes ? found.volumes.get(Math.min(...found.volumes.keys()))![0]!.work : found.works[0]!
    const none: TitlesIn = {}
    // The page is worth showing without them.
    const [description, usual] = await Promise.all([
      cached(`description/${main.id}`, TTL.details, () => openLibrary.description(main.id)).catch(() => null),
      found.volumes
        ? none
        : editionsOf(main.id, 0)
            .then(({ entries }) => usualTitles(entries))
            .catch(() => none)
    ])
    const card = groupCard(found, pickCover)
    // "Tintin" is on the cover of every album, "Batman" on that of every story.
    const shared = found.volumes || main.kind === 'book' ? () => false : await sharedNames(main, [...card.titles, ...Object.values(usual).flat()], language)
    const titlesIn: TitlesIn = {}
    for (const each of BOOK_LANGUAGES) titlesIn[each] = usual[each]?.filter((title) => !shared(title)) ?? []
    card.titles = card.titles.filter((title) => title === card.hit.title || !shared(title))
    return detailsOf({ ...card, hit: { ...card.hit, id: `ol:${id}`, coverUrl: shownCovers.get(`${language}/${id}`) ?? card.hit.coverUrl } }, [found], loadHistory(deps.db), { titles: LANGUAGES.flatMap((each) => titlesIn[each] ?? []), titlesIn, description })
  }

  /** Which names of a comic are also those of other albums, and so do not say which one it is. */
  async function sharedNames(work: Work, names: readonly string[], language: Language): Promise<(title: string) => boolean> {
    const own = fold(work.title)
    // "Batman: the Dark Knight Returns" says that "Batman" is the hero, not this story.
    const heroes = new Set(names.map(fold).flatMap((name) => (name.endsWith(` ${own}`) ? name.slice(0, -own.length - 1) : [])))
    const series = [...work.series, work.subtitle ?? ''].map((name) => ` ${fold(name)} `)
    const namesakes = ownSubtitle(work)
      ? await cached(`ol?${own}?${language}`, TTL.search, () => openLibrary.search(work.title, language)).catch(() => [])
      : []
    const taken = namesakes.some(
      (other) => other.id !== work.id && other.kind === 'comic' && fold(other.title) === own && (toldApart(other, work) || !sharesAuthor(other.authorKeys, work.authorKeys))
    )
    return (title) => {
      const key = fold(title)
      return key === own ? taken : heroes.has(key) || series.some((name) => name.includes(` ${key} `))
    }
  }

  /** What the manga's series is called in the app's language: "L'Attaque des Titans". */
  async function localTitles(manga: Manga): Promise<string[]> {
    const { nativeTitle } = manga
    if (!nativeTitle || deps.settings.get().language === 'en') return []
    const shows = await inTime('TMDB', options.tmdb.asianSeries(nativeTitle)).catch(() => [])
    return shows.filter((show) => sameName(show.original, nativeTitle) && isLatin(show.name)).map((show) => show.name)
  }

  /** Volume numbers of the copies Z-Library has of a manga. */
  async function copiedVolumes(manga: Manga): Promise<number[]> {
    const copies = await options.zlibrary.search({ text: manga.title })
    // The novel it is drawn from may count more volumes.
    const novelists = new Set(novelistsOf(manga))
    const authors = [...manga.authors, ...manga.nativeAuthors].filter((name) => !novelists.has(name))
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
    const [entries, copies, local] = await Promise.allSettled([
      manga.oneBook
        ? []
        : inTime('Open Library', cached(`manga/${id}?${language}`, TTL.details, () => openLibrary.seriesEntries(names, manga.nativeAuthors.slice(0, 2), true, language))),
      running ? inTime('Z-Library', cached(`copies/${id}`, TTL.details, () => copiedVolumes(manga))) : [],
      localTitles(manga)
    ])
    // AniList counts no volumes while a series runs: without the two others there is nothing honest to show.
    if (running && entries.status === 'rejected' && copies.status === 'rejected') throw entries.reason
    const groups = entries.status === 'fulfilled' ? groupWorks(entries.value).filter((group) => isManga(group, manga)) : []
    const card = mangaCard(manga, groups)
    const known = [...groups.flatMap((group) => [...(group.volumes?.keys() ?? [])]), ...(copies.status === 'fulfilled' ? copies.value : [])]
    const volumes = running ? fillVolumes(known) : card.volumes
    // First, so that copies are asked for under it before the many other names.
    const localNames = local.status === 'fulfilled' ? local.value : []
    const titles = [...localNames, ...card.titles]
    const { englishTitle, romajiTitle } = manga
    const titlesIn: TitlesIn = {
      // A series kept under its Japanese name says nothing of the language of a copy.
      [language]: localNames.filter((name) => romajiTitle === null || !sameName(name, romajiTitle)),
      ...(englishTitle === null ? {} : { en: [englishTitle] })
    }
    const details = detailsOf({ ...card, titles, volumes }, groups, loadHistory(deps.db), { titles: [], titlesIn, description: manga.description })
    const novelists = novelistsOf(manga).filter((name) => manga.authors.includes(name))
    return novelists.length > 0 ? { ...details, novelists } : details
  }

  async function find(query: string): Promise<Found> {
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
    let allWorks = foundWorks
    let allMangas = foundMangas
    let ranked = rank(cardsOf(allWorks, allMangas, query), query)
    const widen = (more: readonly Manga[]): void => {
      allMangas = [...allMangas, ...more]
      ranked = rank(cardsOf(allWorks, allMangas, query), query)
    }

    // "Les Carnets de l'apothicaire": AniList knows few names other than the English and Japanese ones.
    if (language !== 'en' && mangas.status === 'fulfilled' && !ranked.some(({ card, fit }) => fit <= 1 && card.hit.id.startsWith('al:'))) {
      const show = (await inTime('TMDB', options.tmdb.asianSeries(query)).catch(() => [])).find(({ name, original }) => sameName(name, query) && !sameName(original, query))
      if (show) {
        const more = await searchAniList(show.original).catch(() => [])
        widen(more.map((manga) => (manga.nativeTitle && sameName(manga.nativeTitle, show.original) ? { ...manga, titles: [...manga.titles, show.name] } : manga)))
      }
    }

    // Neither catalog forgives a typo: ask again, more loosely, when nothing holds the words as typed.
    if ((ranked[0]?.fit ?? 5) > 2 && works.status === 'fulfilled' && /\p{L}{5}/u.test(query)) {
      const forgiving = await inTime('Open Library', cached(`ol~${key}?${language}`, TTL.search, () => openLibrary.searchForgiving(query, language))).catch(() => [])
      const seen = new Set(foundWorks.map((work) => work.id))
      allWorks = [...foundWorks, ...forgiving.filter((work) => !seen.has(work.id))]
      widen([])
    }

    // AniList knows neither typos nor authors ("monster urasawa"): ask it for the manga Open Library found.
    const meant = ranked[0]
    if (meant && meant.fit < 5 && meant.card.hit.kind === 'manga' && meant.card.hit.id.startsWith('ol:')) {
      const { hit, titles } = meant.card
      // "Naoki Urasawa's Monster" is "Monster" there.
      const name = titles.find((title) => fold(hit.title).endsWith(` ${fold(title)}`)) ?? hit.title
      if (fold(name) !== key) widen(await searchAniList(name).catch(() => []))
    }
    return { ranked, complete: works.status === 'fulfilled' && mangas.status === 'fulfilled' }
  }

  /** Open Library knows few Amazon numbers. Z-Library's copies carry them next to the ISBN of the same book, which it does know. */
  async function findByAsin(asin: string): Promise<Found> {
    const copies = await inTime('Z-Library', cached(`asin/${asin}`, TTL.search, () => options.zlibrary.search({ text: asin })))
    const copy = copies.find(({ identifiers }) => identifiers.includes(asin))
    if (!copy) return { ranked: [], complete: true }
    const isbn = copy.identifiers.find((code) => ISBN.test(code))
    const byIsbn = isbn === undefined ? null : await find(isbn)
    return byIsbn && byIsbn.ranked.length > 0 ? byIsbn : find(`${copy.title} ${copy.author ?? ''}`.trim())
  }

  return {
    ...pictures,

    async search(typed) {
      const query = withoutAudioWords(typed)
      if (!query) return { hits: [], complete: true }
      const page = pictures.page()
      let answer = await find(query)
      if (answer.ranked.length === 0 && ASIN.test(query)) {
        answer = await findByAsin(query.toUpperCase()).catch((error: unknown): Found => {
          console.warn(`[books] nobody could say which book ${query} is: ${error instanceof Error ? error.message : String(error)}`)
          return { ranked: [], complete: false }
        })
      }
      const history = loadHistory(deps.db)
      const cards = answer.ranked.slice(0, HIT_LIMIT).map(({ card }) => card)
      const { language } = deps.settings.get()
      for (const { hit, members, volumes } of cards) {
        const id = hit.id.slice(3)
        if (!hit.id.startsWith('ol:')) continue
        const shown = `${language}/${id}`
        shownCovers.delete(shown)
        shownCovers.set(shown, hit.coverUrl)
        if (shownCovers.size > SIBLINGS_LIMIT) shownCovers.delete(shownCovers.keys().next().value as string)
        if (volumes !== null) continue
        siblings.delete(id)
        siblings.set(id, [...members.keys()].map((member) => member.slice(3)))
        if (siblings.size > SIBLINGS_LIMIT) siblings.delete(siblings.keys().next().value as string)
      }
      pictures.prepare(cards.map(({ hit }) => hit.coverUrl), page)
      return {
        hits: cards.map(({ hit, members, volumes }) => ({ ...hit, mark: bookMark(downloadedVolumes(history, members), volumes) })),
        complete: answer.complete
      }
    },

    details(bookId) {
      return bookId.startsWith('al:') ? mangaDetails(Number(bookId.slice(3))) : workDetails(bookId.slice(3))
    },

    async editions(bookId) {
      // Editions of a manga are those of its volumes.
      return bookId.startsWith('al:') ? { editions: [], more: 0 } : workEditions(bookId.slice(3))
    },

    async printings(bookId) {
      if (bookId.startsWith('al:')) return []
      const { entries } = await allEditions(bookId.slice(3))
      return mergeEditions(entries).flatMap(({ numbers }) => (numbers.length > 1 ? [numbers] : []))
    }
  }
}
