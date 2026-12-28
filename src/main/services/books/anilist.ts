// AniList: the catalog of manga (docs.anilist.co).
import { fold } from '@shared/fuzzy'
import type { PoliteClient } from '../../http/polite'
import { aniListCover } from './images'
import { personKey } from './openLibrary'

export interface Manga {
  id: number
  title: string
  /** English, romanised and original names, then the others it goes by. */
  titles: string[]
  /** The name in its own script, as Open Library lists it. */
  nativeTitle: string | null
  englishTitle: string | null
  /** The Japanese name in Latin letters. */
  romajiTitle: string | null
  authors: string[]
  nativeAuthors: string[]
  authorKeys: Set<string>
  /** Without who wrote the novel it is drawn from. */
  drawnByKeys: Set<string>
  year: number | null
  coverUrl: string | null
  /** Published volumes; null while the series runs. */
  volumeCount: number | null
  oneBook: boolean
  popularity: number
  description: string | null
}

interface RawManga {
  id: number
  format?: string | null
  title?: { romaji?: string | null; english?: string | null; native?: string | null }
  synonyms?: string[]
  volumes?: number | null
  status?: string | null
  startDate?: { year?: number | null }
  popularity?: number | null
  isAdult?: boolean | null
  coverImage?: { extraLarge?: string | null }
  staff?: { edges?: { role?: string | null; node?: { name?: { full?: string | null; native?: string | null } } }[] }
  description?: string | null
}

const FIELDS = `id format title{romaji english native} synonyms volumes status startDate{year} popularity isAdult coverImage{extraLarge}
staff(perPage:8,sort:RELEVANCE){edges{role node{name{full native}}}}`
const SEARCH = `query($q:String){Page(perPage:25){media(search:$q,type:MANGA,format_not:NOVEL,isAdult:false,sort:SEARCH_MATCH){${FIELDS}}}}`
const DETAILS = `query($id:Int){Media(id:$id,type:MANGA){${FIELDS} description(asHtml:false)}}`

const MAKER = /\b(?:story|art|original creator|author|illustration)\b/i
const NOVELIST = /original (?:creator|story|work)/i
const HELPER = /assist|letter|translat|touch|design|cover|editor/i

const ENTITIES: Record<string, string> = { amp: '&', quot: '"', lt: '<', gt: '>', nbsp: ' ', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', hellip: '…' }

/** AniList descriptions carry line breaks and italics as HTML, and end with where the text comes from. */
function plainText(html: string): string {
  return html
    .replace(/<br\s*\/?>\s*/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(?:#(\d+)|(\w+));/g, (all, code?: string, name?: string) => (code ? String.fromCodePoint(Number(code)) : (ENTITIES[name!] ?? all)))
    .replace(/\n*\(?source:[\s\S]*$/i, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** "Dragonball Z" for "Dragon Ball": the name of a part whose volumes are numbered anew, not another name of the whole. */
const isLaterPart = (name: string, title: string): boolean => {
  const [part, whole] = [name, title].map((text) => fold(text).replaceAll(' ', ''))
  return /\s\p{L}$/u.test(name) && part!.slice(0, -1) === whole
}

function mangaOf(raw: RawManga): Manga | null {
  const title = raw.title?.english ?? raw.title?.romaji ?? raw.title?.native
  if (!title || raw.isAdult || raw.format === 'NOVEL') return null
  const main = [title, raw.title?.romaji, raw.title?.native]
  const synonyms = (raw.synonyms ?? []).filter((name) => !main.some((own) => own && isLaterPart(name, own)))
  const makers = (raw.staff?.edges ?? []).filter((e) => MAKER.test(e.role ?? '') && !HELPER.test(e.role ?? ''))
  const authors = [...new Set(makers.flatMap((e) => e.node?.name?.full ?? []))]
  const nativeAuthors = [...new Set(makers.flatMap((e) => e.node?.name?.native ?? []))]
  const drawnBy = makers.filter((e) => !NOVELIST.test(e.role ?? '')).flatMap((e) => [e.node?.name?.full ?? [], e.node?.name?.native ?? []].flat())
  return {
    id: raw.id,
    title,
    titles: [...new Set([...main, ...synonyms].filter((t): t is string => Boolean(t)))],
    nativeTitle: raw.title?.native ?? null,
    englishTitle: raw.title?.english ?? null,
    romajiTitle: raw.title?.romaji ?? null,
    authors,
    nativeAuthors,
    authorKeys: new Set([...authors, ...nativeAuthors].map(personKey)),
    drawnByKeys: new Set(drawnBy.map(personKey)),
    year: raw.startDate?.year ?? null,
    coverUrl: aniListCover(raw.coverImage?.extraLarge),
    volumeCount: raw.volumes ?? null,
    oneBook: raw.format === 'ONE_SHOT' || (raw.status === 'FINISHED' && raw.volumes === 1),
    popularity: raw.popularity ?? 0,
    description: raw.description ? plainText(raw.description) || null : null
  }
}

export interface AniList {
  search(query: string): Promise<Manga[]>
  /** Rejects with AppError NOT_FOUND when there is no such manga. */
  manga(id: number): Promise<Manga | null>
}

export function createAniList(http: PoliteClient): AniList {
  const ask = <T>(query: string, variables: Record<string, unknown>): Promise<{ data: T }> =>
    http.json<{ data: T }>({
      url: 'https://graphql.anilist.co',
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ query, variables }),
      idempotent: true,
      timeoutMs: 15_000
    })

  return {
    async search(q) {
      const { data } = await ask<{ Page: { media: RawManga[] } }>(SEARCH, { q })
      return data.Page.media.flatMap((raw) => mangaOf(raw) ?? [])
    },
    async manga(id) {
      const { data } = await ask<{ Media: RawManga }>(DETAILS, { id })
      return mangaOf(data.Media)
    }
  }
}
