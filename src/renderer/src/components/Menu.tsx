import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { TABS, useNav, type Tab } from '../app/nav'
import { activeCount, useDownloadRows } from '../lib/DownloadActivity'
import { PixelIcon, type PixelIconName } from './PixelIcon'

const ICON: Record<Tab, PixelIconName> = { movies: 'movies', tv: 'tv', music: 'music', books: 'books', downloads: 'down', import: 'import', settings: 'gear' }

/**
 * The stamp on the Downloads icon: how many downloads are running or waiting in line, from the live rows,
 * on every screen. Hidden at 0. It pops once each time the number goes up, so a download just added
 * shows the count bump. `count` is null until the first list has loaded.
 */
function ActiveCount({ count }: { count: number | null }) {
  const last = useRef<number | null>(null)
  const [bumps, setBumps] = useState(0)
  useEffect(() => {
    // The first list sets the number quietly; only a rise after that pops.
    if (count === null) return
    if (last.current !== null && count > last.current) setBumps((b) => b + 1)
    last.current = count
  }, [count])
  if (!count) return null
  return (
    <span key={bumps} className={bumps > 0 ? 'count pop-in' : 'count'} aria-hidden="true">
      {count}
    </span>
  )
}

export function Menu() {
  const { t } = useTranslation()
  const nav = useNav()
  const { rows } = useDownloadRows()
  const active = activeCount(rows)
  return (
    <nav id="menu" className="win" aria-label={t('app.menuLabel')}>
      <div className="brand title">
        {t('app.brandStart')}
        <b>{t('app.brandEnd')}</b>
      </div>
      <ul>
        {TABS.map((tab) => {
          const on = nav.place.tab === tab
          return (
            <li key={tab}>
              <button
                className={on ? 'mi on' : 'mi'}
                aria-current={on ? 'page' : undefined}
                // The stamp is a bare number: the button says what it counts ("Downloads, 2 active").
                aria-label={tab === 'downloads' && active > 0 ? t('menu.downloadsActive', { count: active }) : undefined}
                onClick={() => nav.tab(tab)}
              >
                <span className="cur" />
                <span className="icobox">
                  <PixelIcon name={ICON[tab]} size={18} />
                  {tab === 'downloads' ? <ActiveCount count={rows === null ? null : active} /> : null}
                </span>
                <span className="lbl">
                  <b>{t(`menu.${tab}`)}</b>
                  <small>{t(`menu.${tab}Sub`)}</small>
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
