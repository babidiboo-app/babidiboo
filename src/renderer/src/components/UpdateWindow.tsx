// The update windows (SPEC › Updates, "Asking before updating"), for installs that
// cannot update silently (deb/rpm/pacman, macOS). Main decides when one may open (updates.prompt);
// this shows it and sends the answer:
//   'available': "A new version is available" → Download update (progress shows here) / Remind me later / Ignore
//   'ready':     "Update ready" → Install now (deb/rpm/pacman: password prompt, then restart) / later / ignore
//   'manual':    the new version must be downloaded by hand → Open the download page / later / ignore
// Closing the window (Escape, a click outside) counts as "Remind me later".
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { downloadPageUrl } from '@shared/builds'
import type { UpdatePrompt, UpdateStatus } from '@shared/types'
import { call, on } from '../lib/babi'
import { reportError } from '../lib/reportError'
import { Modal } from '../screens/settings/Modal'
import '../screens/settings/settings.css'

/** `hold`: the daily-limit window is open; this one waits until it closes. */
export function UpdateWindow({ hold = false }: { hold?: boolean }) {
  const { t } = useTranslation()
  const [prompt, setPrompt] = useState<UpdatePrompt | null>(null)
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [current, setCurrent] = useState('')
  /** "Download update" was clicked here: the window stays to show the progress until window 2 replaces it. */
  const [downloading, setDownloading] = useState<string | null>(null)
  const [installing, setInstalling] = useState(false)
  const [linkFailed, setLinkFailed] = useState(false)

  useEffect(() => {
    let live = true
    call('updates.prompt').then((p) => live && setPrompt((held) => held ?? p), () => undefined)
    call('updates.status').then((s) => live && setStatus((held) => held ?? s), () => undefined)
    call('app.info').then((info) => live && setCurrent(info.version), () => undefined)
    const offPrompt = on('updates.prompt', (p) => {
      setDownloading(null)
      setPrompt(p)
    })
    const offStatus = on('updates.status', setStatus)
    return () => {
      live = false
      offPrompt()
      offStatus()
    }
  }, [])

  if (hold) return null

  if (downloading) {
    const progress = status?.state === 'downloading' ? Math.round(status.progress * 100) : 0
    const failed = status?.state === 'failed'
    return (
      <Modal wide title={t('update.downloadingTitle')} onClose={() => setDownloading(null)}>
        {failed ? (
          <p className="okline bad" role="alert">
            {t('update.downloadFailed')}
          </p>
        ) : (
          <>
            <p>{t('update.downloadingText', { version: downloading })}</p>
            <div className="hp">
              <div className="hpbar" role="progressbar" aria-label={t('update.downloadingTitle')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
                <i style={{ width: `${progress}%` }} />
              </div>
              <span className="pct">{`${progress}%`}</span>
            </div>
          </>
        )}
        <div className="btns end">
          <button type="button" className="btn" data-autofocus onClick={() => setDownloading(null)}>
            {failed ? t('update.close') : t('update.hide')}
          </button>
        </div>
      </Modal>
    )
  }

  // The text names the running version: wait for it (one local call) rather than show a gap.
  if (!prompt || !current) return null
  const { kind, version } = prompt
  const later = () => {
    setPrompt(null)
    void call('updates.later', { version }).catch(() => undefined)
  }
  const ready = kind === 'ready' && status?.state === 'ready' && status.version === version ? status : null

  const openDownloadPage = () => void call('app.openExternal', { url: downloadPageUrl() }).then(() => setLinkFailed(false), (error: unknown) => {
      reportError(error, 'update download page')
      setLinkFailed(true)
    })

  const primary =
    kind === 'available' ? (
      <button
        type="button"
        className="btn pri"
        data-autofocus
        onClick={() => {
          setPrompt(null)
          setDownloading(version)
          void call('updates.download', { fromPrompt: true }).catch(() => undefined)
        }}
      >
        {t('update.download')}
      </button>
    ) : kind === 'ready' ? (
      <button
        type="button"
        className="btn pri"
        data-autofocus
        disabled={installing}
        onClick={() => {
          setInstalling(true)
          // A refused password or a running download comes back in updates.status; the window stays.
          call('updates.install')
            .catch(() => undefined)
            .finally(() => setInstalling(false))
        }}
      >
        {installing ? t('update.installing') : t('update.install')}
      </button>
    ) : (
      <button
        type="button"
        className="btn pri"
        data-autofocus
        onClick={openDownloadPage}
      >
        {t('update.downloadPage')}
      </button>
    )

  return (
    <Modal wide title={kind === 'ready' ? t('update.readyTitle') : t('update.availableTitle')} onClose={later}>
      {kind === 'available' ? <p>{t('update.availableText', { version, current })}</p> : null}
      {kind === 'ready' ? (
        <>
          <p>{t('update.readyText', { version })}</p>
          {prompt.needsPassword ? (
            <>
              <p>{t('update.fromTo', { from: current, to: version })}</p>
              <p className="mute">{t('update.password')}</p>
            </>
          ) : null}
        </>
      ) : null}
      {kind === 'manual' ? (
        <>
          <p>{t('update.manualText', { version, current })}</p>
          <p className="guidecode">{t('update.guideCode')}</p>
        </>
      ) : null}
      {ready?.waitsForDownloads ? <p role="status">{t('update.waitsForDownloads')}</p> : null}
      {ready?.installFailed ? (
        <>
          <p className="okline bad" role="alert">
            {t('update.installFailed')}
          </p>
          <p>
            <button type="button" className="link" onClick={openDownloadPage}>
              {t('update.downloadPage')}
            </button>{' '}
            <span className="guidecode">{t('update.guideCode')}</span>
          </p>
        </>
      ) : null}
      {linkFailed ? (
        <p className="okline bad" role="alert">
          {t('errors.generic')}
        </p>
      ) : null}
      <div className="btns end">
        <button
          type="button"
          className="btn"
          onClick={() => {
            setPrompt(null)
            void call('updates.ignore', { version }).catch(() => undefined)
          }}
        >
          {t('update.ignore')}
        </button>
        <button type="button" className="btn" onClick={later}>
          {t('update.later')}
        </button>
        {primary}
      </div>
    </Modal>
  )
}
