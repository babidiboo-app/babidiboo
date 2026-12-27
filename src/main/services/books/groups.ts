// Turns Open Library's entries into what a person means by a book: duplicates become one book, and the
// separate entries of a series' volumes become one series.
import { fold, sameName } from '@shared/fuzzy'
import { collectedBase, isLatin, volumeIn, volumeLabel, withoutPart, type VolumeLabel } from './labels'
import { personKey, type Work } from './openLibrary'

export interface Group {
  kind: Work['kind']
  title: string
  /** Every entry it is made of, most read first. */
  works: Work[]
  /** Entries of each volume, most read first; null for a book on its own. */
  volumes: Map<number, { work: Work; title: string }[]> | null
  /** Names of the series, or of the book. */
  names: string[]
  /** Those of its most read entry; everyone's when its volumes went from one team to the next. */
  authors: string[]
}

interface Numbered {
  work: Work
  label: VolumeLabel
}

interface Cluster {
  bases: string[]
  numbered: Numbered[]
  unnumbered: Work[]
  authorKeys: Set<string>
  tags: Set<string>
  /** Its volumes come from several teams of authors. */
  teams: boolean
}

const byReaders = (a: Work, b: Work): number => b.readers - a.readers || b.editions - a.editions

export function sharesAuthor(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const key of a) if (b.has(key)) return true
  for (const one of a) for (const other of b) if (sameName(one, other)) return true
  return false
}

const compatibleAuthors = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === 0 || b.size === 0 || sharesAuthor(a, b)

/** The volume an entry is; null when it is a book on its own. */
export function labelOf(work: Work): VolumeLabel | null {
  const drawn = work.kind !== 'book'
  const label = volumeLabel(work.title, work.subtitle, drawn)
  // "Vagabond, Vol. 3 by Inoue, Takehiko"
  const signed = label && /^by\s+(.+)$/iu.exec(label.title)
  if (signed && work.authorKeys.has(personKey(signed[1]!))) label.title = ''
  // "Omnibus 5" holds other volumes than volume 5.
  if (label && collectedBase(label.base) !== null) return null
  if (!drawn) return label
  const title = fold(work.title)
  const series = work.series.find((name) => title === fold(name) || title.startsWith(`${fold(name)} `))
  if (!label) return series !== undefined && work.position !== null ? { base: series, number: work.position, title: work.subtitle ?? '', marked: true } : null
  if (series === undefined) return label
  // "Blacksad Arctic Nation - Volume 2", of the series Blacksad.
  const between = fold(label.base) === fold(series) ? '' : label.base.slice(series.length).replace(/^[^\p{L}\p{N}]+/u, '')
  return { base: between ? series : label.base, number: label.number, title: label.title || between, marked: true }
}

function clusterOf(entries: readonly Numbered[]): Cluster[] {
  let clusters: Cluster[] = []
  for (const entry of entries) {
    const { work, label } = entry
    const tags = work.series.map(fold)
    const into: Cluster = { bases: [label.base], numbered: [entry], unnumbered: [], authorKeys: new Set(work.authorKeys), tags: new Set(tags), teams: false }
    const apart: Cluster[] = []
    for (const cluster of clusters) {
      const named =
        cluster.bases.some((base) => sameName(label.base, base)) ||
        // The same series under its names in two languages: a shared tag that is one of those names.
        tags.some((tag) => cluster.tags.has(tag) && (tag === fold(label.base) || cluster.bases.some((base) => tag === fold(base))))
      if (!named || !compatibleAuthors(into.authorKeys, cluster.authorKeys)) {
        apart.push(cluster)
        continue
      }
      into.numbered.push(...cluster.numbered)
      for (const base of cluster.bases) if (!into.bases.includes(base)) into.bases.push(base)
      for (const key of cluster.authorKeys) into.authorKeys.add(key)
      for (const tag of cluster.tags) into.tags.add(tag)
    }
    apart.push(into)
    clusters = apart
  }
  return joinTeams(clusters)
}

/** "Spirou et Fantasio" went from one team of authors to the next: comics of one name, none of whose volumes is in two of them. */
function joinTeams(clusters: readonly Cluster[]): Cluster[] {
  const joined: Cluster[] = []
  for (const cluster of clusters) {
    const numbers = new Set(cluster.numbered.map((n) => n.label.number))
    const drawn = (c: Cluster): boolean => c.numbered.some((n) => n.work.kind !== 'book')
    const same = joined.find(
      (other) =>
        (drawn(cluster) || drawn(other)) &&
        // One word is too common a name: two different comics are called "Invincible".
        cluster.bases.some((base) => fold(base).includes(' ') && other.bases.some((name) => fold(name) === fold(base))) &&
        !other.numbered.some((n) => numbers.has(n.label.number))
    )
    if (!same) {
      joined.push(cluster)
      continue
    }
    same.teams = true
    same.numbered.push(...cluster.numbered)
    for (const base of cluster.bases) if (!same.bases.includes(base)) same.bases.push(base)
    for (const key of cluster.authorKeys) same.authorKeys.add(key)
    for (const tag of cluster.tags) same.tags.add(tag)
  }
  return joined
}

