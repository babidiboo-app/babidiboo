// Settings tab: everything the first-run setup asked, editable at any time. Each change is saved
// at once; a background event (a finished download, another window) never resets what is on screen.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { Settings, SettingsPatch } from '@shared/types'
import { useNav } from '../../app/nav'
import { call, on } from '../../lib/babi'
import { reportError } from '../../lib/reportError'
import './settings.css'
import { HoverNotes } from './HoverNotes'
import { applyPatch } from './patch'
import { ErrorScope, useReport } from './report'
import { DownloadSection } from './sections/DownloadSection'
import { ExtrasSection } from './sections/ExtrasSection'
import { FoldersSection } from './sections/FoldersSection'
import { Group } from './sections/Group'
import { LanguageSection } from './sections/LanguageSection'
import { AskBeforeAutoSection, ExtraLanguagesSection, SpokenSection, SubtitlesSection } from './sections/LanguagesSections'
import { UnsurePicker } from './sections/UnsurePicker'
import { MusicQuality, ResolutionPicker, VideoQuality } from './sections/QualitySections'
import { SearchHistorySection } from './sections/SearchHistorySection'
import { SeedingSection } from './sections/SeedingSection'
import { SitesSection } from './sections/SitesSection'
import { SwitchRow } from './sections/SwitchRow'
import { TitlesSection } from './sections/TitlesSection'
import { UpdatesSection } from './sections/UpdatesSection'
import { ZlibrarySection } from './sections/ZlibrarySection'
import { useDebridKey } from './sections/useDebridKey'
import { useSites, useTrackerPicks } from './sections/useSites'

/** One tab per group of blocks. A deep link opens one with `nav.tab('settings', { section })`. */
export const SETTINGS_TABS = ['general', 'languages', 'download', 'sites', 'quality', 'extras', 'updates'] as const
export type SettingsTab = (typeof SETTINGS_TABS)[number]

/** The tab last opened in this window, so coming back to Settings lands where the person left. */
const REMEMBERED = 'babidiboo.settings.tab'
const isTab = (value: unknown): value is SettingsTab => SETTINGS_TABS.includes(value as SettingsTab)

function firstTab(section: unknown): SettingsTab {
  if (isTab(section)) return section
  const remembered = sessionStorage.getItem(REMEMBERED)
  return isTab(remembered) ? remembered : 'general'
}

/** A tab's blocks: two columns filled by hand, so a tall block never pushes the rest into one column. */
function Columns({ left, right }: { left: ReactNode; right?: ReactNode }) {
  if (!right) return <div className="cols one">{left}</div>
  return (
    <div className="cols">
      <div className="col">{left}</div>
      <div className="col">{right}</div>
    </div>
  )
}

