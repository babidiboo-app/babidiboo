// The names on a movie or show page (cast, directors, creators, genres) open a page of related
// titles. Everything the new page needs for its header travels in the nav params, so the page
// itself asks TMDB one thing: the list.
import { useTranslation } from 'react-i18next'
import type { Genre, Person } from '@shared/types'
import { useNav } from '../../app/nav'

/** How the person is linked to the page they were clicked on: it words their page's header. */
export type RoleKind = 'cast' | 'director' | 'creator'

export function useBrowseLinks(kind: 'movie' | 'show', fromTitle: string) {
  const { t } = useTranslation('browse')
  const nav = useNav()
  return {
    personTip: (person: Person) => t('personTip', { name: person.name }),
    genreTip: (genre: Genre) => t(kind === 'movie' ? 'movieGenreTip' : 'showGenreTip', { name: genre.name }),
    openPerson: (person: Person, roleKind: RoleKind) =>
      nav.go('person', {
        personId: person.id,
        name: person.name,
        role: person.role,
        roleKind,
        from: kind,
        fromTitle,
        ...(person.photoUrl ? { photo: person.photoUrl } : {})
      }),
    openGenre: (genre: Genre) => nav.go('genre', { genreId: genre.id, name: genre.name, kind, from: kind, fromTitle })
  }
}
