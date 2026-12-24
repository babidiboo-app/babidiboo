// How a music list's lines read, the same way in main (the job that runs the list) and on screen.
import type { ImportItem, ListCheck, ListCounts, ListFound, ListLine, ListSummary, MusicList } from './types'

export const isFound = (c: ListCheck | undefined): c is ListFound => c?.status === 'found' || c?.status === 'close' || c?.status === 'ytm'
export const have = (c: ListCheck | undefined): boolean => isFound(c) && c.mark === 'downloaded'
/** Only a line that was found, and that is not on disk already, can go to Auto. */
export const canTick = (c: ListCheck | undefined): c is ListFound => isFound(c) && c.mark !== 'downloaded'
export const pending = (c: ListCheck | undefined): boolean => !c || c.status === 'waiting' || c.status === 'matching'
/** A line the next Download sends: ticked, found, and not sent yet (or its add failed). */
export const canSend = (line: ListLine | undefined): boolean =>
  !!line && line.ticked && canTick(line.check) && (line.outcome === null || line.outcome === 'failed')
/** Some of the line's downloads are still going (one may have failed already). */
const downloading = (line: ListLine): boolean =>
  (line.outcome === 'added' || line.outcome === 'downloadFailed') && line.downloads.some((d) => d.state === 'going')

/** The first item of each key, in the service's order. */
export function unique(items: readonly ImportItem[]): ImportItem[] {
  const seen = new Set<string>()
  return items.filter((i) => !seen.has(i.key) && seen.add(i.key))
}

/** A line is settled when nothing is being done for it: not being matched, sent, or downloaded. "Later" counts as settled. */
export function lineSettled(line: ListLine): boolean {
  if (pending(line.check)) return false
  if (line.outcome === 'queued' || line.outcome === 'sending') return false
  return !downloading(line)
}

export function countLines(list: Pick<MusicList, 'lines'>): ListCounts {
  const c: ListCounts = {
    total: 0,
    matching: 0,
    busy: 0,
    found: 0,
    close: 0,
    ytm: 0,
    notFound: 0,
    have: 0,
    failed: 0,
    sending: 0,
    added: 0,
    downloading: 0,
    needsYou: 0,
    noCopy: 0,
    later: 0,
    notAdded: 0
  }
  for (const line of Object.values(list.lines)) {
    c.total++
    const check = line.check
    if (pending(check)) {
      if (line.busySince !== null) c.busy++
      else c.matching++
    } else if (check.status === 'failed') c.failed++
    else if (check.status === 'notFound') c.notFound++
    else if (have(check)) c.have++
    else {
      c.found++
      if (check.status === 'close') c.close++
      if (check.status === 'ytm') c.ytm++
    }
    switch (line.outcome) {
      case 'queued':
      case 'sending':
        c.sending++
        break
      case 'added':
        c.added++
        break
      case 'needsYou':
        c.needsYou++
        break
      case 'noCopy':
        c.noCopy++
        break
      case 'later':
        c.later++
        break
      case 'failed':
      case 'downloadFailed':
        c.notAdded++
        break
      case null:
        break
    }
    if (downloading(line)) c.downloading++
  }
  return c
}

export function summarize(list: MusicList): ListSummary {
  const { id, kind, source, name, createdAt } = list
  return { id, kind, source, name, createdAt, counts: countLines(list), settled: Object.values(list.lines).every(lineSettled) }
}
