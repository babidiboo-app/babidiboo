// Every edition the catalog lists for a book, one language at a time; the app's own language is shown first. Audiobooks
// have a button of their own: the catalog seldom says their language.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { BookEdition, BookEditions } from '@shared/types'
import { call } from '../../lib/babi'
import { Cover, errorText } from '../../components/media'
import { endonym, orderLanguages } from '../../components/LanguageLabel'

interface Group {
  key: string
  name: string
  editions: BookEdition[]
}

/** The catalog's words for a recording: "Audio CD", "MP3 CD", "Audio cassette", "Audible Audio". */
const isAudio = ({ format }: BookEdition): boolean => /audi[ob]|mp3|cassette|sound recording|compact dis[ck]|^cds?$/i.test(format ?? '')

/** The editions of each language: `own` first, then the app's usual order, then those that do not say. */
function byLanguage(editions: readonly BookEdition[], own: string): [string | null, BookEdition[]][] {
  const groups = new Map<string | null, BookEdition[]>()
  for (const edition of editions) {
    const group = groups.get(edition.language)
    if (group) group.push(edition)
    else groups.set(edition.language, [edition])
  }
  const codes = orderLanguages([...groups.keys()].filter((code) => code !== null)).sort((a, b) => Number(b === own) - Number(a === own))
  return [...codes, null].flatMap((code) => {
    const group = groups.get(code)
    return group ? [[code, group] as [string | null, BookEdition[]]] : []
  })
}

/** `coverUrl`: the book's own, for the editions that have none. */
export function Editions({ bookId, coverUrl }: { bookId: string; coverUrl: string | null }) {
  const { t, i18n } = useTranslation('books')
  const [found, setFound] = useState<BookEditions | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [shown, setShown] = useState<string | null>(null)
  const latest = useRef(0)

  const load = useCallback(async () => {
    const mine = ++latest.current
    setFailed(null)
    try {
      const editions = await call('books.editions', { bookId })
      if (mine === latest.current) setFound(editions)
    } catch (e) {
      if (mine === latest.current) setFailed(errorText(t, e))
    }
  }, [bookId, t])
  useEffect(() => {
    void load()
    return () => void latest.current++
  }, [load])

  if (found?.editions.length === 0) return null
  const text = found?.editions.filter((edition) => !isAudio(edition)) ?? []
  const audio = found?.editions.filter(isAudio) ?? []
  const groups: Group[] = byLanguage(text, i18n.language).map(([code, editions]) => ({ key: code ?? '', name: code ? endonym(code) : t('editions.noLanguage'), editions }))
  // Right after the person's own language, so it is seen.
  if (audio.length > 0) groups.splice(1, 0, { key: 'audio', name: t('editions.audiobooks'), editions: audio })
  const group = groups.find(({ key }) => key === shown) ?? groups[0]
  return (
    <>
      <div className="edh">
        <h2 className="sec">{t('editions.title')}</h2>
        {groups.length > 1 ? (
          <div className="bk-langs" role="group" aria-label={t('editions.title')}>
            {groups.map(({ key, name }) => (
              <button key={key} type="button" aria-pressed={key === group!.key} onClick={() => setShown(key)}>
                {name}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      {failed ? (
        <div className="stat" role="alert">
          <p>{failed}</p>
          <button className="btn" onClick={() => void load()}>
            {t('retry')}
          </button>
        </div>
      ) : null}
      {!found && !failed ? (
        <p className="mute" role="status">
          {t('loading')}
        </p>
      ) : null}
      {group ? (
        <div className="gal">
          {group.editions.map((edition, i) => (
            <div key={`${group.key}${i}`} className="ed">
              <div className="cov">
                <Cover src={edition.coverUrl} fallback={coverUrl} alt={edition.title} />
              </div>
              <b>{edition.publisher ?? t('editions.noPublisher')}</b>
              {[
                [edition.year, edition.format].filter(Boolean).join(' · '),
                edition.pages && t('editions.pages', { count: edition.pages }),
                group.key === 'audio' && edition.language && endonym(edition.language)
              ].map((line, n) => (line ? <span key={n}>{line}</span> : null))}
            </div>
          ))}
        </div>
      ) : null}
      {found && found.more > 0 ? <p className="mute">{t('editions.more', { count: found.more })}</p> : null}
    </>
  )
}