/** The name most entries use, in Latin letters when one of them is. */
function usualName(names: readonly string[]): string {
  const counts = new Map<string, { name: string; count: number }>()
  for (const name of names) {
    const seen = counts.get(fold(name))
    if (seen) seen.count++
    else counts.set(fold(name), { name, count: 1 })
  }
  return [...counts.values()].sort((a, b) => Number(isLatin(b.name)) - Number(isLatin(a.name)) || b.count - a.count)[0]!.name
}

/** A book's own title, unless only its edition's is in Latin letters. */
const readableTitle = (work: Work): string => (!isLatin(work.title) && work.editionTitle && isLatin(work.editionTitle) ? work.editionTitle : work.title)

function seriesGroup(cluster: Cluster): Group {
  const numbered = cluster.numbered.sort((a, b) => byReaders(a.work, b.work))
  const volumes: NonNullable<Group['volumes']> = new Map()
  for (const { work, label } of numbered) {
    const same = volumes.get(label.number)
    if (same) same.push({ work, title: label.title })
    else volumes.set(label.number, [{ work, title: label.title }])
  }
  const works = [...numbered.map((n) => n.work), ...cluster.unnumbered].sort(byReaders)
  // A shelf label on one volume does not make the series a manga.
  const mangas = works.filter((w) => w.kind === 'manga').length
  const comics = works.filter((w) => w.kind === 'comic').length
  const kind = mangas > comics ? 'manga' : comics > 0 ? 'comic' : 'book'
  const editionBases = numbered.flatMap(({ work }) => (work.editionTitle && volumeLabel(work.editionTitle, null, kind !== 'book')?.base) || [])
  const title = usualName([...numbered.map((n) => n.label.base), ...(cluster.bases.some(isLatin) ? [] : editionBases)])
  const tags = [...cluster.tags].filter((tag) => cluster.bases.some((base) => fold(base) === tag) || fold(title) === tag)
  const names = new Map([title, ...cluster.bases, ...editionBases, ...tags].reverse().map((name) => [fold(name), name]))
  const authors = cluster.teams ? new Map(works.flatMap((work) => work.authors).map((name) => [personKey(name), name])) : null
  return { kind, title, works, volumes, names: [...names.values()].reverse(), authors: authors ? [...authors.values()] : works[0]!.authors }
}

// Words that say what the book is, not which one.
const PLAIN_SUBTITLE = /^(?:by\s|(?:an?|the|une?)\s+(?:\p{L}+\s+)?(?:graphic novel|comic|collection|novella)|(?:graphic novel|comics?|roman graphique|bande dessin[ée]e)$)/iu

/** What tells a comic from the others of its name: "Batman", "year one". Null when it is the name of its series ("Les aventures de Tintin"). */
export function ownSubtitle(work: Work): string | null {
  const { subtitle } = work
  if (work.kind !== 'comic' || !subtitle || !isLatin(subtitle) || PLAIN_SUBTITLE.test(subtitle) || labelOf(work)) return null
  const key = fold(subtitle)
  return key === fold(work.title) || work.series.some((name) => fold(name) === key) ? null : subtitle
}

/** Two stories of one hero: "Batman", "year one" and "Batman", "dark victory". */
export function toldApart(a: Work, b: Work): boolean {
  const [one, other] = [ownSubtitle(a), ownSubtitle(b)]
  return one !== null && other !== null && !sameName(one, other)
}

/** Two volumes of one series, or one volume and the whole of it. */
const apartInSeries = (a: Work, b: Work): boolean => a.position !== b.position && a.series.some((name) => b.series.some((other) => fold(name) === fold(other)))

/** Every name of a book. A story of one hero goes by its own: an edition of "The Dark Knight Returns" is titled "Batman", and so is "Batman", "year one". */
function namesOutside(work: Work, titles: readonly string[]): string[] {
  const { title, editionTitle } = work
  const subtitle = ownSubtitle(work)
  if (subtitle === null) return editionTitle ? [...titles, editionTitle] : [...titles]
  return [`${title} ${subtitle}`, subtitle, ...(editionTitle && !sameName(editionTitle, title) ? [editionTitle] : [])]
}

/** One book under two entries. Editions are often titled after the series ("The Hunger Games" for "Catching Fire"), so theirs count only outside it. */
function sameBook(work: Work, first: Work, base: string | null): boolean {
  if (toldApart(work, first)) return false
  const own = [work.title, withoutPart(work.title), ...(base === null ? [] : [base])]
  const firstOwn = [first.title, withoutPart(first.title)]
  if (own.some((title) => firstOwn.some((other) => sameName(title, other)))) return true
  if (apartInSeries(work, first)) return false
  const firstNames = namesOutside(first, firstOwn)
  return namesOutside(work, own).some((title) => firstNames.some((other) => sameName(title, other)))
}

