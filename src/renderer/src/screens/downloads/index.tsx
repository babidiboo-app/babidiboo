// Downloads tab ("quest log"): one row per grab, live from the download events. Torrent, debrid
// and YouTube Music rows look identical; nothing here says how a file is fetched.
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { DownloadRow, DownloadState, ListCounts, ListSummary } from '@shared/types'
import { useNav } from '../../app/nav'
import { askLoginAgain } from '../../components/LoginWindow'
import { askTracksAgain } from '../../components/TracksWindow'
import { call, on } from '../../lib/babi'
import { useDownloadRows } from '../../lib/DownloadActivity'
import { isFinished } from '../../lib/downloadText'
import { reportError } from '../../lib/reportError'
import { DownloadItem, type RowActions } from './DownloadItem'

const STATUS_ORDER: readonly DownloadState[] = ['downloading', 'waiting', 'paused', 'done', 'failed']

/**
 * A row counts as it looks: one waiting on the broken-copy question or on a login is paused; one still settling its languages is
 * busy while the app works, paused while it waits for the person.
 */
function statusOf(row: DownloadRow): DownloadState {
  if (row.brokenCopy || row.loginAsked) return 'paused'
  const step = row.state === 'done' ? row.extraLanguages : null
  if (!step) return row.state
  return step.state === 'offer' ? 'paused' : 'downloading'
}

/** What a list line says, in this order: "61 added · 12 downloading · 4 need you · 3 not found". */
const LIST_PARTS: readonly (keyof ListCounts)[] = ['matching', 'sending', 'added', 'downloading', 'needsYou', 'noCopy', 'later', 'notAdded', 'notFound']

/** Nothing of the list was handed to Auto yet. */
const nothingSent = ({ counts: c }: ListSummary): boolean => c.sending + c.added + c.needsYou + c.noCopy + c.later + c.notAdded === 0

/**
 * A list still under way; a checked playlist or import whose songs wait to be downloaded; or one that sent
 * songs and left some the user can do something about.
 */
const worthShowing = (l: ListSummary): boolean => {
  if (!l.settled) return true
  if (nothingSent(l)) return l.kind !== 'song' && l.kind !== 'album' && l.counts.found > 0
  return l.counts.needsYou + l.counts.noCopy + l.counts.notAdded > 0
}

/** The parts a list line names, with their counts: "81 ready to download" before anything was sent. */
const listParts = (l: ListSummary): [string, number][] => [
  ...(l.settled && nothingSent(l) ? [['ready', l.counts.found] as [string, number]] : []),
  ...LIST_PARTS.map((p): [string, number] => [p, l.counts[p]])
]

/** Pasted links and imports main is still working through, each opening its list. */
function MusicLists() {
  const { t } = useTranslation('downloads')
  const nav = useNav()
  const [lists, setLists] = useState<ListSummary[]>([])
  useEffect(() => {
    let live = true
    const offChanged = on('lists.changed', (s) => setLists((all) => [s, ...all.filter((l) => l.id !== s.id)].sort((a, b) => b.createdAt - a.createdAt)))
    const offRemoved = on('lists.removed', (e) => setLists((all) => all.filter((l) => l.id !== e.id)))
    call('lists.all').then((all) => {
      // A change that came while asking is newer than the answer.
      if (live) setLists((now) => [...now, ...all.filter((l) => !now.some((n) => n.id === l.id))].sort((a, b) => b.createdAt - a.createdAt))
    }, reportError)
    return () => {
      live = false
      offChanged()
      offRemoved()
    }
  }, [])
  const shown = lists.filter(worthShowing)
  if (!shown.length) return null
  return (
    <section>
      <h2 className="sec">{t('lists.title')}</h2>
      <ul className="list" style={{ listStyle: 'none', padding: 0 }}>
        {shown.map((l) => (
          <li key={l.id} className="row">
            <button type="button" className="grow link" onClick={() => nav.tab(l.kind === 'file' ? 'import' : 'music', { list: l.id })}>
              {t('lists.line', {
                name: l.name,
                parts: listParts(l)
                  .filter(([, n]) => n > 0)
                  .map(([p, n]) => t(`lists.${p}`, { count: n }))
                  .join(' · ')
              })}
            </button>
            <button type="button" className="btn sm" onClick={() => void call('lists.remove', { id: l.id }).catch(reportError)}>
              {t('lists.forget')}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

function counts(rows: DownloadRow[]): Array<[DownloadState, number]> {
  return STATUS_ORDER.map((s): [DownloadState, number] => [s, rows.filter((r) => statusOf(r) === s).length]).filter(
    ([, n]) => n > 0
  )
}

export function Downloads() {
  const { t } = useTranslation('downloads')
  const { rows, loadFailed, forget } = useDownloadRows()
  const [problem, setProblem] = useState(false)

  const run = async (action: () => Promise<unknown>) => {
    setProblem(false)
    try {
      await action()
    } catch (error) {
      reportError(error, 'download action')
      setProblem(true)
    }
  }

  const actions: RowActions = {
    pause: (id) => void run(() => call('downloads.pause', { id })),
    resume: (id) => void run(() => call('downloads.resume', { id })),
    cancel: (id) => void run(() => call('downloads.cancel', { id })),
    retry: (id) => void run(() => call('downloads.retry', { id })),
    openFolder: (id) => void run(() => call('downloads.openFolder', { id })),
    clear: (id) =>
      void run(async () => {
        await call('downloads.clear', { id })
        forget([id])
      }),
    chooseLanguages: (id) =>
      void run(async () => {
        await call('downloads.askTracks', { id, later: false })
        askTracksAgain()
      }),
    answerCopy: (id, answer) => void run(() => call('downloads.answerCopy', { id, answer })),
    answerLogin: askLoginAgain
  }

  const list = rows ?? []
  const finished = list.filter(isFinished).map((r) => r.id)
  const status = useMemo(() => counts(list), [list])

  return (
    <div className="pad">
      <header className="ph">
        <div>
          <h1 className="title">{t('title')}</h1>
          <p>{t('sub')}</p>
        </div>
        <button
          type="button"
          className="btn sm"
          disabled={finished.length === 0}
          onClick={() =>
            void run(async () => {
              await call('downloads.clearFinished')
              forget(finished)
            })
          }
        >
          {t('clearFinished')}
        </button>
      </header>

      {status.length > 0 && (
        <p className="mute" aria-label={t('statusLabel')}>
          {status.map(([state, n]) => t(`count.${state}`, { n })).join(' · ')}
        </p>
      )}
      {(problem || loadFailed) && (
        <p role="alert" className="mute">
          {t('common:errors.generic')}
        </p>
      )}

      <MusicLists />
      {rows && list.length === 0 && !loadFailed && <p className="empty">{t('empty')}</p>}
      {list.length > 0 && (
        <ul className="list" style={{ listStyle: 'none', padding: 0 }}>
          {list.map((row) => (
            <DownloadItem key={row.id} row={row} actions={actions} />
          ))}
        </ul>
      )}
    </div>
  )
}
