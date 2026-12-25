import { useTranslation } from 'react-i18next'
import type { BookHit } from '@shared/types'
import { ActionButtons, MarkBadge, Poster } from '../../components/media'
import { GrabButtons } from '../../components/media/GrabButtons'

interface Props {
  book: BookHit
  onOpen(book: BookHit): void
}

/** One search result: cover, title, authors, which of the three kinds it is, mark and the two actions. */
export function BookCard({ book, onOpen }: Props) {
  const { t } = useTranslation('books')
  const open = () => onOpen(book)
  return (
    <article className="card movie">
      <span className="cur" />
      <button className="pic" aria-label={t('open', { title: book.title })} onClick={open}>
        <Poster src={book.coverUrl} width={84} height={126} whenSeen />
      </button>
      <div className="mi2">
        <h3>
          <button className="tl" onClick={open}>
            {book.title}
            {book.year ? <span className="yr"> ({book.year})</span> : null}
          </button>
        </h3>
        <div className="meta">
          <span className="chip kind">{t(`kind.${book.kind}`)}</span>
          <MarkBadge mark={book.mark} />
        </div>
        <p className="ov one">{book.authors.join(', ')}</p>
        <div className="btns">
          {book.kind === 'book' ? (
            <ActionButtons small listen target={{ kind: 'book', bookId: book.id }} title={book.title} />
          ) : (
            // A comic or manga may run to a hundred volumes, and a search result does not say: one press must not
            // fetch them all, so both buttons open the page where the volumes are chosen.
            <GrabButtons small target={{ kind: 'bookSeries', bookId: book.id }} autoTip={t('openSeries')} onAuto={open} onInteractive={open} />
          )}
        </div>
      </div>
    </article>
  )
}
