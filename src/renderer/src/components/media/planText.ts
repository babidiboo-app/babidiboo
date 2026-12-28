// What an offer of several copies says of them all, in plain words: shared by the question about copies outside the
// limits (GrabScope) and the closest copies (LanguageModals).
import type { TFunction } from 'i18next'
import type { CopiesPlan } from '@shared/types'
import { formatSize } from './format'

/** "16 copies · about 24 GB in all"; no full total when a copy does not state its size. */
export function planSizeText({ copies, bytes, unsized }: CopiesPlan, t: TFunction, language: string): string {
  return t(unsized === copies ? 'grab.nearMiss.planSizeUnknown' : unsized > 0 ? 'grab.nearMiss.planSizeAtLeast' : 'grab.nearMiss.planSize', { copies, size: formatSize(bytes, language) })
}

/** "From 467 MB to 10.8 GB an episode."; null when a copy does not tell. */
export function planEpisodeText({ episodeBytes }: CopiesPlan, t: TFunction, language: string): string | null {
  if (!episodeBytes) return null
  const from = formatSize(episodeBytes.min, language)
  const to = formatSize(episodeBytes.max, language)
  return from === to ? t('grab.nearMiss.episodeSize', { size: from }) : t('grab.nearMiss.planEpisodeSize', { from, to })
}

/** How many wanted episodes the one copy, or none of the copies, holds; null when every one is there. */
export function leftText(left: number, of: 'copy' | 'plan', t: TFunction): string | null {
  return left > 0 ? t(of === 'plan' ? 'grab.nearMiss.planLeft' : 'grab.nearMiss.copyLeft', { count: left }) : null
}
