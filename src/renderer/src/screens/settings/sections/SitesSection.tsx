import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { CatalogEntry, ContentKind, ContentSite, TrackerInfo } from '@shared/types'
import type { SectionProps } from './types'
import { isHowTo } from './HowToWindow'
import { Group } from './Group'
import { Flag } from './LanguageSection'
import { languageName, SitePicker, SiteRow, useCatalog, useSiteSwitch } from './SitePicker'
import { pendingTrackers, type SitesData, type TrackerPicks } from './useSites'
import { WhatAreSitesWindow } from './WhatAreSitesWindow'

/** "Use our recommended sites". `confirmed` shows the green line once it is on. */
export function RecommendedConfig({ onUse, confirmed }: { onUse(): void; confirmed: boolean }) {
  const { t } = useTranslation('settings')
  return (
    <>
      <div className="btns">
        <button type="button" className="btn pri sm" data-tip={t('tips.recommended')} onClick={onUse}>
          {t('sites.recommended')}
        </button>
      </div>
      {confirmed ? (
        <div className="okline" role="status">
          {t('sites.recommendedOn')}
        </div>
      ) : null}
    </>
  )
}

interface TrackersProps {
  sites: SitesData
  picks: TrackerPicks
  /**
   * Settings has no Next: hiding a list while one of its trackers is ticked but not checked stops
   * once and says it is not added yet, like Next does in setup.
   */
  guardHide?: boolean
}

/** A tracker as a picker row: name and fields from the suggestion list, the rest from the catalogue. */
function trackerEntry(tracker: TrackerInfo, language: string, catalog: CatalogEntry[] | null): CatalogEntry {
  const known = catalog?.find((e) => e.id === tracker.id)
  return {
    description: '',
    language,
    privacy: 'private',
    media: [],
    ...known,
    id: tracker.id,
    name: tracker.name,
    fields: tracker.fields
  }
}

/**
 * One button per language with suggestions (flag, name, "Show sites"). Opening one lists its
 * trackers as picker rows, none ticked; a tick asks for the details and only a passing check adds it.
 */
export function LanguageTrackers({ sites, picks, guardHide = false }: TrackersProps) {
  const { t, i18n } = useTranslation('settings')
  const catalog = useCatalog()
  const sw = useSiteSwitch(sites)
  const [hideAsked, setHideAsked] = useState(false)
  const languages = sites.recommended?.languages ?? []
  const current = languages.find((l) => `lang:${l.language}` === picks.open)
  /** Ticked in the open list, details not checked yet: hiding the list would quietly drop them. */
  const unsaved = current ? pendingTrackers(sites, picks).filter((p) => current.trackers.some((tr) => tr.id === p.id)) : []

  const showLanguage = (language: string | null) => {
    if (guardHide && unsaved.length > 0) {
      setHideAsked(true)
      return
    }
    setHideAsked(false)
    picks.setOpen(language === null ? null : `lang:${language}`)
  }

  const leaveOut = () => {
    for (const p of unsaved) picks.setAsking(p.id, false)
    setHideAsked(false)
    picks.setOpen(null)
  }

  if (languages.length === 0) return null
  /** "français" stands alone as a heading here, so it starts with a capital. */
  const heading = (code: string) => {
    const name = languageName(code, i18n.language)
    return name.charAt(0).toLocaleUpperCase(i18n.language) + name.slice(1)
  }
  const isOn = (id: string) => sites.accounts.some((a) => a.definitionId === id && a.enabled)

  const toggle = (entry: CatalogEntry) => {
    if (sw.busy) return
    if (isOn(entry.id)) {
      void sw.run(entry.id, () => sw.remove(entry.id))
    } else if (entry.privacy !== 'public') {
      picks.setAsking(entry.id, !picks.asking.includes(entry.id))
    } else {
      void sw.run(entry.id, () => sw.addOpen(entry.id))
    }
  }

  return (
    <>
      <p className="help lt-intro">{t('sites.languagesHelp')}</p>
      <div className="langcards">
        {languages.map(({ language }) => {
          const name = heading(language)
          const open = picks.open === `lang:${language}`
          return (
            <button
              key={language}
              type="button"
              className={open ? 'btn langcard on' : 'btn langcard'}
              aria-expanded={open}
              aria-controls={open ? `trackers-${language}` : undefined}
              onClick={() => showLanguage(open ? null : language)}
            >
              <Flag code={language} label="" />
              <span className="lc-text">
                <b>{name}</b>
                <small>{open ? t('sites.hideTrackers') : t('sites.showTrackers')}</small>
              </span>
              <span className="lc-arrow" aria-hidden="true">
                {open ? '▾' : '▸'}
              </span>
            </button>
          )
        })}
      </div>
      {current ? (
        <section className="langtrackers" id={`trackers-${current.language}`} aria-labelledby={`trackers-${current.language}-title`}>
          <h3 className="lt-title" id={`trackers-${current.language}-title`}>
            {heading(current.language)}
          </h3>
          <p className="help">{t('sites.trackersHelp')}</p>
          <ul className="sitelist" aria-label={t('sites.trackersLabel', { language: languageName(current.language, i18n.language) })}>
            {current.trackers.map((tracker) => {
              const entry = trackerEntry(tracker, current.language, catalog)
              return (
                <SiteRow
                  key={tracker.id}
                  entry={entry}
                  idPrefix="tracker"
                  isOn={isOn(tracker.id)}
                  recommended={false}
                  disabled={sw.busy !== null}
                  asking={picks.asking.includes(tracker.id)}
                  onToggle={() => toggle(entry)}
                  onCancel={() => picks.setAsking(tracker.id, false)}
                  onSaved={(account) => {
                    sites.accountSaved(account)
                    picks.setAsking(tracker.id, false)
                  }}
                  howTo={isHowTo(tracker.help) ? tracker.help : undefined}
                />
              )
            })}
          </ul>
          {hideAsked && unsaved.length > 0 ? (
            <div className="note lt-pending" role="alert">
              <p>{t('sites.trackerPending', { names: unsaved.map((p) => p.name).join(', ') })}</p>
              <button type="button" className="btn sm" onClick={leaveOut}>
                {t('sites.trackerLeaveOut')}
              </button>
            </div>
          ) : null}
        </section>
      ) : null}
    </>
  )
}