export function groupWorks(works: readonly Work[]): Group[] {
  const sorted = [...works].sort(byReaders)
  const labels = new Map(sorted.map((work) => [work, labelOf(work)]))
  const loose = sorted.filter((work) => !labels.get(work))
  const series: Cluster[] = []
  const books: { works: Work[]; authorKeys: Set<string> }[] = []

  for (const cluster of clusterOf(sorted.flatMap((work) => ({ work, label: labels.get(work)! })).filter((n) => n.label))) {
    const drawn = cluster.numbered.some((n) => n.work.kind !== 'book')
    const numbers = new Set(cluster.numbered.map((n) => n.label.number)).size
    const whole = drawn
      ? undefined
      : loose.find((work) => cluster.bases.some((base) => sameName(work.title, base)) && sharesAuthor(work.authorKeys, cluster.authorKeys))
    // "Les Misérables, tome 1" is a part of a novel people look for whole.
    if (!whole && (numbers > 1 || (drawn && cluster.numbered.some((n) => n.label.marked)))) series.push(cluster)
    else loose.push(...cluster.numbered.map((n) => n.work))
  }

  for (const work of loose.sort(byReaders)) {
    // Nothing said that "Blacksad 03" is a comic, but the series it belongs to does.
    const volume = work.kind === 'book' && !labels.get(work) ? volumeLabel(work.title, work.subtitle, true) : null
    const shelf =
      volume && collectedBase(volume.base) === null
        ? series.find(
            (c) =>
              c.numbered.some((n) => n.work.kind !== 'book') &&
              c.bases.some((name) => sameName(volume.base, name)) &&
              sharesAuthor(work.authorKeys, c.authorKeys)
          )
        : undefined
    if (shelf) {
      shelf.numbered.push({ work, label: volume! })
      continue
    }
    if (!labels.get(work) && !volume) {
      const named = series
        .filter((c) => c.numbered.some((n) => n.work.kind !== 'book') && sharesAuthor(work.authorKeys, c.authorKeys))
        .flatMap((c) => c.bases.flatMap((name) => volumeIn(name, work.title) ?? []).map((found) => ({ c, found })))[0]
      if (named) {
        named.c.numbered.push({ work, label: named.found })
        continue
      }
    }
    const base = collectedBase(work.title)
    const home = series.find(
      (c) =>
        c.bases.some((name) => sameName(work.title, name) || (base !== null && sameName(base, name))) &&
        (work.authorKeys.size === 0 || sharesAuthor(work.authorKeys, c.authorKeys))
    )
    if (home) {
      home.unnumbered.push(work)
      continue
    }
    const label = labels.get(work)
    const own = label && work.kind === 'book' ? label.base : null
    const twin = books.find(({ works: [first], authorKeys }) => first!.kind === work.kind && sameBook(work, first!, own) && sharesAuthor(work.authorKeys, authorKeys))
    if (twin) twin.works.push(work)
    else books.push({ works: [work], authorKeys: work.authorKeys })
  }

  return [
    ...series.map(seriesGroup),
    ...books.map(({ works: all }): Group => {
      const first = all[0]!
      const subtitle = ownSubtitle(first)
      const title = subtitle ? `${first.title}: ${subtitle}` : readableTitle(first)
      const names = [title, ...(subtitle ? [subtitle] : []), first.title, ...(first.editionTitle ? [first.editionTitle] : [])]
      return { kind: first.kind, title, works: all, volumes: null, names: [...new Set(names)], authors: first.authors }
    })
  ]
}

/** Entries that print a famous title and its author's name in their own title, signed by someone else. */
export function isKnockOff(work: Work, others: readonly Work[]): boolean {
  const title = ` ${fold(work.title)} `
  return others.some(
    (other) =>
      other.readers > work.readers &&
      title.includes(` ${fold(other.title)} `) &&
      other.authors.some((author) => title.includes(` ${fold(author)} `)) &&
      !sharesAuthor(work.authorKeys, other.authorKeys)
  )
}

const MAX_GAP = 10

/**
 * The volumes from 1 to the last one known: catalogs miss some of a long series, and volume 21 means there
 * are 20 before it. A number far beyond the others is a mistake in the catalog and ends the list. When the
 * catalog knows none of the first ones, the list starts at the lowest it knows.
 */
export function fillVolumes(known: Iterable<number>, atLeast = 0): number[] {
  const numbers = [...new Set(known)].sort((a, b) => a - b)
  const late = atLeast === 0 && numbers.length > 0 && numbers[0]! > MAX_GAP
  let last = late ? numbers[0]! : atLeast
  for (const n of numbers) {
    if (n > last + MAX_GAP) break
    last = Math.max(last, n)
  }
  const first = late ? numbers[0]! : numbers[0] === 0 ? 0 : 1
  return last < first ? [] : Array.from({ length: last - first + 1 }, (_, i) => first + i)
}
