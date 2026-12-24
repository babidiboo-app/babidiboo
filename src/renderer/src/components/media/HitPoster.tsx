// Original-language posters, filled in after the results (SPEC "Titles and posters"). A movie or show hit
// arrives with the poster TMDB gives in the app language (`posterUrl`) and, when the original-language one
// may differ, that language (`posterLanguage`). Screens show the hit at once; a card with a
// `posterLanguage` shows "..." in its poster box and asks for its poster here, then shows the answer (or
// its own poster when there is none in that language). One picture per box: nothing is downloaded only to
// be replaced, and the box never changes size. Asks go to main one at a time, in the order the cards
// appeared; a card that leaves the screen drops its ask if it has not started, and a card that comes back
// joins its ask instead of queueing a new one.
import { useEffect, useState } from 'react'
import { call } from '../../lib/babi'
import { Poster } from './Poster'

export type PosterKind = 'movie' | 'show'

interface PosterHit {
  tmdbId: number
  posterUrl: string | null
  posterLanguage: string | null
}

interface Ask {
  kind: PosterKind
  tmdbId: number
  language: string
  waiting: Set<(url: string | null) => void>
}

/** Answers already had, per key: the original-language poster, or null when the hit's own one stays. */
const known = new Map<string, string | null>()
/** Asks not started yet, oldest first (Map keeps insertion order). */
const queue = new Map<string, Ask>()
/** The ask main is answering; a card that comes back meanwhile joins it. */
const inflight = new Map<string, Ask>()
let busy = false

const keyOf = (kind: PosterKind, tmdbId: number, language: string): string => `${kind}:${tmdbId}:${language}`

function pump(): void {
  if (busy) return
  const next = queue.entries().next()
  if (next.done) return
  const [key, ask] = next.value
  queue.delete(key)
  inflight.set(key, ask)
  busy = true
  call(ask.kind === 'movie' ? 'movies.poster' : 'tv.poster', { tmdbId: ask.tmdbId, language: ask.language })
    .catch(() => null)
    .then((url) => {
      known.set(key, url)
      inflight.delete(key)
      busy = false
      for (const done of ask.waiting) done(url)
      pump()
    })
}

/** Asks for one poster; `done` hears the answer. Returns the drop: it forgets `done`, and the ask if nobody else waits. */
function want(kind: PosterKind, tmdbId: number, language: string, done: (url: string | null) => void): () => void {
  const key = keyOf(kind, tmdbId, language)
  let ask = inflight.get(key) ?? queue.get(key)
  if (!ask) {
    ask = { kind, tmdbId, language, waiting: new Set() }
    queue.set(key, ask)
  }
  ask.waiting.add(done)
  pump()
  const mine = ask
  return () => {
    mine.waiting.delete(done)
    if (mine.waiting.size === 0 && queue.get(key) === mine) queue.delete(key)
  }
}

/** The poster to show for a hit, and whether it is still being asked for. */
function useShownPoster(kind: PosterKind, hit: PosterHit): { src: string | null; pending: boolean } {
  const { tmdbId, posterUrl, posterLanguage } = hit
  const key = posterLanguage ? keyOf(kind, tmdbId, posterLanguage) : null
  const [found, setFound] = useState<{ key: string; url: string | null } | null>(null)

  useEffect(() => {
    if (!key || !posterLanguage || known.has(key)) return
    return want(kind, tmdbId, posterLanguage, (url) => setFound({ key, url }))
  }, [key, kind, tmdbId, posterLanguage])

  if (!key) return { src: posterUrl, pending: false }
  const answer = known.has(key) ? { url: known.get(key) ?? null } : found?.key === key ? found : null
  if (!answer) return { src: null, pending: true }
  return { src: answer.url ?? posterUrl, pending: false }
}

interface Props {
  kind: PosterKind
  hit: PosterHit
  width: number
  height: number
  alt?: string
}

/** A movie or show poster (card or page) that shows the original-language picture once it is known. */
export function HitPoster({ kind, hit, ...box }: Props) {
  const { src, pending } = useShownPoster(kind, hit)
  return <Poster src={src} pending={pending} {...box} />
}

/** Tests only: forget every answer and ask. */
export function resetShownPosters(): void {
  known.clear()
  queue.clear()
  inflight.clear()
  busy = false
}
