import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DEBRID_SERVICES } from './choices'
import { PixelIcon } from '../../../components/PixelIcon'
import { Group } from './Group'
import { TorrentPrivacy } from './TorrentPrivacy'
import type { SectionProps } from './types'
import type { DebridKey } from './useDebridKey'
import { DebridKeyForm } from './DebridKeyForm'
import { HowToButton } from './HowToWindow'
import { KeepAccountLink } from '../../signup/DebridConnect'
import { SignupChoices } from '../../signup/SignupChoices'
import { WhyDebridWindow } from './WhyDebridWindow'

interface Props extends SectionProps {
  debrid: DebridKey
}

export function DownloadSection({ settings, onPatch, debrid }: Props) {
  const { t } = useTranslation('settings')
  const torrent = settings.downloadMethod === 'torrent'
  const service = settings.debrid.service
  const [why, setWhy] = useState(false)
  const { t: tc } = useTranslation('signup')

  return (
    <Group title={t('download.title')}>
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
            {/* By what main holds, not by the key box: the rows must not come and go while someone types. */}
            {settings.debrid.account && !debrid.switching ? null : (
              <>
                {/* A window open for one service must not stay for the other. */}
                <SignupChoices key={service} site={service} fresh={debrid.switching} />
                <KeepAccountLink debrid={debrid} />
              </>
            )}
            <DebridKeyForm service={service} debrid={debrid} />
            <div className="btns">
              <HowToButton id={service} />
              {debrid.connected && !debrid.switching ? (
                <button type="button" className="link" onClick={() => debrid.setSwitching(true)}>
                  {tc('account.another')}
                </button>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </Group>
  )
}
