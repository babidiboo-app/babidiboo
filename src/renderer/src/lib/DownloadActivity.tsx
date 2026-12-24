// What the app knows about downloads, for every screen at once: the live rows (one subscription to
// the update events) and the buttons pressed whose answer has not come back yet. A Download button
// reads both to decide whether to be a button, a busy mark, or the live status of its item.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { answers, covers, targetKey } from '@shared/downloadTargets'
import type { DownloadRow, GrabTarget } from '@shared/types'
import { on } from './babi'
import { useDownloads, type DownloadsView } from './useDownloads'

/** What main says it is doing for a request waiting on several sites, once it says anything (see the grab.progress event). */
export interface GrabProgress {
  phase: 'searching' | 'waiting'
  /** Sites asked, and how many have answered, failed or been given up on. A site left out for a check is not counted. */
  total: number
  done: number
  /** Sites with no word yet, and sites left out until their check is passed. */
  searching: readonly string[]
  checks: readonly string[]
  /** Epoch ms when Auto stops waiting for the late sites and picks ('waiting' only). */
  pickAt: number | null
}

export type TargetActivity =
  | { kind: 'idle' }
  /** The button was pressed and main has not answered yet (it is still searching). `progress` is what main last said about it. */
  | { kind: 'pending'; progress: GrabProgress | null }
  /** Queued: this row is the one to show (the most active when several cover the target). */
  | { kind: 'live'; row: DownloadRow }
  /** The newest download of it failed: the buttons come back, with the reason beside them. */
  | { kind: 'failed'; row: DownloadRow }

interface Activity {
  downloads: DownloadsView
  pending: ReadonlyMap<string, GrabTarget>
  progress: ReadonlyMap<string, GrabProgress>
  /** Marks a target as being requested. False when it already is: the press must do nothing. */
  begin(target: GrabTarget): boolean
  /**
   * The request is over. After `queued`, the busy mark stays until the new row has reached this
   * screen (or a moment has passed), so the button never flashes back between the answer and the row.
   */
  end(target: GrabTarget, queued?: boolean): void
}

const HANDOVER_MS = 1500

const NONE: DownloadsView = { rows: null, loadFailed: false, forget: () => undefined }
const EMPTY: ReadonlyMap<string, GrabTarget> = new Map()
const NO_PROGRESS: ReadonlyMap<string, GrabProgress> = new Map()
const Context = createContext<Activity | null>(null)