function SettingsForm({ initial, error, clearError }: { initial: Settings; error: string | null; clearError(): void }) {
  const { t } = useTranslation('settings')
  const report = useReport()
  const nav = useNav()
  const [settings, setSettings] = useState(initial)
  const [tab, setTab] = useState<SettingsTab>(() => firstTab(nav.place.params.section))
  const tabRefs = useRef<Partial<Record<SettingsTab, HTMLButtonElement | null>>>({})
  const latest = useRef(0)
  const debrid = useDebridKey(settings)
  const sites = useSites()
  const picks = useTrackerPicks()

  useEffect(() => on('settings.changed', setSettings), [])
  useEffect(() => sessionStorage.setItem(REMEMBERED, tab), [tab])
  // A second link to the same spot keeps this screen (same params) but must still bring its tab forward.
  useEffect(() => {
    const { section } = nav.place.params
    if (isTab(section)) setTab(section)
  }, [nav.place])

  /** Shows the change at once, then keeps what main answers; a failed save goes back to what main holds. */
  const patch = (change: SettingsPatch) => {
    const mine = ++latest.current
    clearError()
    setSettings((s) => applyPatch(s, change))
    call('settings.update', { patch: change }).then(
      (saved) => mine === latest.current && setSettings(saved),
      async (e: unknown) => {
        report(e)
        const held = await call('settings.get').catch(() => null)
        if (held && mine === latest.current) setSettings(held)
      }
    )
  }

  /** Left/Right move between tabs (wrapping), Home/End jump to the ends; the tab opens as it gets focus. */
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const at = SETTINGS_TABS.indexOf(tab)
    const last = SETTINGS_TABS.length - 1
    const to =
      e.key === 'ArrowRight' ? (at === last ? 0 : at + 1)
      : e.key === 'ArrowLeft' ? (at === 0 ? last : at - 1)
      : e.key === 'Home' ? 0
      : e.key === 'End' ? last
      : -1
    if (to < 0) return
    e.preventDefault()
    const next = SETTINGS_TABS[to]!
    setTab(next)
    tabRefs.current[next]?.focus()
  }

  const torrent = settings.downloadMethod === 'torrent'
  const section = { settings, onPatch: patch }

  const label: Record<SettingsTab, string> = {
    general: t('tabs.general'),
    languages: t('tabs.languages'),
    download: t('tabs.download'),
    sites: t('sites.title'),
    quality: t('quality.title'),
    extras: t('extras.title'),
    updates: t('tabs.updates')
  }

  const panels: Record<SettingsTab, ReactNode> = {
    general: (
      <Columns
        left={
          <>
            <TitlesSection {...section} />
            <FoldersSection {...section} />
          </>
        }
        right={
          <>
            <Group title={t('start.title')}>
              <SwitchRow
                label={t('start.label')}
                tip={t('tips.start')}
                checked={settings.startAtLogin}
                onChange={(startAtLogin) => patch({ startAtLogin })}
              />
            </Group>
            <Group title={t('messages.title')}>
              <SwitchRow
                label={t('messages.label')}
                tip={t('tips.messageBar')}
                checked={settings.showMessageBar}
                onChange={(showMessageBar) => patch({ showMessageBar })}
              />
              <p className="help">{t('messages.help')}</p>
            </Group>
            <SearchHistorySection />
          </>
        }
      />
    ),
    languages: (
      <Columns
        left={
          <>
            <SpokenSection {...section} />
            <SubtitlesSection {...section} />
          </>
        }
        right={
          <>
            <AskBeforeAutoSection {...section} />
            <ExtraLanguagesSection {...section} />
            <LanguageSection value={settings.language} onPick={(language) => patch({ language })} />
          </>
        }
      />
    ),
    download: (
      <Columns
        left={<DownloadSection {...section} debrid={debrid} />}
        right={torrent ? <SeedingSection {...section} hasPrivateSite={sites.accounts.some((a) => a.private)} /> : undefined}
      />
    ),
    sites: <Columns left={<SitesSection {...section} sites={sites} picks={picks} />} />,
    quality: (
      <Columns
        left={
          <Group title={t('quality.title')}>
            <p className="help">{t('quality.autoHelp')}</p>
            <p className="sh">{t('quality.video')}</p>
            <VideoQuality {...section} />
            <ResolutionPicker {...section} />
            <p className="sh" style={{ marginTop: 16 }}>
              {t('quality.unsure.title')}
            </p>
            <UnsurePicker {...section} />
            <p className="sh" style={{ marginTop: 16 }}>
              {t('quality.music')}
            </p>
            <MusicQuality {...section} />
          </Group>
        }
      />
    ),
    extras: <Columns left={<ExtrasSection />} right={<ZlibrarySection {...section} />} />,
    updates: <Columns left={<UpdatesSection />} />
  }

  return (
    <HoverNotes>
      <div className="pad">
        <header className="ph">
          <div>
            <h1 className="title">{t('title')}</h1>
            <p>{t('sub')}</p>
          </div>
        </header>
        {error ? (
          <div className="note" role="alert">
            {error}
          </div>
        ) : null}
        <div className="tabs settabs" role="tablist" aria-label={t('title')}>
          {SETTINGS_TABS.map((name) => (
            <button
              key={name}
              ref={(el) => {
                tabRefs.current[name] = el
              }}
              type="button"
              id={`settings-tab-${name}`}
              className="tab"
              role="tab"
              aria-selected={tab === name}
              aria-controls={`settings-panel-${name}`}
              tabIndex={tab === name ? 0 : -1}
              onClick={() => setTab(name)}
              onKeyDown={onTabKey}
            >
              <span className="cur" aria-hidden="true" />
              {label[name]}
            </button>
          ))}
        </div>
        {/* Every panel stays mounted, so a half-typed key or an open site list survives a tab switch. */}
        {SETTINGS_TABS.map((name) => (
          <div
            key={name}
            id={`settings-panel-${name}`}
            className="setpanel"
            role="tabpanel"
            aria-labelledby={`settings-tab-${name}`}
            hidden={tab !== name}
          >
            {panels[name]}
          </div>
        ))}
      </div>
    </HoverNotes>
  )
}

export function SettingsScreen() {
  const { t } = useTranslation()
  const [settings, setSettings] = useState<Settings | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let live = true
    call('settings.get').then(
      (s) => live && setSettings(s),
      (error: unknown) => {
        reportError(error, 'settings.get')
        if (live) setFailed(true)
      }
    )
    return () => {
      live = false
    }
  }, [])

  if (failed) return <p role="alert" className="pad">{t('errors.generic')}</p>
  return settings ? (
    <ErrorScope>{(error, clearError) => <SettingsForm initial={settings} error={error} clearError={clearError} />}</ErrorScope>
  ) : null
}
