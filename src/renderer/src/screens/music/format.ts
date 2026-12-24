// Small display helpers for the music screens.
import type { AlbumKind, SongKind } from '@shared/types'

/** "2.62 M", "840 k", "312"; null when nobody listened (nothing to show). */
export function formatCount(n: number, language: string): string | null {
  if (!(n > 0)) return null
  const fmt = (value: number, digits: number) =>
    new Intl.NumberFormat(language, { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(value)
  if (n >= 1e6) return `${fmt(n / 1e6, 2)} M`
  if (n >= 1e3) return `${fmt(n / 1e3, 1)} k`
  return fmt(n, 0)
}

/** 187000 → "3:07". */
export function formatLength(ms: number | null): string | null {
  if (ms === null || !(ms > 0)) return null
  const total = Math.round(ms / 1000)
  const seconds = total % 60
  return `${Math.floor(total / 60)}:${seconds < 10 ? '0' : ''}${seconds}`
}

export type ChipClass = 'live' | 'remix' | 'demo' | 'other'

/** Colour class of a kind label (SPEC: Live orange, Remix purple, Demo teal, the rest grey). */
export function chipClass(kind: SongKind | AlbumKind): ChipClass {
  if (kind === 'Live') return 'live'
  if (kind === 'Remix' || kind === 'DJ-mix') return 'remix'
  if (kind === 'Demo') return 'demo'
  return 'other'
}

/** "A1" stays as printed; plain numbers get a leading zero ("01"), like the numbered files. */
export function trackNumber(number: string): string {
  return /^\d$/.test(number) ? `0${number}` : number
}

export function joinParts(parts: ReadonlyArray<string | null | undefined | false>): string {
  return parts.filter((p): p is string => Boolean(p)).join(' · ')
}