/** Icon on a content card; the kind's name says the rest. */
const CONTENT_ICONS: Record<ContentKind, string> = { anime: '🎌' }

/** A content site as a picker row: public, no fields; what it carries comes from the catalogue. */
function contentEntry(site: ContentSite, catalog: CatalogEntry[] | null): CatalogEntry {
  const known = catalog?.find((e) => e.id === site.id)
  return { description: '', language: 'en-US', media: [], ...known, id: site.id, name: site.name, privacy: 'public', fields: [] }
}

/**
 * One card per kind of thing with sites that specialise in it (icon, name, what a click does). It shares
 * the open card with the language cards: opening one closes the other. Every site is public, so a tick
 * adds it at once and an untick removes it.
 */
export function ContentSites({ sites, picks }: { sites: SitesData; picks: TrackerPicks }) {
  const { t } = useTranslation('settings')
  const catalog = useCatalog()
  const sw = useSiteSwitch(sites)
  const contents = sites.recommended?.contents ?? []
  if (contents.length === 0) return null
  const current = contents.find((c) => `content:${c.kind}` === picks.open)
  const isOn = (id: string) => sites.accounts.some((a) => a.definitionId === id && a.enabled)

  const toggle = (id: string) => {
    if (sw.busy) return
    void sw.run(id, () => (isOn(id) ? sw.remove(id) : sw.addOpen(id)))
  }

  return (
    <>
      <p className="help lt-intro">{t('sites.contentsHelp')}</p>
      <div className="langcards">
        {contents.map(({ kind, sites: list }) => {
          const open = current?.kind === kind
          const added = list.filter((s) => isOn(s.id)).length
          return (
            <button
              key={kind}
              type="button"
              className={open ? 'btn langcard on' : 'btn langcard'}
              aria-expanded={open}
              aria-controls={open ? `content-${kind}` : undefined}
              onClick={() => picks.setOpen(open ? null : `content:${kind}`)}
            >
              <span className="lc-icon" aria-hidden="true">
                {CONTENT_ICONS[kind]}
              </span>
              <span className="lc-text">
                <b>{t(`sites.contents.${kind}`)}</b>
                <small>{open ? t('sites.hideTrackers') : added > 0 ? t('sites.addedShow', { count: added }) : t('sites.showTrackers')}</small>
              </span>
              <span className="lc-arrow" aria-hidden="true">
                {open ? '▾' : '▸'}
              </span>
            </button>
          )
        })}
      </div>
      {current ? (
        <section className="langtrackers" id={`content-${current.kind}`} aria-labelledby={`content-${current.kind}-title`}>
          <h3 className="lt-title" id={`content-${current.kind}-title`}>
            {t(`sites.contents.${current.kind}`)}
          </h3>
          <p className="help">{t('sites.contentHelp')}</p>
          <ul className="sitelist" aria-label={t('sites.contentsLabel', { kind: t(`sites.contents.${current.kind}`) })}>
            {current.sites.map((site) => (
              <SiteRow
                key={site.id}
                entry={contentEntry(site, catalog)}
                idPrefix="content"
                isOn={isOn(site.id)}
                recommended={false}
                disabled={sw.busy !== null}
                asking={false}
                onToggle={() => toggle(site.id)}
                onCancel={() => undefined}
                onSaved={sites.accountSaved}
                extra={<span className="lc-when">{t(`sites.contentAsked.${current.kind}`)}</span>}
              />
            ))}
          </ul>
        </section>
      ) : null}
    </>
  )
}

