// The one-time window after updating to 0.1.16 (SPEC › Keeping only some languages, "Films downloaded before"):
// main looks through every film and episode babidiboo downloaded before; when some would lose languages or get
// clear track names, they are listed here, all ticked. "Tidy" works through the ticked ones one after another and
// says how it goes; "Leave them all" changes nothing. Either answer closes the offer for good
// (settings.tracksLibraryOffered). Nothing to tidy: no window at all.
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { LibraryFile, LibraryProgress, Settings } from '@shared/types'
import { call, on } from '../lib/babi'
import { reportError } from '../lib/reportError'
import { languageName } from './media/format'
import { Modal } from '../screens/settings/Modal'

interface Props {
  onSettings(next: Settings): void
  /** The window is done with: nothing to tidy, left as is, or its progress closed (tidying carries on in main). */
  onClose(): void
}

export function LibraryWindow({ onSettings, onClose }: Props) {
  const { t, i18n } = useTranslation('downloads')
  const [files, setFiles] = useState<LibraryFile[] | null>(null)
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set())
  const [progress, setProgress] = useState<LibraryProgress | null>(null)

  const settle = () => call('settings.update', { patch: { tracksLibraryOffered: true } }).then(onSettings, reportError)

  useEffect(() => {
    let cancelled = false
    call('tracks.library').then((found) => {
      if (cancelled) return
      if (found.length === 0) {
        void settle()
        onClose()
        return
      }
      setFiles(found)
      setTicked(new Set(found.map((f) => f.itemId)))
    }, reportError)
    const off = on('tracks.libraryProgress', setProgress)
    return () => {
      cancelled = true
      off()
    }
    // runs once: the library is looked through when the window is first shown
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (!files) return null

  const names = (codes: (string | null)[]) => codes.map((c) => (c ? languageName(c, i18n.language) : t('tracks.unnamed'))).join(', ')
  const what = (file: LibraryFile) =>
    [
      file.dropsAudio.length > 0 ? t('library.dropsAudio', { languages: names(file.dropsAudio) }) : null,
      file.dropsSubtitles.length > 0 ? t('library.dropsSubtitles', { languages: names(file.dropsSubtitles) }) : null,
      file.renames ? t('library.renames') : null
    ]
      .filter(Boolean)
      .join(' · ')

  const tidy = () => {
    setProgress({ done: 0, total: ticked.size, failed: 0 })
    void settle()
    call('tracks.tidyLibrary', { itemIds: [...ticked] }).then(setProgress, reportError)
  }
  const leave = () => {
    void settle()
    void call('tracks.tidyLibrary', { itemIds: [] }).catch(reportError)
    onClose()
  }

  if (progress) {
    const over = progress.done >= progress.total
    return (
      <Modal title={t('library.title')} onClose={onClose}>
        <p>{over ? t('library.done', { count: progress.done - progress.failed }) : t('library.working', { done: progress.done, total: progress.total })}</p>
        {progress.failed > 0 ? <p className="mute">{t('library.failed', { count: progress.failed })}</p> : null}
        {over ? null : <p className="mute">{t('library.background')}</p>}
        <div className="btns end">
          <button type="button" className="btn pri" data-autofocus onClick={onClose}>
            {t('library.close')}
          </button>
        </div>
      </Modal>
    )
  }

  return (
    // Escape and a click outside do nothing: the window asks for an answer.
    <Modal wide kicker={t('library.kicker')} title={t('library.title')} text={t('library.text', { count: files.length })} onClose={() => undefined}>
      <div className="cw-body" style={{ maxHeight: '50vh', overflowY: 'auto' }}>
        {files.map((file) => (
          <label className="opt2" key={file.itemId}>
            <input
              type="checkbox"
              checked={ticked.has(file.itemId)}
              onChange={(e) =>
                setTicked((now) => {
                  const next = new Set(now)
                  if (e.target.checked) next.add(file.itemId)
                  else next.delete(file.itemId)
                  return next
                })
              }
            />
            <span className="t">
              <b>{file.fileName}</b>
              <small>{what(file)}</small>
            </span>
          </label>
        ))}
      </div>
      <p className="mute">{t('tracks.picture')}</p>
      <p className="mute">{t('library.sharing')}</p>
      <div className="btns end">
        <button type="button" className="btn" onClick={leave}>
          {t('library.leave')}
        </button>
        <button type="button" className="btn pri" data-autofocus disabled={ticked.size === 0} onClick={tidy}>
          {t('library.confirm', { count: ticked.size })}
        </button>
      </div>
    </Modal>
  )
}
