import { Fragment } from 'react'
import type { Person } from '@shared/types'
import { Poster } from './Poster'

interface LinksProps<T extends { id: number; name: string }> {
  items: T[]
  /** Tooltip of one name: what clicking it shows. */
  tip(item: T): string
  onOpen(item: T): void
}

/** Names in a details page's facts (directors, creators, genres), comma-separated, each opening its own page. */
export function NameLinks<T extends { id: number; name: string }>({ items, tip, onOpen }: LinksProps<T>) {
  return (
    <>
      {items.map((item, i) => (
        <Fragment key={item.id}>
          {i > 0 ? ', ' : null}
          <button className="lnk" title={tip(item)} onClick={() => onOpen(item)}>
            {item.name}
          </button>
        </Fragment>
      ))}
    </>
  )
}

interface CastProps {
  cast: Person[]
  tip(person: Person): string
  onOpen(person: Person): void
}

/** The cast row of a movie or show page: photo, name and character, each card opening that actor's page. */
export function CastList({ cast, tip, onOpen }: CastProps) {
  return (
    <ul className="cast">
      {cast.map((person, i) => (
        <li key={`${person.id}-${i}`}>
          <button className="person" title={tip(person)} onClick={() => onOpen(person)}>
            <Poster src={person.photoUrl} width={96} height={144} />
            <b className="nm">{person.name}</b>
            {person.role ? <span className="role">{person.role}</span> : null}
          </button>
        </li>
      ))}
    </ul>
  )
}
