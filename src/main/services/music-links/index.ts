// A pasted Spotify, Deezer or YouTube Music link, read into import lines (SPEC "Music — links"). The
// link only names the music: the lines are matched to the catalog and fetched the usual way. No account
// and no key: each service's public pages or API, one request at a time.
import { setTimeout as delay } from 'node:timers/promises'
import { AppError } from '@shared/errors'
import type { LinkContents, LinkSource } from '@shared/types'
import type { PoliteClient } from '../../http/polite'
import type { Recipes } from '../music-fetch/ytmusic'
import { ItemList } from '../music-import/items'
import { readDeezer } from './deezer'
import type { Found } from './found'
import { parseLink } from './parse'
import { readSpotify } from './spotify'
import { readYoutube } from './youtube'

/** What the screen is told, in the person's language: not a link we read; nothing there; a playlist without songs; a playlist without a name. */
export type LinkProblem = 'unsupported' | 'notFound' | 'empty' | 'untitled'

export interface MusicLinksDeps {
  http: PoliteClient
  /** How YouTube Music is asked (music-fetch/recipe.ts). */
  recipes: Recipes
  say(problem: LinkProblem): string
  /** Waits for the next YouTube Music slot: the downloads' own pacing (music-fetch), so reading a link and downloading share it. */
  pace(): Promise<void>
  now?: () => number
}

export interface MusicLinks {
  read(url: string): Promise<LinkContents>
}

/** The lines of what a service said: one song, one album, or a playlist's songs in order (each kept once). */
function contents(source: LinkSource, found: Found, untitled: string): LinkContents {
  const list = new ItemList()
  if (found.kind === 'song') {
    list.add({ kind: 'song', ...found.song, group: 'liked', playlist: null })
    return { source, kind: 'song', name: found.song.title, items: list.items }
  }
  if (found.kind === 'album') {
    list.add({ kind: 'album', artist: found.artist, title: found.title, album: null, group: 'albums', playlist: null })
    return { source, kind: 'album', name: found.title, items: list.items }
  }
  const name = found.name ?? untitled
  for (const song of found.songs) list.add({ kind: 'song', ...song, group: 'playlist', playlist: name })
  return { source, kind: 'playlist', name, items: list.items, ...(found.unread ? { unread: found.unread } : {}) }
}

export function createMusicLinks(deps: MusicLinksDeps): MusicLinks {
  const { http, recipes, say, pace, now = Date.now } = deps
  const ask = { http, recipes, now: () => new Date(now()), pace }

  return {
    async read(url) {
      const ref = parseLink(url)
      if (!ref) throw new AppError('INVALID_REQUEST', say('unsupported'))
      let found: Found
      try {
        found =
          ref.source === 'deezer'
            ? await readDeezer(http, ref)
            : ref.source === 'spotify'
              ? await readSpotify(http, ref.kind, ref.id)
              : await readYoutube(ask, ref.kind, ref.id)
      } catch (error) {
        if (error instanceof AppError && error.code === 'NOT_FOUND') throw new AppError('NOT_FOUND', say('notFound'), { cause: error })
        throw error
      }
      const read = contents(ref.source, found, say('untitled'))
      if (read.items.length === 0) throw new AppError('NOT_FOUND', say(read.kind === 'playlist' ? 'empty' : 'notFound'))
      return read
    }
  }
}
