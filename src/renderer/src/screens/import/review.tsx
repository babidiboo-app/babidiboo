// The checklist shared by "Import from another service" and a link pasted in the Music search box. Main owns
// the list (lists.*): it matches each line to the catalog, sends the ticked ones to Auto and follows their
// downloads, whatever screen is open. This shows where each line stands and passes the user's choices on.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { isAppError } from '@shared/errors'
import { canSend, canTick, countLines, have, isFound, pending, unique } from '@shared/musicLists'
import type { ImportItem, ImportSource, LinkSource, ListAnswer, ListLine, MusicList } from '@shared/types'
import { useNav, type Screen } from '../../app/nav'
import { BusyMark } from '../../components/BusyMark'
import { call, on } from '../../lib/babi'
import { reportError } from '../../lib/reportError'
import { Cover, Cursor } from '../music/parts'
import './import.css'

/** How the service named a line when the catalog's name differs (import namespace). */
const SAID: Record<ImportSource | LinkSource, string> = {
  spotify: 'saidSpotify',
  deezer: 'saidDeezer',
  youtubeMusic: 'saidYoutubeMusic',
  amazon: 'saidAmazon',
  csv: 'saidCsv'
}

const STATUS_CLASS: Record<string, string> = { found: 'ok', close: 'fz', ytm: 'fz', notFound: 'no', have: 'have', failed: 'no' }

/** Sent with a line once it was ticked and sent: "Added", "Needs you"… */
function outcomeText(line: ListLine): string {
  if (line.outcome !== 'added') return `outcome.${line.outcome}`
  if (line.downloads.some((d) => d.state === 'going')) return 'outcome.downloading'
  return line.downloads.length > 0 ? 'outcome.downloaded' : 'outcome.added'
}

interface ReviewOptions {
  /** The screen an opened song or album page goes back to. */
  from: Screen
  /** A not-found line offers to search by hand for it. */
  searchByHand: (item: ImportItem) => void
}

/** The list `listId` as main has it, kept up to date from its events; `gone` once main forgot it. */
function useList(listId: number | null) {
  const [list, setList] = useState<MusicList | null>(null)
  const [gone, setGone] = useState(false)
  useEffect(() => {
    setList(null)
    setGone(false)
    if (listId === null) return
    let live = true
    // Changes sent before the list was read are already in it: only later ones are laid over it.
    const offLines = on('lists.lines', (e) => {
      if (e.id === listId) setList((l) => l && { ...l, lines: { ...l.lines, ...e.lines } })
    })
    const offRemoved = on('lists.removed', (e) => {
      if (e.id !== listId) return
      setList(null)
      setGone(true)
    })
    call('lists.get', { id: listId }).then(
      (l) => live && setList(l),
      (e: unknown) => {
        if (!live) return
        if (!isAppError(e) || e.code !== 'NOT_FOUND') reportError(e)
        setGone(true)
      }
    )
    return () => {
      live = false
      offLines()
      offRemoved()
    }
  }, [listId])
  return { list, gone }
}

