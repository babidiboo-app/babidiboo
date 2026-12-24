import { useEffect, useState } from 'react'
import type { DownloadRow } from '@shared/types'
import { call, on } from './babi'
import { reportError } from './reportError'

export interface DownloadsView {
  /** null while the first list is loading. */
  rows: DownloadRow[] | null
  loadFailed: boolean
  /** Drop rows locally once main confirmed it removed them (events would do the same). */
  forget(ids: number[]): void
}

function upsert(rows: DownloadRow[], row: DownloadRow): DownloadRow[] {
  const i = rows.findIndex((r) => r.id === row.id)
  if (i < 0) return [...rows, row]
  const next = rows.slice()
  next[i] = row
  return next
}

/**
 * The live list: subscribes to the update events first, then loads the list; an event that
 * arrives while the list is loading is newer than the list and wins over it.
 */
export function useDownloads(): DownloadsView {
  const [rows, setRows] = useState<DownloadRow[] | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    let loaded = false
    const early = new Map<number, DownloadRow>()
    const gone = new Set<number>()

    const offUpdated = on('downloads.updated', (row) => {
      if (loaded) setRows((rs) => upsert(rs ?? [], row))
      else {
        gone.delete(row.id)
        early.set(row.id, row)
      }
    })
    const offRemoved = on('downloads.removed', ({ id }) => {
      if (loaded) setRows((rs) => (rs ?? []).filter((r) => r.id !== id))
      else {
        early.delete(id)
        gone.add(id)
      }
    })

    let cancelled = false
    call('downloads.list').then(
      (list) => {
        if (cancelled) return
        loaded = true
        const merged = list.filter((r) => !gone.has(r.id)).map((r) => early.get(r.id) ?? r)
        const listed = new Set(list.map((r) => r.id))
        for (const row of early.values()) if (!listed.has(row.id)) merged.push(row)
        setRows(merged)
      },
      (error: unknown) => {
        reportError(error, 'downloads.list')
        if (!cancelled) setLoadFailed(true)
      }
    )

    return () => {
      cancelled = true
      offUpdated()
      offRemoved()
    }
  }, [])

  return {
    rows,
    loadFailed,
    forget: (ids) => setRows((rs) => rs && rs.filter((r) => !ids.includes(r.id)))
  }
}
