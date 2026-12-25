// Before Auto on one book or one volume: to read or to listen to, its language, and which of the editions found
// (SPEC › Books). The best copy of any edition is chosen from the start, so one press is enough.
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { BookLanguage, FoundEdition, GrabTarget } from '@shared/types'
import { call } from '../../lib/babi'
import { endonym } from '../LanguageLabel'
import { Modal } from './LanguageModals'

export type OneBookTarget = Extract<GrabTarget, { kind: 'book' | 'bookVolume' }>

/** The book asked for, as text or read aloud. */
function wanted(target: OneBookTarget, language: BookLanguage, audio: boolean): OneBookTarget {
  return target.kind === 'book' && audio ? { ...target, language, audio } : { ...target, language }
}

interface Props {
  target: OneBookTarget
  /** Can also be had read aloud: Read or Listen is asked, Read being selected. */
  listen: boolean
  /** The app's own language first: it is the one selected. */
  languages: readonly BookLanguage[]
  /** `target` with what was chosen; `edition` absent = the best copy of any. */
  onDownload(target: OneBookTarget, edition?: string): void
  onCancel(): void
}

export function BookModal({ target, listen, languages, onDownload, onCancel }: Props) {
  const { t } = useTranslation()
  const [audio, setAudio] = useState(false)
  const [language, setLanguage] = useState(languages[0]!)
  /** null = still looking. */
  const [editions, setEditions] = useState<FoundEdition[] | null>(null)
  const [edition, setEdition] = useState<string | undefined>(undefined)

  useEffect(() => {
    let current = true
    setEditions(null)
    setEdition(undefined)
    call('grab.editions', { target: wanted(target, language, audio) }).then(
      (found) => current && setEditions(found),
      // The best copy is still on offer, and Auto says what went wrong if it cannot get it either.
      () => current && setEditions([])
    )
    return () => {
      current = false
    }
  }, [target, language, audio])

  const words = audio ? 'grab.reading' : 'grab.edition'
  const nameOf = (found: FoundEdition): string =>
    audio
      ? [found.reader ?? t('grab.reading.notStated'), found.publisher, found.form && t(`grab.reading.${found.form}`)].filter(Boolean).join(' · ')
      : [found.publisher, found.year, found.edition].filter(Boolean).join(' · ') || t('grab.edition.notStated')

  return (
    <Modal id="book-title" title={t('grab.bookLanguage.title')} narrow onCancel={onCancel}>
      <p className="mute">{t('grab.bookLanguage.text')}</p>
      {listen ? (
        <div className="bk-langs" role="group" aria-label={t('grab.reading.choice')}>
          {[false, true].map((aloud) => (
            <button key={String(aloud)} type="button" aria-pressed={aloud === audio} onClick={() => setAudio(aloud)}>
              {t(aloud ? 'grab.reading.listen' : 'grab.reading.read')}
            </button>
          ))}
        </div>
      ) : null}
      <div className="bk-langs" role="group" aria-label={t('grab.bookLanguage.title')}>
        {languages.map((code) => (
          <button key={code} type="button" aria-pressed={code === language} onClick={() => setLanguage(code)}>
            {endonym(code)}
          </button>
        ))}
      </div>
      <h3 className="lq-h">{t(`${words}.title`)}</h3>
      <div className="chs scroll bk-eds" role="group" aria-label={t(`${words}.title`)}>
        <button type="button" className="ch" aria-pressed={edition === undefined} onClick={() => setEdition(undefined)}>
          <span className="nm">{t('grab.edition.best')}</span>
          <span className="sub mute">{t(`${words}.bestSub`)}</span>
        </button>
        {editions?.map((found) => (
          <button key={found.id} type="button" className="ch" aria-pressed={edition === found.id} onClick={() => setEdition(found.id)}>
            <span className="nm">{nameOf(found)}</span>
            <span className="sub mute">{[found.format?.toUpperCase(), t('grab.edition.copies', { count: found.copies })].filter(Boolean).join(' · ')}</span>
          </button>
        ))}
      </div>
      <p className="mute" role="status">
        {editions === null ? t(`${words}.looking`) : editions.length === 0 ? t(`${words}.none`) : null}
      </p>
      <div className="btns end">
        <button type="button" className="btn" onClick={onCancel}>
          {t('actions.cancel')}
        </button>
        <button type="button" className="btn pri" data-first onClick={() => onDownload(wanted(target, language, audio), edition)}>
          {t('grab.edition.download')}
        </button>
      </div>
    </Modal>
  )
}
