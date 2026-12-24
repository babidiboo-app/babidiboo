// First-run setup: one question per page, every page already holds a good answer, so Next is enough.
// The answers live in a draft until Done, which saves them in one go.
import { useEffect, useMemo, useState } from 'react'
import { I18nextProvider, useTranslation } from 'react-i18next'
import type { Settings, SettingsPatch } from '@shared/types'
import { call } from '../../lib/babi'
import { createI18n } from '../../lib/i18n'
import '../settings/settings.css'
import './setup.css'
import { HoverNotes } from '../settings/HoverNotes'
import { applyPatch } from '../settings/patch'
import { ErrorScope, useReport } from '../settings/report'
import { DownloadSection } from '../settings/sections/DownloadSection'
import { EXTRA_KEYS, ExtrasFields, type ExtraKey } from '../settings/sections/ExtrasSection'
import { FoldersSection } from '../settings/sections/FoldersSection'
import { LanguageSection } from '../settings/sections/LanguageSection'
import { MusicQuality, ResolutionPicker, VideoQuality } from '../settings/sections/QualitySections'
import { SpokenSection } from '../settings/sections/LanguagesSections'
import { chosenSiteIds } from '../settings/sections/SitePicker'
import { SiteCards, SitesChoice } from '../settings/sections/SitesSection'
import { SwitchRow } from '../settings/sections/SwitchRow'
import { ZlibraryAccount } from '../settings/sections/ZlibrarySection'
import { useDebridKey } from '../settings/sections/useDebridKey'
import { pendingTrackers, useSites, useTrackerPicks } from '../settings/sections/useSites'

/** SPEC "First-run setup": the order of the pages. */
export const STEPS = ['language', 'folders', 'method', 'sites', 'trackers', 'video', 'resolution', 'audio', 'music', 'extras', 'start'] as const
export type StepId = (typeof STEPS)[number]

/** Every answer the wizard asks for; account details and the rest stay as main holds them. */
export function wizardPatch(draft: Settings): SettingsPatch {
  return {
    language: draft.language,
    folders: draft.folders,
    downloadMethod: draft.downloadMethod,
    debrid: { service: draft.debrid.service },
    torrent: draft.torrent,
    sites: draft.sites,
    quality: draft.quality,
    languages: draft.languages,
    startAtLogin: draft.startAtLogin
  }
}

interface Props {
  initial: Settings
  /** Setup is saved; the app can open. */
  onDone(settings: Settings): void
}

interface WizardProps {
  draft: Settings
  setDraft(next: Settings): void
  onDone(settings: Settings): void
  /** A plain sentence for the last failure, null when there is none. */
  error: string | null
  clearError(): void
}

