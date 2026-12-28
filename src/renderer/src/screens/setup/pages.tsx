// The wizard's own pages, written for someone who has never heard of a torrent site, a debrid
// service or a VPN. Everything finer than these questions lives in Settings.
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AUDIO_LANGUAGES, type Settings, type SettingsPatch, type TrackerInfo } from '@shared/types'
import { LanguageLabel, orderLanguages } from '../../components/LanguageLabel'
import { PixelIcon } from '../../components/PixelIcon'
import { DEBRID_SERVICES } from '../settings/sections/choices'
import { DebridKeyForm } from '../settings/sections/DebridKeyForm'
import { HowToSteps, isHowTo } from '../settings/sections/HowToWindow'
import { MusicQuality, ResolutionPicker, VideoQuality } from '../settings/sections/QualitySections'
import { AccountForm, SIGNUP_SITE, SiteSignup, useCatalog } from '../settings/sections/SitePicker'
import { trackerEntry } from '../settings/sections/SitesSection'
import type { DebridKey } from '../settings/sections/useDebridKey'
import type { SitesData } from '../settings/sections/useSites'
import { DebridAccountRow, KeepAccountLink } from '../signup/DebridConnect'
import { SignupRow } from '../signup/SignupChoices'

interface PageProps {
  settings: Settings
  onPatch(patch: SettingsPatch): void
}

const PROTECTIONS = ['debrid', 'vpn', 'none'] as const
export type Protection = (typeof PROTECTIONS)[number]

/** Why downloading needs protection, what it costs, and the three ways to go on. */
export function ProtectionPage({ value, onPick }: { value: Protection; onPick(value: Protection): void }) {
  const { t } = useTranslation('setup')
  const { t: ts } = useTranslation('settings')
  return (
    <>
      <div className="why">
        <p>{ts('download.why.intro')}</p>
        <p>{ts('download.why.risk')}</p>
      </div>
      <div role="radiogroup" aria-label={t('steps.protection.title')}>
        {PROTECTIONS.map((id) => (
          <label className="opt2" key={id}>
            <input type="radio" name="protection" value={id} checked={value === id} onChange={() => onPick(id)} />
            <span className="t">
              <b>
                {t(`protection.${id}.name`)}
                {id === 'debrid' ? <span className="chip rec">{t('protection.recommended')}</span> : null}
              </b>
              <small>{t(`protection.${id}.about`)}</small>
            </span>
          </label>
        ))}
      </div>
      {value === 'none' ? (
        <div className="warnbox" role="note">
          <PixelIcon name="warn" size={18} />
          <span>{t('protection.noneWarning')}</span>
        </div>
      ) : null}
      <p className="help">{t('protection.cost')}</p>
    </>
  )
}

/** The ways to connect an account, or the one connected. The key box is there for who asks for it. */
export function DebridPage({ settings, onPatch, debrid }: PageProps & { debrid: DebridKey }) {
  const { t } = useTranslation('setup')
  const { t: ts } = useTranslation('settings')
  const [byKey, setByKey] = useState(false)
  const service = settings.debrid.service
  if (debrid.connected && !debrid.switching) return <DebridAccountRow service={service} debrid={debrid} />
  return (
    <>
      <h3>{t('debrid.none')}</h3>
      <SignupRow site="alldebrid" flow="create" title={t('debrid.create')} about={t('debrid.price')} primary fresh={debrid.switching} />
      <h3>{t('debrid.have')}</h3>
      {DEBRID_SERVICES.map((id) => (
        <SignupRow
          key={id}
          site={id}
          flow="signin"
          title={ts(`download.services.${id}`)}
          about={t(`debrid.signin.${id}`)}
          fresh={debrid.switching}
        />
      ))}
      <button type="button" className="link" aria-expanded={byKey} onClick={() => setByKey(!byKey)}>
        {t('byKey')}
      </button>
      <KeepAccountLink debrid={debrid} />
      {byKey ? (
        <div className="howto">
          <div className="seg" role="radiogroup" aria-label={ts('download.which')}>
            {DEBRID_SERVICES.map((id) => (
              <label className="opt2" key={id}>
                <input type="radio" name="debrid-service" value={id} checked={service === id} onChange={() => onPatch({ debrid: { service: id } })} />
                <span className="t">
                  <b>{ts(`download.services.${id}`)}</b>
                </span>
              </label>
            ))}
          </div>
          <DebridKeyForm service={service} debrid={debrid} />
          <HowToSteps id={service} />
        </div>
      ) : null}
    </>
  )
}

