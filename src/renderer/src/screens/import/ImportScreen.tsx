// "Import from another service" (music only): choose the service, add its export file, then tick
// what to download. Main reads the file and makes it a list: it matches each line to the music catalog and
// sends the ticked lines to Auto one by one, like the Auto button of an album or song page, even with this
// screen closed (the checklist: ./review).
import { useEffect, useRef, useState, type Dispatch, type DragEvent, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { AppError } from '@shared/errors'
import { have } from '@shared/musicLists'
import type { ImportItem, ImportSource, MusicList } from '@shared/types'
import { useNav } from '../../app/nav'
import { BusyMark } from '../../components/BusyMark'
import { useRemembered } from '../../components/media'
import { call } from '../../lib/babi'
import { reportError } from '../../lib/reportError'
import { Cursor, errorText } from '../music/parts'
import { useListReview } from './review'
import './import.css'

type Step = 1 | 2 | 3
type View = 'albums' | 'liked' | 'playlists'

interface Kept {
  step: Step
  source: ImportSource
  /** The list the read file became; main keeps its lines. */
  listId: number | null
  hideHave: boolean
  view: View
}

const START: Kept = { step: 1, source: 'spotify', listId: null, hideHave: true, view: 'albums' }
const MAX_BYTES = 200 * 1024 * 1024
/**
 * Where each service's "download your data" button is; opened in the browser from step 2. Amazon's
 * page is on the person's own country site, so it is worded with the language (import.amazon.page).
 */
const ACCOUNT_PAGE: Partial<Record<ImportSource, string>> = {
  spotify: 'https://www.spotify.com/account/privacy/',
  deezer: 'https://www.deezer.com/account/'
}
/** Why main could not read a file: import.read fails with one of these as its message, worded here in the user's language. */
const REASONS: Record<string, true> = {
  badZip: true,
  notSpotify: true,
  noSpotifyLines: true,
  notDeezer: true,
  noDeezerLines: true,
  notAmazon: true,
  noAmazonLines: true,
  csvColumns: true,
  noCsvLines: true
}
const ACCEPT: Record<ImportSource, string> = { spotify: '.zip,.json', deezer: '.xlsx', amazon: '.zip,.csv', csv: '.csv,.tsv,.txt' }
/** How many steps get the service's own file (step1…stepN in its i18n section); any other service: how to make one. */
const STEPS: Record<ImportSource, number> = { spotify: 5, deezer: 4, amazon: 5, csv: 3 }
const GROUP_OF: Record<View, ImportItem['group']> = { albums: 'albums', liked: 'liked', playlists: 'playlist' }

export function ImportScreen() {
  const { t } = useTranslation('import')
  const nav = useNav()
  const [remembered, remember] = useRemembered<Kept>('import', START)
  // A notice or the Downloads tab opens a list by its id.
  const [kept, setKept] = useState<Kept>(() => {
    const asked = nav.place.params.list
    return typeof asked === 'number' ? { ...remembered, step: 3, listId: asked } : remembered
  })
  useEffect(() => {
    remember(kept)
  }, [kept, remember])
  const patch = (change: (k: Kept) => Partial<Kept>) => setKept((k) => ({ ...k, ...change(k) }))

  return (
    <div className="pad import">
      <header className="ph">
        <div>
          <h1 className="title">{t('title')}</h1>
          <p>{t('sub')}</p>
        </div>
      </header>
      <Steps kept={kept} go={(step) => patch(() => ({ step }))} />
      {kept.step === 1 && <PickStep source={kept.source} pick={(source) => patch(() => ({ source }))} next={() => patch(() => ({ step: 2 }))} />}
      {kept.step === 2 && (
        <FileStep
          source={kept.source}
          back={() => patch(() => ({ step: 1 }))}
          read={(list) => {
            const first = (['albums', 'liked', 'playlists'] as View[]).find((v) => list.items.some((i) => i.group === GROUP_OF[v])) ?? 'albums'
            patch(() => ({ step: 3, listId: list.id, view: first }))
          }}
        />
      )}
      {kept.step === 3 && kept.listId !== null && <ReviewStep kept={kept} setKept={setKept} back={() => patch(() => ({ step: 2 }))} />}
    </div>
  )
}

function Steps({ kept, go }: { kept: Kept; go: (step: Step) => void }) {
  const { t } = useTranslation('import')
  const steps: [Step, string][] = [
    [1, t('steps.pick')],
    [2, t('steps.file')],
    [3, t('steps.review')]
  ]
  return (
    <nav className="import-steps" aria-label={t('steps.label')}>
      {steps.map(([step, label]) => (
        <button
          key={step}
          type="button"
          className="step"
          aria-current={kept.step === step ? 'step' : undefined}
          // The checklist needs a file read first.
          disabled={step === 3 && kept.listId === null}
          onClick={() => go(step)}
        >
          {label}
        </button>
      ))}
    </nav>
  )
}

function PickStep({ source, pick, next }: { source: ImportSource; pick: (s: ImportSource) => void; next: () => void }) {
  const { t } = useTranslation('import')
  const open: [ImportSource, string, string, string][] = [
    ['spotify', t('sources.spotify'), t('sources.spotifyText'), t('wait.days5')],
    ['deezer', t('sources.deezer'), t('sources.deezerText'), t('wait.days7')],
    ['amazon', t('sources.amazon'), t('sources.amazonText'), t('wait.days30')],
    ['csv', t('sources.csv'), t('sources.csvText'), t('wait.now')]
  ]
  // Shown so people know they are planned; their export files are not read yet.
  const later: [string, string][] = [[t('sources.youtube'), t('sources.youtubeText')]]
  return (
    <>
      <h2 className="sec">{t('kinds.label')}</h2>
      <div className="cards kinds">
        <div className="pick on">
          <strong>{t('kinds.music')}</strong>
          <span>{t('kinds.musicText')}</span>
        </div>
        <div className="pick off" aria-disabled="true">
          <strong>{t('kinds.video')}</strong>
          <span>{t('kinds.videoText')}</span>
          <span className="wait soon">{t('wait.soon')}</span>
        </div>
      </div>
      <h2 className="sec">{t('sources.label')}</h2>
      <div className="cards">
        {open.map(([id, name, text, wait]) => (
          <button key={id} type="button" className={`pick${source === id ? ' on' : ''}`} aria-pressed={source === id} onClick={() => pick(id)}>
            <Cursor />
            <strong>{name}</strong>
            <span>{text}</span>
            <span className="wait">{wait}</span>
          </button>
        ))}
        {later.map(([name, text]) => (
          <div key={name} className="pick off" aria-disabled="true">
            <strong>{name}</strong>
            <span>{text}</span>
            <span className="wait soon">{t('wait.soon')}</span>
          </div>
        ))}
      </div>
      <footer className="import-foot">
        <p className="mute">{t('noPassword')}</p>
        <button type="button" className="btn pri" onClick={next}>
          {t('continue')}
        </button>
      </footer>
    </>
  )
}

function FileStep({ source, back, read }: { source: ImportSource; back: () => void; read: (list: MusicList) => void }) {
  const { t } = useTranslation('import')
  const input = useRef<HTMLInputElement>(null)
  const [reading, setReading] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [openFailed, setOpenFailed] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const take = async (f: File | undefined) => {
    if (!f || reading) return
    if (f.size === 0) return setProblem(t('drop.empty'))
    if (f.size > MAX_BYTES) return setProblem(t('drop.tooBig'))
    setProblem(null)
    setReading(true)
    try {
      const bytes = new Uint8Array(await f.arrayBuffer())
      const file = await call('import.read', { source, name: f.name, bytes })
      const list = await call('lists.start', { file, name: t('listName', { service: t(`sources.${source}`) }) })
      if (mounted.current) read(list)
    } catch (e) {
      if (!mounted.current) return
      if (e instanceof AppError && e.code === 'INVALID_REQUEST') {
        // A file main could not use is the user's to fix, not a fault to log, unless the reason is unknown here.
        if (!REASONS[e.message]) reportError(e)
        setProblem(REASONS[e.message] ? t(`errors.${e.message}`) : t('errors.unknown'))
      } else setProblem(errorText(e, t))
    } finally {
      if (mounted.current) setReading(false)
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    void take(e.dataTransfer.files[0])
  }

  const page = source === 'amazon' ? t('amazon.page') : ACCOUNT_PAGE[source]
  const openPage = () => {
    if (!page) return
    void call('app.openExternal', { url: page }).then(
      () => setOpenFailed(false),
      (e: unknown) => {
        reportError(e)
        setOpenFailed(true)
      }
    )
  }

  const steps = STEPS[source]
  return (
    <>
      <section className="how">
        <h2 className="sec">{t(`${source}.heading`)}</h2>
        <ol>
          {Array.from({ length: steps }, (_, i) => (
            <li key={i}>
              {t(`${source}.step${i + 1}`)}
              {i === 0 && page && (
                <>
                  {' '}
                  <button type="button" className="btn sm" onClick={openPage}>
                    {t('openBrowser')}
                  </button>
                </>
              )}
            </li>
          ))}
        </ol>
        {openFailed && <p className="note">{t(`${source}.openFailed`)}</p>}
        {source === 'csv' && <p className="mute">{t('csv.tools')}</p>}
      </section>
      <div className="drop" data-testid="drop" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
        {reading ? (
          <p className="note pending" role="status">
            <BusyMark />
            <span>{t('drop.reading')}</span>
          </p>
        ) : (
          <>
            <strong>{t('drop.label')}</strong>
            <span className="mute">{t('drop.or')}</span>
            <button type="button" className="btn" onClick={() => input.current?.click()}>
              {t('drop.choose')}
            </button>
          </>
        )}
        <input
          ref={input}
          type="file"
          hidden
          data-testid="file-input"
          accept={ACCEPT[source]}
          onChange={(e) => {
            void take(e.target.files?.[0])
            // The same file can be chosen again after a fix.
            e.target.value = ''
          }}
        />
      </div>
      {problem && (
        <p className="note import-problem" role="alert">
          {problem}
        </p>
      )}
      <p className="mute">{t('fileNote')}</p>
      <footer className="import-foot">
        <button type="button" className="btn" onClick={back}>
          {t('back')}
        </button>
      </footer>
    </>
  )
}

interface ReviewProps {
  kept: Kept
  setKept: Dispatch<SetStateAction<Kept>>
  back: () => void
}

function ReviewStep({ kept, setKept, back }: ReviewProps) {
  const { t } = useTranslation('import')
  const nav = useNav()
  const listId = kept.listId
  // The line goes to the Music search box, whose pick becomes its match here.
  const searchByHand = (item: ImportItem) => {
    if (listId !== null) nav.go('music', { chooseList: listId, key: item.key, kind: item.kind, artist: item.artist, title: item.title })
  }
  const review = useListReview(listId, { from: 'import', searchByHand })
  const { ticked, sending, row } = review
  if (review.gone) return <p className="empty">{t('gone')}</p>
  if (!review.list) return null
  const items = review.list.items

  const views: [View, number][] = [
    ['albums', items.filter((i) => i.group === 'albums').length],
    ['liked', items.filter((i) => i.group === 'liked').length],
    ['playlists', new Set(items.filter((i) => i.group === 'playlist').map((i) => i.playlist)).size]
  ]
  const shown = views.filter(([, n]) => n > 0)
  const view = shown.some(([v]) => v === kept.view) ? kept.view : (shown[0]?.[0] ?? 'albums')
  const inView = items.filter((i) => i.group === GROUP_OF[view])
  const visible = inView.filter((i) => !(kept.hideHave && have(review.lineOf(i.key)?.check)))

  const playlists = [...new Set(inView.map((i) => i.playlist ?? ''))]

  return (
    <>
      {review.summary.length > 0 && <p className="import-sum">{review.summary.join(' · ')}</p>}
      {review.progress}
      <div className="tabs" role="tablist" aria-label={t('tabs.label')}>
        {shown.map(([v, n]) => (
          <button key={v} type="button" role="tab" className="tab" aria-selected={v === view} onClick={() => setKept((k) => ({ ...k, view: v }))}>
            <Cursor />
            {t(`tabs.${v}`, { n })}
          </button>
        ))}
      </div>
      <div className="list-filters import-filters">
        <button type="button" className="btn sm" onClick={() => review.selectAll(inView)} disabled={!!sending}>
          {t('selectAll')}
        </button>
        <button type="button" className="btn sm" onClick={() => review.selectNone(inView)} disabled={!!sending}>
          {t('selectNone')}
        </button>
        <label>
          <input type="checkbox" checked={kept.hideHave} onChange={(e) => setKept((k) => ({ ...k, hideHave: e.target.checked }))} />
          {t('hideHave')}
        </label>
      </div>
      <div role="tabpanel">
        {visible.length === 0 ? (
          <p className="empty">{t('emptyTab')}</p>
        ) : view === 'playlists' ? (
          playlists.map((name) => {
            const rows = visible.filter((i) => (i.playlist ?? '') === name)
            return rows.length ? (
              <section key={name}>
                <h2 className="sec">{name}</h2>
                <ul className="list">{rows.map(row)}</ul>
              </section>
            ) : null
          })
        ) : (
          <ul className="list">{visible.map(row)}</ul>
        )}
      </div>
      {review.feedback}
      <footer className="import-foot">
        <button type="button" className="btn" onClick={back}>
          {t('back')}
        </button>
        <span className="mute">{t('selected', { n: ticked })}</span>
        <button type="button" className="btn pri" onClick={review.download} disabled={!ticked}>
          {t('download', { n: ticked })}
        </button>
      </footer>
    </>
  )
}
