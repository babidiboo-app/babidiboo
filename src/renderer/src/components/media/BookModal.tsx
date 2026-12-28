// Before Auto on one book or one volume: ebook or audiobook, its language, then the editions found, each with a button
// per format (SPEC › Books). One question at a time; a press on an answer goes on to the next.
import { Fragment, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { BookLanguage, FoundEdition, GrabTarget } from '@shared/types'
import { call } from '../../lib/babi'
import { endonym } from '../LanguageLabel'
import { PixelIcon } from '../PixelIcon'
import { Cover } from './Cover'
import { formatSize } from './format'
import { Modal } from './LanguageModals'

export type OneBookTarget = Extract<GrabTarget, { kind: 'book' | 'bookVolume' }>

/** What the window says of the book, and the cover of an edition that has none. */
export interface BookInfo {
  title: string
  authors: string[]
  coverUrl: string | null
}

/** The book asked for, as text or read aloud. */
function wanted(target: OneBookTarget, language: BookLanguage, audio: boolean): OneBookTarget {
  return target.kind === 'book' && audio ? { ...target, language, audio } : { ...target, language }
}

interface Props {
  target: OneBookTarget
  book: BookInfo
  /** Can also be had read aloud: ebook or audiobook is asked first. */
  listen: boolean
  /** The app's own language first: it has the focus. */
  languages: readonly BookLanguage[]
  /** `target` with what was chosen; `edition` (a FoundFormat id) absent = the best copy of any. */
  onDownload(target: OneBookTarget, edition?: string): void
  onCancel(): void
}

export function BookModal({ target, book, listen, languages, onDownload, onCancel }: Props) {
  const { t, i18n } = useTranslation()
  const [step, setStep] = useState<'kind' | 'language' | 'edition'>(listen ? 'kind' : 'language')
  const [audio, setAudio] = useState(false)
  const [language, setLanguage] = useState(languages[0]!)
  /** null = still looking. */
  const [editions, setEditions] = useState<FoundEdition[] | null>(null)

  useEffect(() => {
    if (step !== 'edition') return
    let current = true
    setEditions(null)
    call('grab.editions', { target: wanted(target, language, audio) }).then(
      (found) => current && setEditions(found),
      // The best copy is still on offer, and Auto says what went wrong if it cannot get it either.
      () => current && setEditions([])
    )
    return () => {
      current = false
    }
  }, [step, target, language, audio])

  const steps = listen ? ['kind', 'language', 'edition'] : ['language', 'edition']
  const stepText = t('grab.book.step', { step: steps.indexOf(step) + 1, total: steps.length })
  const cancel = (
    <button type="button" className="btn" onClick={onCancel}>
      {t('actions.cancel')}
    </button>
  )
  const back = (to: 'kind' | 'language') => (
    <button type="button" className="btn" onClick={() => setStep(to)}>
      <span aria-hidden="true">◀</span> {t('grab.book.back')}
    </button>
  )

  if (step === 'kind') {
    return (
      <Modal id="book-title" title={t('grab.book.kindTitle')} size="narrow" step={stepText} focusKey={step} onCancel={onCancel}>
        <p className="mute">{book.authors.length > 0 ? t('grab.book.by', { title: book.title, authors: book.authors.join(', ') }) : book.title}</p>
        <div className="kinds">
          {([false, true] as const).map((aloud) => (
            <button
              key={String(aloud)}
              type="button"
              data-first={aloud === audio ? '' : undefined}
              onClick={() => {
                setAudio(aloud)
                setStep('language')
              }}
            >
              <PixelIcon name={aloud ? 'music' : 'books'} size={45} />
              <b>{t(aloud ? 'grab.book.audiobook' : 'grab.book.ebook')}</b>
              <span>{t(aloud ? 'grab.book.audiobookSub' : 'grab.book.ebookSub')}</span>
            </button>
          ))}
        </div>
        <div className="btns end">{cancel}</div>
      </Modal>
    )
  }

  if (step === 'language') {
    return (
      <Modal id="book-title" title={t('grab.bookLanguage.title')} size="narrow" step={stepText} focusKey={step} onCancel={onCancel}>
        <p className="mute">{t('grab.bookLanguage.text')}</p>
        <div className="langs">
          {languages.map((code) => (
            <button
              key={code}
              type="button"
              data-first={code === language ? '' : undefined}
              onClick={() => {
                setLanguage(code)
                setStep('edition')
              }}
            >
              {endonym(code)}
            </button>
          ))}
        </div>
        <Fragment key={step}>
          <div className={listen ? 'btns split' : 'btns end'}>
            {listen ? back('kind') : null}
            {cancel}
          </div>
        </Fragment>
      </Modal>
    )
  }

  const words = audio ? 'grab.reading' : 'grab.edition'
  // As written inside a sentence: "français", not "Français".
  const inLanguage = { language: new Intl.DisplayNames([i18n.language], { type: 'language' }).of(language) }
  const found = editions !== null && editions.length > 0
  const text = editions === null ? t(`${words}.looking`) : !found ? t(`${words}.none`, inLanguage) : t(audio || listen ? `${words}.text` : 'grab.edition.textAny', inLanguage)
  return (
    <Modal
      id="book-title"
      title={t(`${words}.title`)}
      size={found ? 'wide' : 'narrow'}
      step={stepText}
      focusKey={editions === null ? step : 'found'}
      onCancel={onCancel}
    >
      <p className="mute" role="status">
        {text}
      </p>
      {found ? (
        <div className="gal dl">
          {editions.map((edition, i) => (
            <EditionTile key={edition.id} edition={edition} audio={audio} cover={book.coverUrl} best={i === 0} onDownload={(id) => onDownload(wanted(target, language, audio), id)} />
          ))}
        </div>
      ) : null}
      <Fragment key={step}>
        <div className="btns split">
          {back('language')}
          <span className="btns">
            {cancel}
            {editions !== null && !found ? (
              <button type="button" className="btn pri" data-first onClick={() => onDownload(wanted(target, language, audio))}>
                {t('grab.book.best')}
              </button>
            ) : null}
          </span>
        </div>
      </Fragment>
    </Modal>
  )
}

interface TileProps {
  edition: FoundEdition
  audio: boolean
  /** The book's own cover. */
  cover: string | null
  best: boolean
  onDownload(id: string): void
}

function EditionTile({ edition, audio, cover, best, onDownload }: TileProps) {
  const { t, i18n } = useTranslation()
  const { publisher, year, pages, reader, scans, formats } = edition
  const form = edition.form && t(`grab.reading.${edition.form}`)
  const unread = t('grab.reading.notStated')
  // A reading leads with what is known of it: every tile saying "Reader not stated" would tell nothing apart.
  const name = audio
    ? reader
      ? t('grab.reading.by', { name: reader })
      : (publisher ?? form ?? unread)
    : scans
      ? t(`grab.edition.scans.${scans}`)
      : (edition.edition ?? publisher ?? t('grab.edition.notStated'))
  const facts = [name === publisher ? null : publisher, year].filter(Boolean).join(' · ')
  const id = `edition-${edition.id}`
  return (
    <div className="ed">
      {audio ? null : (
        <div className="cov">
          <Cover src={edition.coverUrl} fallback={cover} />
        </div>
      )}
      <b id={id}>{name}</b>
      {facts ? <span>{facts}</span> : null}
      {form && name !== form ? <span>{form}</span> : null}
      {audio && !reader && name !== unread ? <span>{unread}</span> : null}
      {!reader && edition.releaseName ? <small>{edition.releaseName}</small> : null}
      {pages ? <span>{t('books:editions.pages', { count: pages })}</span> : null}
      <div className="fmt">
        {formats.map(({ id: copy, format, sizeBytes }, i) => (
          <button key={copy} type="button" className={best && i === 0 ? 'btn sm pri' : 'btn sm'} data-first={best && i === 0 ? '' : undefined} aria-describedby={id} onClick={() => onDownload(copy)}>
            <PixelIcon name="down" size={14} />
            {format?.toUpperCase() ?? t(audio ? 'grab.book.audiobook' : 'grab.edition.scan')}
            {sizeBytes ? <small>{formatSize(sizeBytes, i18n.language)}</small> : null}
          </button>
        ))}
      </div>
    </div>
  )
}
