// "I don't know what to do": next to every box that asks for a key or an account, a button opens a
// window that says, for someone who has never done it, which website to open, how to make an account
// there and where to copy the key from. Everything is in the app; the links only open the website.
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Modal } from '../Modal'
import { ExternalLink } from './ExternalLink'
import alldebridHome from '../../../assets/howto/alldebrid-1.webp'
import alldebridSignUp from '../../../assets/howto/alldebrid-2.webp'
import alldebridPrices from '../../../assets/howto/alldebrid-3.webp'
import alldebridKey from '../../../assets/howto/alldebrid-4.webp'
import c411SignUp from '../../../assets/howto/c411-1.webp'

/** Every account the app can ask for. `site` is any other site that needs an account. Also the ids the recommended-sites feed names. */
export const HOW_TO = ['alldebrid', 'realdebrid', 'tmdbKey', 'fanartKey', 'c411', 'zlibrary', 'site'] as const
export type HowToId = (typeof HOW_TO)[number]

/** The recommended-sites feed names a window by id; an id this version does not know gets the general one. */
export const isHowTo = (id: string | undefined): id is HowToId => id !== undefined && (HOW_TO as readonly string[]).includes(id)

/** The pages each window links to, each shown under the step that needs it. Hosts must stay inside EXTERNAL_HOSTS (main refuses the rest). */
const LINKS: Record<HowToId, readonly { key: string; step: number; url: string }[]> = {
  alldebrid: [
    { key: 'site', step: 1, url: 'https://alldebrid.com/' },
    { key: 'key', step: 4, url: 'https://alldebrid.com/apikeys/' }
  ],
  realdebrid: [
    { key: 'site', step: 1, url: 'https://real-debrid.com/' },
    { key: 'key', step: 4, url: 'https://real-debrid.com/apitoken' }
  ],
  tmdbKey: [
    { key: 'site', step: 1, url: 'https://www.themoviedb.org/signup' },
    { key: 'key', step: 2, url: 'https://www.themoviedb.org/settings/api' }
  ],
  fanartKey: [
    { key: 'site', step: 1, url: 'https://fanart.tv/' },
    { key: 'key', step: 2, url: 'https://fanart.tv/get-an-api-key/' }
  ],
  c411: [
    { key: 'site', step: 1, url: 'https://c411.org/' },
    { key: 'key', step: 2, url: 'https://c411.org/user/integrations' }
  ],
  zlibrary: [{ key: 'site', step: 1, url: 'https://z-lib.gd/' }],
  site: []
}

/** What the page of a step looks like, by step number. */
const PICTURES: Partial<Record<HowToId, Record<number, string>>> = {
  alldebrid: { 1: alldebridHome, 2: alldebridSignUp, 3: alldebridPrices, 4: alldebridKey },
  c411: { 1: c411SignUp }
}

/** Steps are numbered keys (s1, s2, …) so a language can have as many as it needs. */
const MAX_STEPS = 8

/** The numbered steps with their links and pictures, then the closing note. */
export function HowToSteps({ id, name }: { id: HowToId; name?: string }) {
  const { t, i18n } = useTranslation('settings')
  const base = `howto.${id}`
  const vars = { name: name ?? '' }
  const steps: string[] = []
  for (let n = 1; n <= MAX_STEPS && i18n.exists(`${base}.s${n}`, { ns: 'settings' }); n++) steps.push(t(`${base}.s${n}`, vars))
  const note = i18n.exists(`${base}.note`, { ns: 'settings' }) ? t(`${base}.note`, vars) : null
  return (
    <>
      <ol className="howto-steps">
        {steps.map((step, i) => {
          const picture = PICTURES[id]?.[i + 1]
          return (
            <li key={step}>
              {step}
              {LINKS[id]
                .filter((link) => link.step === i + 1)
                .map((link) => (
                  <div key={link.key}>
                    <ExternalLink url={link.url}>{t(`${base}.links.${link.key}`)}</ExternalLink>
                  </div>
                ))}
              {picture ? <img src={picture} alt="" /> : null}
            </li>
          )
        })}
      </ol>
      {note ? <p className="mute">{note}</p> : null}
    </>
  )
}

export function HowToWindow({ id, name, onClose }: { id: HowToId; name?: string; onClose(): void }) {
  const { t } = useTranslation('settings')
  const vars = { name: name ?? '' }
  return (
    <Modal wide title={t(`howto.${id}.title`, vars)} onClose={onClose}>
      <div className="why howto-body">
        <p>{t(`howto.${id}.intro`, vars)}</p>
        <h3>{t('howto.stepsTitle')}</h3>
        <HowToSteps id={id} name={name} />
      </div>
      <div className="btns end">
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