/** Original versions are always looked for, and English is what most of them are in. */
const OFFERED = orderLanguages(AUDIO_LANGUAGES.filter((code) => code !== 'en'))

/** Which languages the person wants films in, on top of the original one. */
export function ContentLanguagesPage({ settings, onPatch }: PageProps) {
  const { t } = useTranslation('setup')
  const audio = settings.languages.audio
  const wanted = (code: string) => audio.some((a) => a.lang === code)
  const none = !OFFERED.some(wanted)
  const toggle = (lang: (typeof OFFERED)[number]) =>
    onPatch({ languages: { audio: wanted(lang) ? audio.filter((a) => a.lang !== lang) : [...audio, { lang, need: 'nice' }] } })
  return (
    <div className="langpick" role="group" aria-label={t('steps.languages.title')}>
      <label className="opt2">
        <input
          type="checkbox"
          name="content-language"
          value="none"
          checked={none}
          onChange={() => onPatch({ languages: { audio: audio.filter((a) => !(OFFERED as readonly string[]).includes(a.lang)) } })}
        />
        <span className="t">
          <b>{t('languages.none')}</b>
        </span>
      </label>
      {OFFERED.map((code) => (
        <label className="opt2" key={code}>
          <input type="checkbox" name="content-language" value={code} checked={wanted(code)} onChange={() => toggle(code)} />
          <span className="t">
            <b>
              <LanguageLabel code={code} />
            </b>
          </span>
        </label>
      ))}
    </div>
  )
}

/** One language's sites that need an account: the site's own pages where babidiboo can open them, or how to get the account and the boxes to fill. */
export function AccountPage({ language, trackers, sites }: { language: string; trackers: TrackerInfo[]; sites: SitesData }) {
  const { t } = useTranslation('setup')
  const catalog = useCatalog()
  const [byKey, setByKey] = useState(false)
  return trackers.map((tracker) => {
    const entry = trackerEntry(tracker, language, catalog)
    const inApp = tracker.id === SIGNUP_SITE
    const saved = sites.accounts.some((a) => a.definitionId === tracker.id && a.enabled)
    return (
      <section className="howto" key={tracker.id} aria-label={tracker.name}>
        {saved ? (
          <div className="okline" role="status">
            {t('account.saved', { name: tracker.name })}
          </div>
        ) : (
          <>
            {inApp ? (
              <>
                <SiteSignup entry={entry} onSaved={sites.accountSaved} />
                <button type="button" className="link" aria-expanded={byKey} onClick={() => setByKey(!byKey)}>
                  {t('byKey')}
                </button>
              </>
            ) : null}
            {!inApp || byKey ? (
              <>
                <HowToSteps id={isHowTo(tracker.help) ? tracker.help : 'site'} name={tracker.name} />
                <AccountForm entry={entry} idPrefix="setup" onSaved={sites.accountSaved} />
              </>
            ) : null}
          </>
        )}
      </section>
    )
  })
}

/** The defaults in one plain list; the real choices only after Customize. */
export function QualityPage({ settings, onPatch, open, onOpen }: PageProps & { open: boolean; onOpen(): void }) {
  const { t } = useTranslation('setup')
  const { t: ts } = useTranslation('settings')
  if (!open)
    return (
      <>
        <ul className="defaults">
          {(['video', 'music', 'size'] as const).map((id) => (
            <li key={id}>{t(`quality.${id}`)}</li>
          ))}
        </ul>
        <button type="button" className="btn sm" onClick={onOpen}>
          {ts('quality.customize')}
        </button>
      </>
    )
  const section = { settings, onPatch }
  return (
    <>
      <h3>{ts('quality.video')}</h3>
      <VideoQuality {...section} />
      <ResolutionPicker {...section} />
      <h3>{ts('quality.music')}</h3>
      <MusicQuality {...section} />
    </>
  )
}