/** The setup step and Settings › Sites: sites in your language, then sites for what you watch or listen to. One card open at a time. */
export function SiteCards({ sites, picks, guardHide = false }: TrackersProps) {
  const { t } = useTranslation('settings')
  const [what, setWhat] = useState(false)
  return (
    <>
      <button type="button" className="link why-link" onClick={() => setWhat(true)}>
        {t('sites.what.button')}
      </button>
      {what ? <WhatAreSitesWindow onClose={() => setWhat(false)} /> : null}
      {(sites.recommended?.languages.length ?? 0) > 0 ? <p className="sh">{t('sites.languagesTitle')}</p> : null}
      <LanguageTrackers sites={sites} picks={picks} guardHide={guardHide} />
      {(sites.recommended?.contents?.length ?? 0) > 0 ? <p className="sh">{t('sites.contentsTitle')}</p> : null}
      <ContentSites sites={sites} picks={picks} />
    </>
  )
}

/** The two choices on the setup page; "own" opens the picker below them. */
export function SitesChoice({
  mode,
  onMode,
  sites,
  useRecommended,
  onUseRecommended
}: {
  mode: 'recommended' | 'own'
  onMode(mode: 'recommended' | 'own'): void
  sites: SitesData
  useRecommended: boolean
  onUseRecommended(on: boolean): void
}) {
  const { t } = useTranslation('settings')
  const names = (sites.recommended?.sites ?? []).map((s) => s.name).join(', ')
  return (
    <>
      <div className="choice2" role="radiogroup" aria-label={t('sites.title')}>
        <label className="opt2">
          <input type="radio" name="sites-mode" value="recommended" checked={mode === 'recommended'} onChange={() => onMode('recommended')} />
          <span className="t">
            <b>
              {t('sites.recommended')} <span className="chip rec">{t('sites.recommendedTag')}</span>
            </b>
            <small>{t('sites.recommendedList', { names })}</small>
          </span>
        </label>
        <label className="opt2">
          <input type="radio" name="sites-mode" value="own" checked={mode === 'own'} onChange={() => onMode('own')} />
          <span className="t">
            <b>{t('sites.own')}</b>
            <small>{t('sites.ownSub')}</small>
          </span>
        </label>
      </div>
      {mode === 'own' ? <SitePicker sites={sites} useRecommended={useRecommended} onUseRecommended={onUseRecommended} /> : null}
    </>
  )
}

interface Props extends SectionProps {
  sites: SitesData
  picks: TrackerPicks
}

/** Settings › Sites: the one-click set, the sites in your language (same block as the setup step), and the picker for everything else. */
export function SitesSection({ settings, onPatch, sites, picks, bare }: Props) {
  const { t } = useTranslation('settings')
  return (
    <Group title={t('sites.title')} bare={bare}>
      <RecommendedConfig confirmed={settings.sites.useRecommended} onUse={() => onPatch({ sites: { useRecommended: true } })} />
      <SiteCards sites={sites} picks={picks} guardHide />
      <p className="sh">{t('sites.pickTitle')}</p>
      <p className="help">{t('sites.pickHelp')}</p>
      <SitePicker sites={sites} useRecommended={settings.sites.useRecommended} onUseRecommended={(useRecommended) => onPatch({ sites: { useRecommended } })} />
    </Group>
  )
}
