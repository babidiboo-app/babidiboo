// Settings › Version and updates: the running version (so a friend can say which one they have), what
// the updater is doing in plain words, "Check for updates", "Restart to update", the download page
// when this copy cannot install a new version itself (SPEC › Updates, per-format table), "Open log
// folder" so a friend can send the log when something goes wrong, and the GPL notice the bundled
// ffmpeg needs because it includes x264 (no About screen exists, so it lives here).
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { downloadPageUrl } from '@shared/builds'
import type { UpdateStatus } from '@shared/types'
import { BusyMark } from '../../../components/BusyMark'
import { call, on } from '../../../lib/babi'
import { useReport } from '../report'
import { ExternalLink } from './ExternalLink'
import { Group } from './Group'

/** The download page link, with the word that it asks for the download code. */
function DownloadPage() {
  const { t } = useTranslation('settings')
  return (
    <div className="btns">
      <ExternalLink url={downloadPageUrl()}>{t('updates.downloadPage')}</ExternalLink>
      <span className="guidecode">{t('guideCode')}</span>
    </div>
  )
}

export function UpdatesSection() {
  const { t } = useTranslation('settings')
  const report = useReport()
  const [version, setVersion] = useState<string | null>(null)
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [installing, setInstalling] = useState(false)

  useEffect(() => {
    let live = true
    call('app.info').then((info) => live && setVersion(info.version), report)
    call('updates.status').then((s) => live && setStatus((held) => held ?? s), report)
    const off = on('updates.status', setStatus)
    return () => {
      live = false
      off()
    }
    // report only changes identity with the owner's render; one load per mount is the point
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Failure is shown by the status (installFailed, waitsForDownloads), which main publishes before answering.
  const restart = () => {
    setInstalling(true)
    call('updates.install')
      .catch(() => undefined)
      .finally(() => setInstalling(false))
  }

  const checkButton = (
    <div className="btns">
      <button type="button" className="btn sm" data-tip={t('tips.checkUpdates')} onClick={() => void call('updates.check').catch(report)}>
        {t('updates.check')}
      </button>
    </div>
  )

  const body = (() => {
    switch (status?.state) {
      case undefined:
        return null
      case 'idle':
        return (
          <>
            <p className="help">{t('updates.auto')}</p>
            {checkButton}
          </>
        )
      case 'checking':
        return (
          <p className="help" role="status">
            <BusyMark /> {t('updates.checking')}
          </p>
        )
      case 'upToDate':
        return (
          <>
            <p className="okline" role="status">
              {t('updates.upToDate')}
            </p>
            <p className="help">{t('updates.auto')}</p>
            {checkButton}
          </>
        )
      case 'available':
        return (
          <>
            <p className="okline" role="status">
              {t('updates.available', { version: status.version })}
            </p>
            <div className="btns">
              <button type="button" className="btn sm pri" onClick={() => void call('updates.download', { fromPrompt: false }).catch(report)}>
                {t('updates.download')}
              </button>
            </div>
          </>
        )
      case 'downloading': {
        const pct = Math.round(status.progress * 100)
        return (
          <>
            <p className="help" role="status">
              {t('updates.downloading', { version: status.version })}
            </p>
            <div className="hp">
              <div className="hpbar" role="progressbar" aria-label={t('updates.progressLabel')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
                <i style={{ width: `${pct}%` }} />
              </div>
              <span className="pct">{`${pct}%`}</span>
            </div>
          </>
        )
      }
      case 'ready':
        return (
          <>
            <p className="okline" role="status">
              {t('updates.ready', { version: status.version })}
            </p>
            {status.needsPassword && version ? <p>{t('updates.fromTo', { from: version, to: status.version })}</p> : null}
            {status.needsPassword ? <p className="help">{t('updates.password')}</p> : null}
            {status.waitsForDownloads ? <p>{t('updates.waitsForDownloads')}</p> : null}
            {status.installFailed ? (
              <p className="okline bad" role="alert">
                {t('updates.installFailed')}
              </p>
            ) : null}
            <div className="btns">
              <button type="button" className="btn sm pri" disabled={installing} onClick={restart}>
                {installing ? t('updates.installing') : status.needsPassword ? t('updates.install') : t('updates.restart')}
              </button>
            </div>
            {status.installFailed ? <DownloadPage /> : null}
          </>
        )
      case 'manual':
        return (
          <>
            <p className="help" role="status">
              {t('updates.manual', { version: status.version })}
            </p>
            <DownloadPage />
          </>
        )
      case 'unsupported':
        return (
          <>
            <p className="help">{t('updates.unsupported')}</p>
            <DownloadPage />
          </>
        )
      case 'failed':
        return (
          <>
            <p className="okline bad" role="alert">
              {t('updates.failed')}
            </p>
            {checkButton}
          </>
        )
    }
  })()

  return (
    <Group title={t('updates.title')}>
      {version ? (
        <p>
          <strong>{t('updates.version', { version })}</strong>
        </p>
      ) : null}
      {body}
      <div className="btns">
        <button type="button" className="btn sm" data-tip={t('tips.openLogs')} onClick={() => void call('app.openLogFolder').catch(report)}>
          {t('updates.openLogs')}
        </button>
      </div>
      <p className="help">{t('updates.appLicence')}</p>
      <p className="help">{t('updates.ffmpegLicence')}</p>
      <div className="btns">
        <ExternalLink url={downloadPageUrl()}>{t('updates.ffmpegSource')}</ExternalLink>
        <span className="guidecode">{t('guideCode')}</span>
      </div>
    </Group>
  )
}
