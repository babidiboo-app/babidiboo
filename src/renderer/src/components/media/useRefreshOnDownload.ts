import { useEffect, useRef } from 'react'
import { on } from '../../lib/babi'

/** Calls `reload` whenever a download finishes, so Downloaded marks on screen catch up. */
export function useRefreshOnDownload(reload: () => void): void {
  const latest = useRef(reload)
  latest.current = reload
  useEffect(() => on('downloads.updated', (row) => row.state === 'done' && latest.current()), [])
}
