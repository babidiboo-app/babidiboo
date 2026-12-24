// Screen registry. Each slice replaces only the lines of its own screens with its component
// (screens/<area>/…). Placeholders keep every tab reachable until then.
import type { ComponentType } from 'react'
import type { Screen } from '../app/nav'
import { Book, Books } from './books'
import { GenreScreen, PersonScreen } from './browse'
import { Interactive } from './interactive/Interactive'
import { Movie, Movies } from './movies'
import { AlbumScreen, ArtistScreen, MusicScreen, SongScreen } from './music'
import { Placeholder } from './Placeholder'
import { ImportScreen } from './import/ImportScreen'
import { Downloads } from './downloads'
import { SettingsScreen } from './settings/SettingsScreen'
import { Show, TvShows } from './tv'

const placeholder = (ns: string): ComponentType => {
  const Screen = () => <Placeholder ns={ns} />
  Screen.displayName = `Placeholder(${ns})`
  return Screen
}

export const SCREENS: Record<Screen, ComponentType> = {
  movies: Movies,
  movie: Movie,
  interactive: Interactive,
  tv: TvShows,
  show: Show,
  music: MusicScreen,
  artist: ArtistScreen,
  song: SongScreen,
  album: AlbumScreen,
  books: Books,
  book: Book,
  person: PersonScreen,
  genre: GenreScreen,
  downloads: Downloads,
  import: ImportScreen,
  settings: SettingsScreen
}
