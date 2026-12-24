// What one service said about a link, before it becomes import lines (index.ts).
import { AppError } from '@shared/errors'

export interface Song {
  artist: string
  title: string
  /** Only when the service names it with the song. */
  album: string | null
  /** The song's length, when the service gives it. */
  durationSeconds?: number
}

/** A length the service gave in `unit` (1000 for milliseconds), as whole seconds; nothing when it gave none. */
export const lengthOf = (value: unknown, unit = 1): { durationSeconds: number } | Record<string, never> => {
  const seconds = typeof value === 'number' && Number.isFinite(value) ? Math.round(value / unit) : 0
  return seconds > 0 ? { durationSeconds: seconds } : {}
}

export type Found =
  | { kind: 'song'; song: Song }
  | { kind: 'album'; artist: string; title: string }
  | { kind: 'playlist'; name: string | null; songs: Song[]; /** Songs of the playlist the service would not show (Spotify past 100). */ unread?: number }

/** A playlist is read up to this many songs: as many as one playlist file takes (`playlists.save`). */
export const MAX_SONGS = 5000

/** At most this many pages per playlist, whatever a service answers. */
export const MAX_PAGES = 60

export type Json = Record<string, unknown>
export const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

/** `node.a.b.0.c`, or undefined as soon as a step is missing. */
export const dig = (node: unknown, ...path: (string | number)[]): unknown =>
  path.reduce<unknown>((at, key) => (Array.isArray(at) ? at[key as number] : isObject(at) ? at[key as string] : undefined), node)

export const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

/** Nothing at this address (the screen gets its own words for it, index.ts). */
export const missing = (why: string): AppError => new AppError('NOT_FOUND', why)

/** The service answered, but not in a shape we can read: like a failed request, worth trying again later. */
export const unreadable = (host: string, cause?: unknown): AppError =>
  new AppError('NETWORK', `Unreadable answer from ${host}`, cause === undefined ? undefined : { cause })
