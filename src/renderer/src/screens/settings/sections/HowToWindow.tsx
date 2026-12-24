// "I don't know what to do": next to every box that asks for a key or an account, a button opens a
// window that says, for someone who has never done it, which website to open, how to make an account
// there and where to copy the key from. Everything is in the app; the links only open the website.
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Modal } from '../Modal'
import { ExternalLink } from './ExternalLink'

/** Every account the app can ask for. `site` is any other site that needs an account. Also the ids the recommended-sites feed names. */
export const HOW_TO = ['alldebrid', 'realdebrid', 'tmdbKey', 'fanartKey', 'c411', 'zlibrary', 'site'] as const
export type HowToId = (typeof HOW_TO)[number]

/** The recommended-sites feed names a window by id; an id this version does not know gets the general one. */
export const isHowTo = (id: string | undefined): id is HowToId => id !== undefined && (HOW_TO as readonly string[]).includes(id)

/** The pages each window links to, in order. Hosts must stay inside EXTERNAL_HOSTS (main refuses the rest). */
const LINKS: Record<HowToId, readonly { key: string; url: string }[]> = {
  alldebrid: [
    { key: 'site', url: 'https://alldebrid.com/' },
    { key: 'key', url: 'https://alldebrid.com/apikeys/' }
  ],
  realdebrid: [
    { key: 'site', url: 'https://real-debrid.com/' },
    { key: 'key', url: 'https://real-debrid.com/apitoken' }
  ],
  tmdbKey: [
    { key: 'site', url: 'https://www.themoviedb.org/signup' },
    { key: 'key', url: 'https://www.themoviedb.org/settings/api' }
  ],
  fanartKey: [
    { key: 'site', url: 'https://fanart.tv/' },
    { key: 'key', url: 'https://fanart.tv/get-an-api-key/' }
  ],
  c411: [
    { key: 'site', url: 'https://c411.org/' },
    { key: 'key', url: 'https://c411.org/user/integrations' }
  ],
  zlibrary: [{ key: 'site', url: 'https://z-lib.gd/' }],
  site: []
}

/** Steps are numbered keys (s1, s2, …) so a language can have as many as it needs. */
const MAX_STEPS = 8

export function HowToWindow({ id, name, onClose }: { id: HowToId; name?: string; onClose(): void }) {
  const { t, i18n } = useTranslation('settings')
  const base = `howto.${id}`
  const vars = { name: name ?? '' }
  const steps: string[] = []
  for (let n = 1; n <= MAX_STEPS && i18n.exists(`${base}.s${n}`, { ns: 'settings' }); n++) steps.push(t(`${base}.s${n}`, vars))
  const note = i18n.exists(`${base}.note`, { ns: 'settings' }) ? t(`${base}.note`, vars) : null
  return (
    <Modal wide title={t(`${base}.title`, vars)} onClose={onClose}>
      <div className="why">
        <p>{t(`${base}.intro`, vars)}</p>
        <h3>{t('howto.stepsTitle')}</h3>
        <ol>
          {steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        {note ? <p className="mute">{note}</p> : null}
      </div>
      <div className="btns end">
        {LINKS[id].map((link) => (
          <ExternalLink key={link.key} url={link.url}>
            {t(`${base}.links.${link.key}`)}
          </ExternalLink>
        ))}
        <button type="button" className="btn" data-autofocus onClick={onClose}>
          {t('howto.ok')}
        </button>
      </div>
    </Modal>
  )
}

/** The button itself: "I don't know what to do", then the window for that account. */
export function HowToButton({ id, name }: { id: HowToId; name?: string }) {
  const { t } = useTranslation('settings')
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="link" onClick={() => setOpen(true)}>
        {t('howto.button')}
      </button>
      {open ? <HowToWindow id={id} name={name} onClose={() => setOpen(false)} /> : null}
    </>
  )
}