function Wizard({ draft, setDraft, onDone, error, clearError }: WizardProps) {
  const { t } = useTranslation('setup')
  const { t: ts } = useTranslation('settings')
  const report = useReport()
  const [index, setIndex] = useState(0)
  const [working, setWorking] = useState(false)
  const [extras, setExtras] = useState<Record<ExtraKey, string>>({ tmdbKey: '', fanartKey: '' })
  const [sitesMode, setSitesMode] = useState<'recommended' | 'own'>('recommended')
  const [noSitesAsked, setNoSitesAsked] = useState(false)
  const [pendingAsked, setPendingAsked] = useState(false)

  const sites = useSites()
  const picks = useTrackerPicks()
  const debrid = useDebridKey(draft)

  const step = STEPS[index]!
  const last = index === STEPS.length - 1
  const patch = (change: SettingsPatch) => setDraft(applyPatch(draft, change))
  const section = { settings: draft, onPatch: patch, bare: true }

  const needsKey = step === 'method' && draft.downloadMethod === 'debrid' && !debrid.connected

  const go = (to: number) => {
    clearError()
    setNoSitesAsked(false)
    setPendingAsked(false)
    picks.setOpen(null)
    setIndex(Math.min(Math.max(to, 0), STEPS.length - 1))
  }

  const noSites = step === 'sites' && chosenSiteIds(sites, draft.sites.useRecommended).size === 0
  /** Ticked on the trackers page but not checked yet: Next says so instead of quietly dropping them. */
  const pending = step === 'trackers' ? pendingTrackers(sites, picks) : []

  /** Back to the recommended set drops the sites picked on this page, but never the language trackers saved after it. */
  const chooseSitesMode = async (mode: 'recommended' | 'own') => {
    setSitesMode(mode)
    if (mode !== 'recommended') return
    patch({ sites: { useRecommended: true } })
    const suggested = new Set(sites.recommended?.languages.flatMap((l) => l.trackers.map((tr) => tr.id)))
    for (const account of sites.accounts.filter((a) => !suggested.has(a.definitionId))) {
      try {
        await call('indexers.removeAccount', { id: account.id })
        sites.accountRemoved(account.id)
      } catch (e) {
        report(e)
      }
    }
  }

  const next = () => {
    if (needsKey) return
    if (noSites && !noSitesAsked) {
      setNoSitesAsked(true)
      return
    }
    if (pending.length > 0) {
      setPendingAsked(true)
      return
    }
    go(index + 1)
  }

  const finish = async () => {
    setWorking(true)
    clearError()
    try {
      for (const name of EXTRA_KEYS) {
        const value = extras[name].trim()
        if (value !== '') await call('settings.setSecret', { name, value })
      }
      onDone(await call('setup.complete', { patch: wizardPatch(draft) }))
    } catch (e) {
      report(e)
      setWorking(false)
    }
  }

  return (
    <HoverNotes>
      <div className="setup-root">
        <main className="win setup">
          <div className="pad">
            {index === 0 ? (
              <header className="ph">
                <div>
                  <h1 className="title">{t('title')}</h1>
                  <p>{t('sub')}</p>
                </div>
              </header>
            ) : null}
            <ol className="dots" aria-label={t('progress', { n: index + 1, total: STEPS.length })}>
              {STEPS.map((id, i) => (
                <li key={id} className={i < index ? 'done' : i === index ? 'now' : ''} aria-current={i === index ? 'step' : undefined} />
              ))}
            </ol>
            <h2 className="title step-title">{t(`steps.${step}.title`)}</h2>
            <p className="step-sub">{t(`steps.${step}.sub`)}</p>

            {error ? (
              <div className="note" role="alert">
                {error}
              </div>
            ) : null}

            <div className="step-body">
              {step === 'language' ? <LanguageSection bare value={draft.language} onPick={(language) => patch({ language })} /> : null}
              {step === 'folders' ? <FoldersSection {...section} /> : null}
              {step === 'method' ? <DownloadSection {...section} debrid={debrid} /> : null}
              {step === 'sites' ? (
                <SitesChoice
                  mode={sitesMode}
                  onMode={(mode) => void chooseSitesMode(mode)}
                  sites={sites}
                  useRecommended={draft.sites.useRecommended}
                  onUseRecommended={(useRecommended) => patch({ sites: { useRecommended } })}
                />
              ) : null}
              {step === 'trackers' ? <SiteCards sites={sites} picks={picks} /> : null}
              {step === 'video' ? <VideoQuality {...section} /> : null}
              {step === 'resolution' ? <ResolutionPicker {...section} /> : null}
              {step === 'audio' ? <SpokenSection {...section} /> : null}
              {step === 'music' ? <MusicQuality {...section} /> : null}
              {step === 'extras' ? (
                <>
                  <ExtrasFields values={extras} onChange={(name, value) => setExtras((all) => ({ ...all, [name]: value }))} />
                  <ZlibraryAccount heading="h3" />
                </>
              ) : null}
              {step === 'start' ? (
                <SwitchRow label={ts('start.label')} tip={ts('tips.start')} checked={draft.startAtLogin} onChange={(startAtLogin) => patch({ startAtLogin })} />
              ) : null}
            </div>

            {needsKey ? <p className="help need-key">{t('needKey')}</p> : null}

            {noSites && noSitesAsked ? (
              <div className="note no-sites" role="alert">
                <p>{t('noSites')}</p>
                <div className="btns">
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => {
                      setNoSitesAsked(false)
                      setSitesMode('own')
                    }}
                  >
                    {t('noSitesBack')}
                  </button>
                  <button type="button" className="btn sm" onClick={() => go(index + 1)}>
                    {t('noSitesGo')}
                  </button>
                </div>
              </div>
            ) : null}

            {pending.length > 0 && pendingAsked ? (
              <div className="note no-sites pending" role="alert">
                <p>{t('trackerPending', { names: pending.map((p) => p.name).join(', ') })}</p>
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => {
                    for (const p of pending) picks.setAsking(p.id, false)
                    go(index + 1)
                  }}
                >
                  {t('trackerSkip')}
                </button>
              </div>
            ) : null}

            <div className="btns end wiz-nav">
              <button type="button" className="btn" disabled={index === 0 || working} onClick={() => go(index - 1)}>
                {t('back')}
              </button>
              {last ? (
                <button type="button" className="btn pri" disabled={working} onClick={() => void finish()}>
                  {t('done')}
                </button>
              ) : (
                <button type="button" className="btn pri" disabled={needsKey || working} onClick={next}>
                  {t('next')}
                </button>
              )}
            </div>
          </div>
        </main>
      </div>
    </HoverNotes>
  )
}

export function SetupWizard({ initial, onDone }: Props) {
  const [draft, setDraft] = useState(initial)
  const i18n = useMemo(() => createI18n(draft.language), [draft.language])
  useEffect(() => {
    document.documentElement.lang = draft.language
  }, [draft.language])
  return (
    <I18nextProvider i18n={i18n}>
      <ErrorScope>{(error, clearError) => <Wizard draft={draft} setDraft={setDraft} onDone={onDone} error={error} clearError={clearError} />}</ErrorScope>
    </I18nextProvider>
  )
}
