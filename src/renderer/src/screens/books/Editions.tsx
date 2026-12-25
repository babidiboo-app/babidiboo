// Every edition the catalog lists for a book, by language; the app's own language is open. Audiobooks have a fold of
// their own: the catalog seldom says their language.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { BookEdition, BookEditions } from '@shared/types'
import { call } from '../../lib/babi'
import { errorText } from '../../components/media'
import { endonym, orderLanguages } from '../../components/LanguageLabel'

interface Fold {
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

export function Editions({ bookId }: { bookId: string }) {
  const { t, i18n } = useTranslation('books')
  const [found, setFound] = useState<BookEditions | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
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
  const folds: Fold[] = byLanguage(text, i18n.language).map(([code, editions]) => ({ key: code ?? '', name: code ? endonym(code) : t('editions.noLanguage'), editions }))
  // Right after the person's own language, so it is seen.
  if (audio.length > 0) folds.splice(1, 0, { key: 'audio', name: t('editions.audiobooks'), editions: audio })
  return (
    <>
      <h2 className="sec">{t('editions.title')}</h2>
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
      <div className="list">
        {folds.map(({ key, name, editions }, i) => (
          <details key={key} className="eds" open={i === 0}>
            <summary>
              {name} <span className="mute">({editions.length})</span>
            </summary>
            <div className="eps">
              {editions.map((edition, n) => (
                <div key={n} className="ep">
                  <div className="grow">
                    <div className="nm">{edition.title}</div>
                    <div className="mute">
                      {[key === 'audio' && edition.language && endonym(edition.language), edition.publisher, edition.year, edition.format, edition.isbn && `ISBN ${edition.isbn}`]
                        .filter(Boolean)
                        .join(' · ') || t('editions.noFacts')}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </details>
        ))}
      </div>
      {found && found.more > 0 ? <p className="mute">{t('editions.more', { count: found.more })}</p> : null}
    </>
  )
}