export function DownloadActivityProvider({ children }: { children: ReactNode }) {
  const downloads = useDownloads()
  const [pending, setPending] = useState<ReadonlyMap<string, GrabTarget>>(EMPTY)
  const [progress, setProgress] = useState<ReadonlyMap<string, GrabProgress>>(NO_PROGRESS)
  // The state above lags a render; the ref makes a second click in the same tick see the first.
  const inFlight = useRef(new Set<string>())
  const rowsRef = useRef<readonly DownloadRow[] | null>(null)
  rowsRef.current = downloads.rows
  /** Targets whose answer was "queued": released when a row newer than `knew` covers them. */
  const handover = useRef(new Map<string, { target: GrabTarget; knew: Set<number>; timer: ReturnType<typeof setTimeout> }>())
  const knew = useRef(new Map<string, Set<number>>())

  const forgetProgress = useCallback((key: string) => {
    setProgress((m) => {
      if (!m.has(key)) return m
      const next = new Map(m)
      next.delete(key)
      return next
    })
  }, [])

  const drop = useCallback(
    (key: string) => {
      inFlight.current.delete(key)
      knew.current.delete(key)
      const waiting = handover.current.get(key)
      if (waiting) clearTimeout(waiting.timer)
      handover.current.delete(key)
      forgetProgress(key)
      setPending((m) => {
        if (!m.has(key)) return m
        const next = new Map(m)
        next.delete(key)
        return next
      })
    },
    [forgetProgress]
  )

  const begin = useCallback((target: GrabTarget) => {
    const key = targetKey(target)
    if (inFlight.current.has(key)) return false
    inFlight.current.add(key)
    knew.current.set(key, new Set((rowsRef.current ?? []).filter((r) => answers(r, target)).map((r) => r.id)))
    setPending((m) => new Map(m).set(key, target))
    return true
  }, [])

  const end = useCallback(
    (target: GrabTarget, queued = false) => {
      const key = targetKey(target)
      const before = knew.current.get(key) ?? new Set<number>()
      if (!queued || (rowsRef.current ?? []).some((r) => answers(r, target) && !before.has(r.id))) return drop(key)
      handover.current.set(key, { target, knew: before, timer: setTimeout(() => drop(key), HANDOVER_MS) })
    },
    [drop]
  )

  useEffect(() => {
    for (const [key, h] of handover.current) {
      if ((downloads.rows ?? []).some((r) => answers(r, h.target) && !h.knew.has(r.id))) drop(key)
    }
  }, [downloads.rows, drop])

  useEffect(() => {
    const waiting = handover.current
    return () => waiting.forEach((h) => clearTimeout(h.timer))
  }, [])

  useEffect(
    () =>
      on('grab.progress', ({ target, phase, ...rest }) => {
        const key = targetKey(target)
        if (phase === 'over') return forgetProgress(key)
        setProgress((m) => new Map(m).set(key, { phase, ...rest }))
      }),
    [forgetProgress]
  )

  const value = useMemo(() => ({ downloads, pending, progress, begin, end }), [downloads, pending, progress, begin, end])
  return <Context.Provider value={value}>{children}</Context.Provider>
}

const RANK: Partial<Record<DownloadRow['state'], number>> = { downloading: 0, waiting: 1, paused: 2 }

/**
 * The number beside Downloads in the menu: rows the app is working on or about to (waiting in line, and
 * every stage of downloading up to moving to the library). Paused rows wait for the person, so they are
 * not counted, nor is a row waiting on the broken-copy question or on a login; nor are done and failed ones.
 */
export function activeCount(rows: readonly DownloadRow[] | null): number {
  return (rows ?? []).filter((r) => (r.state === 'downloading' || r.state === 'waiting') && !r.brokenCopy && !r.loginAsked).length
}

/** Pure: what a button for `target` should show given the rows and the requests in flight. */
export function activityOf(
  target: GrabTarget,
  rows: readonly DownloadRow[] | null,
  pending: ReadonlyMap<string, GrabTarget>,
  progress: ReadonlyMap<string, GrabProgress> = NO_PROGRESS
): TargetActivity {
  for (const [key, asked] of pending) if (covers(asked, target)) return { kind: 'pending', progress: progress.get(key) ?? null }
  const mine = (rows ?? []).filter((r) => answers(r, target))
  const live = mine.filter((r) => RANK[r.state] !== undefined).sort((a, b) => RANK[a.state]! - RANK[b.state]! || a.id - b.id)[0]
  if (live) return { kind: 'live', row: live }
  // Done is not shown here: the Downloaded mark says it. Only a newest-is-failed download is. A done row still
  // settling its languages counts as done too: its files are in place and play; the Downloads tab shows the step.
  const newest = mine.reduce<DownloadRow | null>((n, r) => (n === null || r.id > n.id ? r : n), null)
  return newest?.state === 'failed' ? { kind: 'failed', row: newest } : { kind: 'idle' }
}

export function useDownloadActivity(): Activity {
  return useContext(Context) ?? { downloads: NONE, pending: EMPTY, progress: NO_PROGRESS, begin: () => true, end: () => undefined }
}

/** The rows of the Downloads tab (null until loaded). */
export function useDownloadRows(): DownloadsView {
  return useDownloadActivity().downloads
}

export function useTargetActivity(target: GrabTarget): TargetActivity {
  const { downloads, pending, progress } = useDownloadActivity()
  return useMemo(() => activityOf(target, downloads.rows, pending, progress), [target, downloads.rows, pending, progress])
}
