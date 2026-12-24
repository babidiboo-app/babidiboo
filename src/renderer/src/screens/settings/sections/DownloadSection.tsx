import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { DEBRID_SERVICES } from './choices'
import { PixelIcon } from '../../../components/PixelIcon'
import { Group } from './Group'
import { TorrentPrivacy } from './TorrentPrivacy'
import type { SectionProps } from './types'
import type { DebridKey } from './useDebridKey'
import { HowToButton } from './HowToWindow'
import { WhyDebridWindow } from './WhyDebridWindow'

interface Props extends SectionProps {
  debrid: DebridKey
}

/** "Premium until 3 March" (the year only when it is not this one). */
function formatDate(iso: string, language: string): string {
  const date = new Date(`${iso.slice(0, 10)}T00:00:00Z`)
  const sameYear = date.getUTCFullYear() === new Date().getUTCFullYear()
  return new Intl.DateTimeFormat(language, {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'long',
    ...(sameYear ? {} : { year: 'numeric' })
  }).format(date)
}

export function DownloadSection({ settings, onPatch, bare, debrid }: Props) {
  const { t, i18n } = useTranslation('settings')
  const torrent = settings.downloadMethod === 'torrent'
  const service = settings.debrid.service
  const serviceName = t(`download.services.${service}`)
  const { view } = debrid

  const [why, setWhy] = useState(false)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void debrid.check()
  }

  return (
    <Group title={t('download.title')} bare={bare}>
      <button type="button" className="link why-link" onClick={() => setWhy(true)}>
        {t('download.why.button')}
      </button>
      {why ? <WhyDebridWindow onClose={() => setWhy(false)} /> : null}
      <div role="radiogroup" aria-label={t('download.title')}>
        <label className="opt2" data-tip={t('tips.method.torrent')}>
          <input type="radio" name="method" value="torrent" checked={torrent} onChange={() => onPatch({ downloadMethod: 'torrent' })} />
          <span className="t">
            <b>{t('download.torrent.title')}</b>
            <small>{t('download.torrent.sub')}</small>
          </span>
        </label>
        {torrent ? (
          <div className="nest">
            <div className="warnbox" role="note">
              <PixelIcon name="warn" size={18} />
              <span>{t('download.torrent.vpn')}</span>
            </div>
            <TorrentPrivacy settings={settings} onPatch={onPatch} />
          </div>
        ) : null}
        <label className="opt2" style={{ marginTop: 10 }} data-tip={t('tips.method.debrid')}>
          <input type="radio" name="method" value="debrid" checked={!torrent} onChange={() => onPatch({ downloadMethod: 'debrid' })} />
          <span className="t">
            <b>{t('download.debrid.title')}</b>
            <small>{t('download.debrid.sub')}</small>
          </span>
        </label>
        {torrent ? null : (
          <div className="nest">
            <p className="sh">{t('download.which')}</p>
            <div className="seg" role="radiogroup" aria-label={t('download.which')}>
              {DEBRID_SERVICES.map((id) => (
                <label className="opt2" key={id} data-tip={t(`tips.service.${id}`)}>
                  <input
                    type="radio"
                    name="debrid-service"
                    value={id}
                    checked={service === id}
                    onChange={() => onPatch({ debrid: { service: id } })}
                  />
                  <span className="t">
                    <b>{t(`download.services.${id}`)}</b>
                  </span>
                </label>
              ))}
            </div>
            <form className="line" onSubmit={submit}>
              <label className="l" htmlFor="debrid-key">
                {t('download.key')}
              </label>
              <input
                id="debrid-key"
                className="field"
                autoComplete="off"
                spellCheck={false}
                value={debrid.value}
                placeholder={view.kind === 'ok' ? t('download.keySaved') : t('download.keyPlaceholder')}
                onChange={(e) => debrid.setValue(e.target.value)}
              />
              {view.kind === 'ok' ? (
                <span className="keyok" role="img" aria-label={t('download.keyChecked')} title={t('download.keyChecked')}>
                  <PixelIcon name="check" size={22} />
                </span>
              ) : (
                <button
                  type="submit"
                  className="btn sm"
                  disabled={view.kind === 'checking' || debrid.value.trim() === ''}
                  data-tip={t('tips.check')}
                >
                  {view.kind === 'checking' ? t('download.checking') : t('download.check')}
                </button>
              )}
            </form>
            {view.kind === 'ok' ? (
              <div className="okline" role="status">
                {view.premiumUntil
                  ? t('download.connected', {
                      service: serviceName,
                      user: view.username,
                      date: formatDate(view.premiumUntil, i18n.language)
                    })
                  : t('download.connectedNoEnd', { service: serviceName, user: view.username })}
              </div>
            ) : null}
            {view.kind === 'fail' ? (
              <div className="okline bad" role="alert">
                {t(`download.fail.${view.reason}`, { service: serviceName })}
              </div>
            ) : null}
            <HowToButton id={service} />
          </div>
        )}
      </div>
    </Group>
  )
}
