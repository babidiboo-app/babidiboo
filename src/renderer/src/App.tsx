import { useEffect, useMemo, useState } from 'react'
import { I18nextProvider } from 'react-i18next'
import type { Settings } from '@shared/types'
import { NavProvider, useNav } from './app/nav'
import { ContentSitesWindow } from './components/ContentSitesWindow'
import { LibraryWindow } from './components/LibraryWindow'
import { LoginWindow } from './components/LoginWindow'
import { Menu } from './components/Menu'
import { MessageBar } from './components/MessageBar'
import { TracksWindow } from './components/TracksWindow'
import { UpdateWindow } from './components/UpdateWindow'
import { GrabScope } from './components/media'
import { call, on } from './lib/babi'
import { reportError } from './lib/reportError'
import { DownloadActivityProvider } from './lib/DownloadActivity'
import { createI18n } from './lib/i18n'
import { useSpatialKeys } from './lib/useSpatialKeys'
import { SCREENS } from './screens'
import { SetupWizard } from './screens/setup/SetupWizard'

function Shell({ settings, onSettings }: { settings: Settings; onSettings(next: Settings): void }) {
  const { place } = useNav()
  const Screen = SCREENS[place.screen]
  // Decided once per start: the library window stays up while it reports its progress, after the setting flips.
  const [library, setLibrary] = useState(!settings.tracksLibraryOffered && settings.languages.extraLanguages === 'ask')
  const [loginOpen, setLoginOpen] = useState(false)
  // Auto goes on in main after its screen closes; this scope says the answer and asks any question from the bar.
  return (
    <GrabScope background>
      <div id="app">
        <Menu />
        <main id="main" className="win">
          <div id="scroll" tabIndex={-1}>
            <Screen key={`${place.screen}:${JSON.stringify(place.params)}`} />
          </div>
        </main>
        <MessageBar
          visible={settings.showMessageBar}
          onHide={() => void call('settings.update', { patch: { showMessageBar: false } }).then(onSettings)}
        />
        <UpdateWindow hold={loginOpen} />
        {/* One window at a time: the sites offer first, then the library, then the questions about downloads. */}
        {!settings.contentSitesOffered ? (
          <ContentSitesWindow onSettings={onSettings} />
        ) : library ? (
          <LibraryWindow onSettings={onSettings} onClose={() => setLibrary(false)} />
        ) : (
          <>
            <LoginWindow onOpen={setLoginOpen} />
            <TracksWindow hold={loginOpen} />
          </>
        )}
      </div>
    </GrabScope>
  )
}

export function App() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [setupDone, setSetupDone] = useState<boolean | null>(null)
  const [failed, setFailed] = useState(false)
  useSpatialKeys()

  useEffect(() => {
    const failedTo = (what: string) => (error: unknown) => {
      reportError(error, what)
      setFailed(true)
    }
    call('settings.get').then(setSettings, failedTo('settings.get'))
    call('setup.state').then(({ done }) => setSetupDone(done), failedTo('setup.state'))
    return on('settings.changed', setSettings)
  }, [])

  const language = settings?.language ?? 'en'
  const i18n = useMemo(() => createI18n(language), [language])
  useEffect(() => {
    document.documentElement.lang = language
  }, [language])

  if (failed) return <p role="alert">{i18n.t('errors.generic')}</p>
  if (!settings || setupDone === null) return null
  if (!setupDone) {
    return (
      <SetupWizard
        initial={settings}
        onDone={(saved) => {
          setSettings(saved)
          setSetupDone(true)
        }}
      />
    )
  }
  return (
    <I18nextProvider i18n={i18n}>
      <NavProvider>
        <DownloadActivityProvider>
          <Shell settings={settings} onSettings={setSettings} />
        </DownloadActivityProvider>
      </NavProvider>
    </I18nextProvider>
  )
}
