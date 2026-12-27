// The message bar (#dialog) and, when it is hidden, corner notes (#stamps). Shows only real
// events pushed by main (notes.push), what a closed screen had left to say (localNotes), and the
// bar's own on/off notices.
import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { Note } from '@shared/types'
import { call, on } from '../lib/babi'
import { onLocalNote, type LocalNote, type WordedNote } from '../lib/localNotes'
import { useNav } from '../app/nav'

const MAX_STAMPS = 3
const STAMP_MS = 6000
const STAMP_WITH_ACTION_MS = 9000

/** A question: it waits for its answer (or the ×) and never leaves by itself. */
const isQuestion = (note: LocalNote | null): note is WordedNote => !!note && 'stay' in note && note.stay

/** At most MAX_STAMPS, dropping the oldest sentence first: a question is never pushed out. */
function trim(list: LocalNote[]): LocalNote[] {
  const out = [...list]
  while (out.length > MAX_STAMPS) {
    const oldest = out.findIndex((n) => !isQuestion(n))
    if (oldest < 0) break
    out.splice(oldest, 1)
  }
  return out
}

interface Props {
  visible: boolean
  onHide(): void
}

export function MessageBar({ visible, onHide }: Props) {
  const { t } = useTranslation()
  const nav = useNav()
  const [latest, setLatestState] = useState<LocalNote | null>(null)
  const latestNow = useRef<LocalNote | null>(null)
  const [stamps, setStamps] = useState<LocalNote[]>([])
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  // stamps the reader is pointing at: their timer waits until the pointer leaves
  const held = useRef(new Set<string>())
  const wasVisible = useRef(visible)

  const unstamp = (id: string) => {
    clearTimeout(timers.current.get(id))
    timers.current.delete(id)
    held.current.delete(id)
    setStamps((s) => s.filter((n) => n.id !== id))
  }
  // A stamp often appears right under a resting pointer (the Hide button sits in the same
  // corner), and Chromium then reports a mouseenter. Only a pointer that actually moves over
  // the stamp holds it, so a note never stays up just because the mouse was already there.
  const hold = (id: string, e: MouseEvent) => {
    if (held.current.has(id) || (e.movementX === 0 && e.movementY === 0)) return
    held.current.add(id)
    clearTimeout(timers.current.get(id))
  }
  const release = (note: LocalNote) => {
    if (held.current.delete(note.id)) arm(note)
  }
  const arm = (note: LocalNote) => {
    clearTimeout(timers.current.get(note.id))
    // A question waits for its answer (or the ×): it never leaves by itself.
    if ('stay' in note && note.stay) return
    const acts = 'actions' in note ? note.actions.length > 0 : !!note.action
    timers.current.set(note.id, setTimeout(() => unstamp(note.id), acts ? STAMP_WITH_ACTION_MS : STAMP_MS))
  }
  const stamp = (note: LocalNote) => {
    // The same sentence said again takes the place of the earlier one.
    setStamps((s) => trim([...s.filter((n) => n.id !== note.id), note]))
    arm(note)
  }
  // The bar says one thing at a time. A question it was showing, still unanswered, moves to the
  // corner when something else takes its place (or the bar hides), so it can still be answered.
  const setLatest = (note: LocalNote | null) => {
    if (latestNow.current !== note && isQuestion(latestNow.current)) stamp(latestNow.current)
    latestNow.current = note
    setLatestState(note)
  }
  const answerLatest = () => {
    latestNow.current = null
    setLatestState(null)
  }

  useEffect(() => {
    const show = (note: LocalNote) => (visible ? setLatest(note) : stamp(note))
    const offMain = on('notes.push', show)
    const offLocal = onLocalNote(show)
    return () => {
      offMain()
      offLocal()
    }
  }, [visible])

  useEffect(() => {
    if (wasVisible.current === visible) return
    wasVisible.current = visible
    if (visible) {
      // The corner's sentences go; its questions stay until answered.
      for (const id of timers.current.keys()) unstamp(id)
      setLatest({ id: 'bar-shown', level: 'info', key: 'common:bar.shown' })
    } else {
      setLatest(null)
      stamp({ id: `bar-hidden-${Date.now()}`, level: 'info', key: 'common:bar.hidden' })
    }
  }, [visible])

  useEffect(() => {
    document.body.classList.toggle('nobar', !visible)
    const all = timers.current
    return () => {
      for (const timer of all.values()) clearTimeout(timer)
    }
  }, [visible])

  // 'update': restart into the downloaded update; if it does not install (or a download is running), Settings › Version and updates says why.
  // A worded note's own buttons (an Auto answer whose screen was closed): pressing one answers the note, so it goes.
  const actionButton = (note: LocalNote, answered: () => void) =>
    'actions' in note ? (
      note.actions.length > 0 ? (
        <span className="ask">
          {note.actions.map((a, i) => (
            <button key={i} className={a.primary ? 'btn sm pri' : 'btn sm'} onClick={() => (answered(), a.run())}>
              {a.label}
            </button>
          ))}
        </span>
      ) : null
    ) : note.action === 'update' ? (
      <span className="ask">
        <button className="btn sm pri" onClick={() => void call('updates.install').catch(() => nav.tab('settings', { section: 'updates' }))}>
          {t('bar.restartToUpdate')}
        </button>
      </span>
    ) : note.action === 'list' ? (
      <span className="ask">
        <button
          className="btn sm pri"
          onClick={() => nav.tab(note.params?.screen === 'import' ? 'import' : 'music', { list: Number(note.params?.list) })}
        >
          {t('bar.openList')}
        </button>
      </span>
    ) : note.action ? (
      <span className="ask">
        <button className="btn sm pri" onClick={() => nav.tab(note.action === 'downloads' ? 'downloads' : 'settings')}>
          {t(note.action === 'downloads' ? 'bar.seeDownloads' : 'bar.openSettings')}
        </button>
      </span>
    ) : null
  const textOf = (note: LocalNote) => ('text' in note ? note.text : t(note.key, note.params ?? {}))

  return (
    <>
      <section id="dialog" className="win" role="status" aria-live="polite" hidden={!visible}>
        <div className="who title">{t('bar.who')}</div>
        <div id="say">
          {latest ? textOf(latest) : null}
          {latest ? actionButton(latest, answerLatest) : null}
        </div>
        <div className="keys">
          {t('bar.keysMove')}
          <br />
          {t('bar.keysChoose')}
        </div>
        <button className="btn sm barhide" aria-label={t('bar.hideLabel')} onClick={onHide}>
          {t('bar.hide')}
        </button>
      </section>
      <div id="stamps" role="status" aria-live="polite">
        {stamps.map((note) => {
          const text = textOf(note)
          return (
            <div key={note.id} className="stampn win" onMouseMove={(e) => hold(note.id, e)} onMouseLeave={() => release(note)}>
              <p title={text}>{text}</p>
              {actionButton(note, () => unstamp(note.id))}
              <button className="x" aria-label={t('bar.close')} onClick={() => unstamp(note.id)}>
                {'\u00d7'}
              </button>
            </div>
          )
        })}
      </div>
    </>
  )
}
