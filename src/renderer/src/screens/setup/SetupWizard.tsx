// First-run setup: one question per page, every page already holds a good answer, so Next is enough.
// The answers live in a draft until Done, which saves them in one go.
import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import { I18nextProvider, useTranslation } from 'react-i18next'
import type { RecommendedSites, Settings, SettingsPatch } from '@shared/types'
import { CheckDialog } from '../../components/CheckDialog'
import { call } from '../../lib/babi'
import { createI18n } from '../../lib/i18n'
import '../settings/settings.css'
import './setup.css'
import { HoverNotes } from '../settings/HoverNotes'
import { applyPatch } from '../settings/patch'
import { ErrorScope, useReport } from '../settings/report'
import { FoldersSection } from '../settings/sections/FoldersSection'
import { LanguageSection } from '../settings/sections/LanguageSection'
import { languageName } from '../settings/sections/SitePicker'
import { useDebridKey } from '../settings/sections/useDebridKey'
import { useSites } from '../settings/sections/useSites'
import { AccountPage, ContentLanguagesPage, DebridPage, ProtectionPage, QualityPage, type Protection } from './pages'

type AccountStep = `account:${string}`
export type StepId = 'language' | 'folders' | 'protection' | 'debrid' | 'languages' | AccountStep | 'quality'

/** SPEC "First-run setup": the pages in order. Two of them depend on earlier answers. */
export function stepsFor(draft: Settings, recommended: RecommendedSites | null): StepId[] {
  const wanted = new Set<string>(draft.languages.audio.map((a) => a.lang))
  const accounts = (recommended?.languages ?? []).filter((l) => l.trackers.length > 0 && wanted.has(l.language))
  return [
    'language',
    'folders',
    'protection',
    ...(draft.downloadMethod === 'debrid' ? (['debrid'] as const) : []),
    'languages',
    ...accounts.map((l): AccountStep => `account:${l.language}`),
    'quality'
  ]
}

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
    languages: draft.languages
  }
}

interface Props {
  initial: Settings
  /** Setup is saved; the app can open. */
  onDone(settings: Settings): void
}

interface WizardProps {
  draft: Settings
  setDraft: Dispatch<SetStateAction<Settings>>
  onDone(settings: Settings): void
  /** A plain sentence for the last failure, null when there is none. */
  error: string | null
  clearError(): void
}

function Wizard({ draft, setDraft, onDone, error, clearError }: WizardProps) {
  const { t, i18n } = useTranslation('setup')
  const report = useReport()
  const [step, setStep] = useState<StepId>('language')
  const [working, setWorking] = useState(false)
  /** Downloading directly, but behind the person's own VPN: only changes what this page shows as picked. */
  const [vpn, setVpn] = useState(false)
  const [customQuality, setCustomQuality] = useState(false)

  const sites = useSites()
  // Signing in picks the service: the draft follows the one main connected.
  const debrid = useDebridKey(draft, (service) => setDraft((d) => applyPatch(d, { debrid: { service } })))

  const steps = stepsFor(draft, sites.recommended)
  const index = steps.indexOf(step)
  const last = index === steps.length - 1
  const patch = (change: SettingsPatch) => setDraft(applyPatch(draft, change))
  const page = { settings: draft, onPatch: patch }

  const account = step.startsWith('account:') ? sites.recommended?.languages.find((l) => step === `account:${l.language}`) : undefined
  const missing =
    step === 'debrid'
      ? !debrid.connected
      : account !== undefined && !account.trackers.some((tr) => sites.accounts.some((a) => a.definitionId === tr.id && a.enabled))

  const go = (to: StepId) => {
    clearError()
    setStep(to)
  }

  const protection: Protection = draft.downloadMethod === 'debrid' ? 'debrid' : vpn ? 'vpn' : 'none'
  const protect = (choice: Protection) => {
    setVpn(choice === 'vpn')
    patch({ downloadMethod: choice === 'debrid' ? 'debrid' : 'torrent' })
  }

  const skip = () => {
    if (step === 'debrid') protect('none')
    go(steps[index + 1]!)
  }

  const finish = async () => {
    setWorking(true)
    clearError()
    try {
      onDone(await call('setup.complete', { patch: wizardPatch(draft) }))
    } catch (e) {
      report(e)
      setWorking(false)
    }
  }

  const text = account ? 'account' : step
  const heading = step === 'debrid' && debrid.connected && !debrid.switching ? 'debridConnected' : text
  const vars = account
    ? { language: languageName(account.language, i18n.language), sites: account.trackers.map((tr) => tr.name).join(', ') }
    : {}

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
            <ol className="dots" aria-label={t('progress', { n: index + 1, total: steps.length })}>
              {steps.map((id, i) => (
                <li key={id} className={i < index ? 'done' : i === index ? 'now' : ''} aria-current={i === index ? 'step' : undefined} />
              ))}
            </ol>
            <h2 className="title step-title">{t(`steps.${heading}.title`, vars)}</h2>
            <p className="step-sub">{t(`steps.${heading}.sub`, vars)}</p>

            {error ? (
              <div className="note" role="alert">
                {error}
              </div>
            ) : null}

            <div className="step-body">
              {step === 'language' ? <LanguageSection bare value={draft.language} onPick={(language) => patch({ language })} /> : null}
              {step === 'folders' ? <FoldersSection {...page} bare /> : null}
              {step === 'protection' ? <ProtectionPage value={protection} onPick={protect} /> : null}
              {step === 'debrid' ? <DebridPage {...page} debrid={debrid} /> : null}
              {step === 'languages' ? <ContentLanguagesPage {...page} /> : null}
              {account ? <AccountPage key={account.language} language={account.language} trackers={account.trackers} sites={sites} /> : null}
              {step === 'quality' ? <QualityPage {...page} open={customQuality} onOpen={() => setCustomQuality(true)} /> : null}
            </div>

            {missing ? (
              <div className="skip">
                <p className="help">{t(`skip.${text}.help`)}</p>
                <button type="button" className="btn sm" onClick={skip}>
                  {t(`skip.${text}.go`)}
                </button>
              </div>
            ) : null}

            <div className="btns end wiz-nav">
              <button type="button" className="btn" disabled={index === 0 || working} onClick={() => go(steps[index - 1]!)}>
                {t('back')}
              </button>
              {last ? (
                <button type="button" className="btn pri" disabled={working} onClick={() => void finish()}>
                  {t('done')}
                </button>
              ) : (
                <button type="button" className="btn pri" disabled={missing || working} onClick={() => go(steps[index + 1]!)}>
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
  // A debrid service is what we recommend, so it is the answer already picked.
  const [draft, setDraft] = useState(() => applyPatch(initial, { downloadMethod: 'debrid' }))
  const i18n = useMemo(() => createI18n(draft.language), [draft.language])
  useEffect(() => {
    document.documentElement.lang = draft.language
  }, [draft.language])
  return (
    <I18nextProvider i18n={i18n}>
      <ErrorScope>{(error, clearError) => <Wizard draft={draft} setDraft={setDraft} onDone={onDone} error={error} clearError={clearError} />}</ErrorScope>
      <CheckDialog />
    </I18nextProvider>
  )
}
