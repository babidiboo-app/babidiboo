// The one-time window for installs set up before content sites existed (SPEC › Indexers, "Content
// sites"). It shows only the content cards, all closed. "Not now", "Done", Escape and a click outside
// all close it for good (settings.contentSitesOffered); the message bar then says what was added.
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Settings } from '@shared/types'
import { call } from '../lib/babi'
import { sayLocally } from '../lib/localNotes'
import { reportError } from '../lib/reportError'
import { Modal } from '../screens/settings/Modal'
import { ErrorScope } from '../screens/settings/report'
import { ContentSites } from '../screens/settings/sections/SitesSection'
import { useSites, useTrackerPicks, type SitesData } from '../screens/settings/sections/useSites'
import '../screens/settings/settings.css'

interface Props {
  onSettings(next: Settings): void
}

export function ContentSitesWindow(props: Props) {
  return <ErrorScope>{(error) => <Window {...props} error={error} />}</ErrorScope>
}

function Window({ onSettings, error }: Props & { error: string | null }) {
  const { t } = useTranslation('settings')
  const sites = useSites()
  const picks = useTrackerPicks()
  /** Sites switched on in this window, by definition id; switched off again, they leave. */
  const added = useRef(new Set<string>())
  const [closed, setClosed] = useState(false)
  const contents = sites.recommended?.contents ?? []

  const close = (say: boolean) => {
    if (closed) return
    setClosed(true)
    call('settings.update', { patch: { contentSitesOffered: true } }).then(onSettings, reportError)
    if (!say) return
    const names = contents.flatMap((c) => c.sites).filter((s) => added.current.has(s.id)).map((s) => s.name)
    sayLocally(
      names.length > 0
        ? { level: 'info', key: 'settings:contentWindow.added', params: { names: names.join(', ') } }
        : { level: 'info', key: 'settings:contentWindow.nothingAdded' }
    )
  }

  /** A feed with nothing to offer: nothing to ask, and nothing to say. */
  const nothingToOffer = sites.recommended !== null && contents.length === 0
  useEffect(() => {
    if (nothingToOffer) close(false)
    // runs once, when the feed turns out to have no content sites
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nothingToOffer])

  if (closed || contents.length === 0) return null

  const tracked: SitesData = {
    ...sites,
    accountSaved: (account) => {
      added.current.add(account.definitionId)
      sites.accountSaved(account)
    },
    accountRemoved: (id) => {
      const account = sites.accounts.find((a) => a.id === id)
      if (account) added.current.delete(account.definitionId)
      sites.accountRemoved(id)
    }
  }

  return (
    <Modal wide kicker={t('contentWindow.kicker')} title={t('contentWindow.title')} text={t('contentWindow.text')} onClose={() => close(true)}>
      <div className="cw-body">
        {error ? (
          <div className="note" role="alert">
            {error}
          </div>
        ) : null}
        <ContentSites sites={tracked} picks={picks} />
        <p className="mute">{t('contentWindow.later')}</p>
      </div>
      <div className="btns end">
        <button type="button" className="btn" onClick={() => close(true)}>
          {t('contentWindow.notNow')}
        </button>
        <button type="button" className="btn pri" data-autofocus onClick={() => close(true)}>
          {t('contentWindow.done')}
        </button>
      </div>
    </Modal>
  )
}
