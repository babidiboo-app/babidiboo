// What a film or show is, for the sites that specialise in one kind of thing (SPEC: Indexers › Content sites).
import type { ContentKind } from '@shared/types'

/** TMDB's Animation genre: the same id for movies and TV. */
export const ANIMATION_GENRE_ID = 16

/** Japanese animation is 'anime': TMDB files it under Animation and says it was made in Japanese. */
export function videoContent(genres: readonly { id: number }[], originalLanguage: string | null): ContentKind[] {
  return originalLanguage === 'ja' && genres.some((g) => g.id === ANIMATION_GENRE_ID) ? ['anime'] : []
}
