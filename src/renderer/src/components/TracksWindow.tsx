// Opens "Keep which languages?" on any screen as soon as a finished film or episode has languages beyond the ones
// its download asked for, or tracks without a clear name (SPEC › Keeping only some languages): one row at a time,
// oldest first, one file at a time (a season's files with the same tracks share one answer). The answer goes to
// main and the window closes at once; the row shows the work, and the next question opens when there is one.
// "Ask me later" puts the question aside: main clears that after 30 minutes (and at every start), and the window
// comes back by itself. Nothing is ever decided without the person.
import { useEffect, useState } from 'react'
import type { TrackChoice } from '@shared/types'
import { call } from '../lib/babi'
import { useDownloadRows } from '../lib/DownloadActivity'
import { reportError } from '../lib/reportError'
import { TrackPicker } from '../screens/downloads/TrackPicker'

/** The windows on screen, told to ask main again (see `askTracksAgain`). */
const askers = new Set<() => void>()

/**
 * "Choose languages" on a row: ask main for the question again even when the row did not change, so a question that
 * could not be fetched earlier is not stuck until the next start.
 */
export function askTracksAgain(): void {
  for (const ask of askers) ask()
}

/** `hold`: the daily-limit window is open; the question waits until it closes. */
export function TracksWindow({ hold = false }: { hold?: boolean }) {
  const { rows } = useDownloadRows()
  /** Rows whose answer main is still working on: not asked again until it is settled. */
  const [answered, setAnswered] = useState<ReadonlySet<number>>(new Set())
  /** Bumped by `askTracksAgain`: fetches the question again. */
  const [attempt, setAttempt] = useState(0)
  const [choice, setChoice] = useState<TrackChoice | null>(null)
  const asking = (rows ?? [])
    // A question put aside ("Ask me later") carries the time it comes back; main clears it then.
    .filter((r) => r.state === 'done' && r.extraLanguages?.state === 'offer' && r.extraLanguages.askAt === null && !answered.has(r.id))
    .sort((a, b) => (a.finishedAt ?? '').localeCompare(b.finishedAt ?? ''))[0]
  const askingId = asking?.id ?? null

  useEffect(() => {
    const ask = () => setAttempt((n) => n + 1)
    askers.add(ask)
    return () => void askers.delete(ask)
  }, [])

  useEffect(() => {
    if (askingId === null || choice?.downloadId === askingId) return
    let cancelled = false
    call('downloads.tracks', { id: askingId }).then((next) => !cancelled && setChoice(next), reportError)
    return () => {
      cancelled = true
    }
  }, [askingId, choice?.downloadId, attempt])

  if (hold || !choice || choice.downloadId !== askingId) return null

  const answer = (work: () => Promise<unknown>) => {
    const id = choice.downloadId
    setChoice(null)
    setAnswered((now) => new Set([...now, id]))
    void work()
      .catch(reportError)
      .finally(() =>
        setAnswered((now) => {
          const next = new Set(now)
          next.delete(id)
          return next
        })
      )
  }

  return (
    <TrackPicker
      key={`${choice.downloadId}:${choice.itemId}`}
      choice={choice}
      onKeep={(keep, sameForOthers) => answer(() => call('downloads.keepTracks', { id: choice.downloadId, itemId: choice.itemId, keep, sameForOthers }))}
      onKeepAll={(sameForOthers) => answer(() => call('downloads.keepAllTracks', { id: choice.downloadId, itemId: choice.itemId, sameForOthers }))}
      onLater={() => answer(() => call('downloads.askTracks', { id: choice.downloadId, later: true }))}
    />
  )
}