export function useListReview(listId: number | null, { from, searchByHand }: ReviewOptions) {
  const { t } = useTranslation('import')
  const { t: tc } = useTranslation()
  const nav = useNav()
  const { list, gone } = useList(listId)
  const all = useMemo(() => (list ? unique(list.items) : []), [list?.items])
  const counts = useMemo(() => (list ? countLines(list) : null), [list?.lines])
  const lineOf = (key: string): ListLine | undefined => list?.lines[key]

  /** Passes a choice on to main; the list on screen changes when main says so. */
  const send = (act: () => Promise<unknown>) => void act().catch(reportError)
  const id = listId ?? 0

  const summary = counts
    ? [
        counts.found
          ? t('sum.found', { count: counts.found }) +
            (counts.close ? ` (${t('sum.close', { count: counts.close })})` : '') +
            (counts.ytm ? ` (${t('sum.ytm', { count: counts.ytm })})` : '')
          : '',
        counts.notFound ? t('sum.notFound', { count: counts.notFound }) : '',
        counts.have ? t('sum.have', { count: counts.have }) : '',
        counts.failed ? t('sum.failed', { count: counts.failed }) : ''
      ].filter(Boolean)
    : []
  const ticked = all.filter((i) => canSend(lineOf(i.key))).length
  /** Lines being added to Downloads now. */
  const sending = counts ? counts.sending : 0

  /** Ticks every found line of these that was not sent yet. */
  const selectAll = (of: ImportItem[]) => {
    const keys = of.filter((i) => {
      const l = lineOf(i.key)
      return l && canTick(l.check) && l.outcome === null && !l.ticked
    })
    if (keys.length) send(() => call('lists.tick', { id, keys: keys.map((i) => i.key), on: true }))
  }
  const selectNone = (of: ImportItem[]) => {
    const keys = of.filter((i) => lineOf(i.key)?.ticked && lineOf(i.key)?.outcome === null)
    if (keys.length) send(() => call('lists.tick', { id, keys: keys.map((i) => i.key), on: false }))
  }
  const download = () => send(() => call('lists.download', { id }))
  const retry = (key: string) => send(() => call('lists.retry', { id, key }))
  const answer = (key: string, reply: ListAnswer) => send(() => call('lists.answer', { id, key, ...reply }))

  const open = (line: ListLine | undefined) => {
    const c = line?.check
    if (!isFound(c) || c.status === 'ytm') return
    if (c.target.kind === 'song') nav.go('song', { id: c.target.recordingId, from })
    else nav.go('album', { id: c.albumId, from })
  }

  /** Auto's question for a line, asked in the line: the same answers as on an album or song page. */
  const question = (key: string, ask: ListLine['ask']): ReactNode => {
    const skip = (
      <button type="button" className="link" onClick={() => answer(key, { skip: true })}>
        {t('ask.skip')}
      </button>
    )
    if (ask?.status === 'needsChoice' && ask.prompt.kind === 'again')
      return (
        <>
          <span className="mute">{tc('grab.again')}</span>
          <button type="button" className="link" onClick={() => answer(key, { choice: 'again' })}>
            {tc('grab.againYes')}
          </button>
          {skip}
        </>
      )
    if (ask?.status === 'needsChoice' && ask.prompt.kind === 'partly')
      return (
        <>
          <span className="mute">{tc('grab.partlyText', { have: ask.prompt.have, total: ask.prompt.total, unit: tc(`grab.units.${ask.prompt.unit}`) })}</span>
          <button type="button" className="link" onClick={() => answer(key, { choice: 'missing' })}>
            {tc('grab.missing', { count: ask.prompt.total - ask.prompt.have })}
          </button>
          <button type="button" className="link" onClick={() => answer(key, { choice: 'all' })}>
            {tc('grab.all', { count: ask.prompt.total })}
          </button>
          {skip}
        </>
      )
    if (ask?.status === 'needsVpnConfirm')
      return (
        <>
          <span className="mute">{tc('vpn.title')}</span>
          <button type="button" className="link" onClick={() => answer(key, { vpnAccepted: true })}>
            {t('ask.goOn')}
          </button>
          {skip}
        </>
      )
    if (ask?.status === 'needsConfirm' && ask.unsure.guessedMusic)
      return (
        <>
          <span className="mute">{tc('grab.musicUnsure.format', { format: tc(`grab.musicUnsure.formats.${ask.unsure.guessedMusic}`) })}</span>
          <button type="button" className="link" onClick={() => answer(key, { format: 'best' })}>
            {tc('grab.musicUnsure.take')}
          </button>
          {skip}
        </>
      )
    return skip
  }

  const actions = (item: ImportItem, line: ListLine | undefined): ReactNode => {
    const c = line?.check
    const found = isFound(c) ? c : null
    const outcome = line?.outcome ?? null
    if (!line) return null
    if (outcome === null) {
      if (found)
        return found.status === 'ytm' ? null : (
          <button type="button" className="link" onClick={() => open(line)}>
            {t('seeMatch')}
          </button>
        )
      if (c?.status === 'notFound')
        return (
          <button type="button" className="link" onClick={() => searchByHand(item)}>
            {t('searchByHand')}
          </button>
        )
      if (c?.status === 'failed')
        return (
          <button type="button" className="link" onClick={() => retry(item.key)}>
            {t('retry')}
          </button>
        )
      return null
    }
    const text = (
      <span className={`st ${outcome === 'added' ? 'ok' : outcome === 'queued' || outcome === 'sending' || outcome === 'later' ? '' : 'no'}`}>
        {t(outcomeText(line))}
      </span>
    )
    if (outcome === 'needsYou')
      return (
        <>
          {text}
          {question(item.key, line.ask)}
        </>
      )
    if (outcome === 'failed' || outcome === 'downloadFailed')
      return (
        <>
          {text}
          <button type="button" className="link" onClick={() => retry(item.key)}>
            {t('retry')}
          </button>
        </>
      )
    if (outcome === 'noCopy')
      return (
        <>
          {text}
          {found && found.target.kind !== 'ytmSong' ? (
            <button
              type="button"
              className="link"
              onClick={() => nav.go('interactive', { target: JSON.stringify(found.target), title: found.title, from })}
            >
              {t('choose')}
            </button>
          ) : null}
          <button type="button" className="link" onClick={() => send(() => call('lists.later', { id, key: item.key }))}>
            {t('later')}
          </button>
        </>
      )
    return text
  }

  const row = (item: ImportItem): ReactNode => {
    const line = lineOf(item.key)
    const c = line?.check
    const found = isFound(c) ? c : null
    const status = line?.busySince != null && pending(c) ? 'busy' : have(c) ? 'have' : (c?.status ?? 'waiting')
    const name = found ? found.title : item.title
    // A catalog line has pages; a YouTube Music one does not.
    const page = found && found.status !== 'ytm' ? found : null
    // A found line opens its song or album from its name and cover, and its artist and album from the line below.
    const sub = page ? (
        <div className="sub links">
          {page.artistId ? (
            <button type="button" onClick={() => nav.go('artist', { id: page.artistId, from })}>
              {page.artist}
            </button>
          ) : (
            page.artist
          )}
          {page.album ? (
            <>
              {' · '}
              <button type="button" onClick={() => nav.go('album', { id: page.albumId, from })}>
                {page.album}
              </button>
            </>
          ) : null}
        </div>
      ) : (
        <div className="sub">{[found?.artist ?? item.artist, found ? found.album : item.album].filter(Boolean).join(' · ')}</div>
      )
    return (
      <li key={`${item.group}|${item.playlist ?? ''}|${item.key}`} className="row">
        <Cursor />
        <input
          type="checkbox"
          aria-label={t('tick', { title: name })}
          checked={!!line?.ticked && canTick(c)}
          disabled={!canTick(c) || (line?.outcome != null && line.outcome !== 'failed')}
          onChange={(e) => send(() => call('lists.tick', { id, keys: [item.key], on: e.target.checked }))}
        />
        {page ? (
          <button type="button" className="pic" tabIndex={-1} aria-hidden="true" onClick={() => open(line)}>
            <Cover src={page.coverUrl} size={44} />
          </button>
        ) : (
          <Cover src={null} size={44} />
        )}
        <div className="grow">
          <div className="nm">
            {page ? (
              <button type="button" onClick={() => open(line)}>
                {name}
              </button>
            ) : (
              name
            )}
          </div>
          {sub}
          {found?.status === 'close' && list ? <div className="sub">{t(SAID[list.source], { title: item.title, artist: item.artist })}</div> : null}
        </div>
        <span className={`st ${STATUS_CLASS[status] ?? ''}`}>{t(`status.${status}`)}</span>
        <div className="acts">{actions(item, line)}</div>
      </li>
    )
  }

  /** "Finding 3 of 20 in the music catalog…" while lines are left, and a word when the catalog is busy. */
  const left = counts ? counts.matching + counts.busy : 0
  const progress = counts ? (
    <>
      {left > 0 ? (
        <p className="note pending" role="status">
          <BusyMark />
          <span>{t('matching', { n: counts.total - left + 1, total: counts.total })}</span>
        </p>
      ) : null}
      {counts.busy > 0 ? <p className="note">{t('busy', { count: counts.busy })}</p> : null}
    </>
  ) : null

  /** Where the sent lines stand, with the ways to try again what did not work. */
  const sent = counts
    ? [
        counts.sending ? t('sent.sending', { count: counts.sending }) : '',
        counts.added ? t('sent.added', { count: counts.added }) : '',
        counts.downloading ? t('sent.downloading', { count: counts.downloading }) : '',
        counts.needsYou ? t('sent.needsYou', { count: counts.needsYou }) : '',
        counts.noCopy ? t('sent.noCopy', { count: counts.noCopy }) : '',
        counts.later ? t('sent.later', { count: counts.later }) : '',
        counts.notAdded ? t('sent.notAdded', { count: counts.notAdded }) : ''
      ].filter(Boolean)
    : []
  const failedAny = counts ? counts.failed + counts.notAdded : 0
  const unfinished = counts ? failedAny + counts.notFound + counts.noCopy + counts.later : 0
  const feedback = (
    <>
      {sent.length > 0 && (
        <p className={`note${counts?.sending ? ' pending' : ' tip'}`} role="status">
          {counts?.sending ? <BusyMark /> : null}
          <span>{sent.join(' · ')}</span>{' '}
          {counts?.added ? (
            <button type="button" className="btn sm" onClick={() => nav.tab('downloads')}>
              {t('seeDownloads')}
            </button>
          ) : null}
        </p>
      )}
      {unfinished > 0 && (
        <p className="list-filters">
          {failedAny > 0 && (
            <button type="button" className="btn sm" onClick={() => send(() => call('lists.retryAll', { id, failedOnly: true }))}>
              {t('retryFailed')}
            </button>
          )}
          <button type="button" className="btn sm" onClick={() => send(() => call('lists.retryAll', { id }))}>
            {t('retryAll')}
          </button>
        </p>
      )}
    </>
  )

  return { list, gone, all, lineOf, ticked, sending, summary, progress, feedback, row, retry, selectAll, selectNone, download }
}
