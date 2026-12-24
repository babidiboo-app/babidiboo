import type { ReactNode } from 'react'
import { call } from '../../../lib/babi'
import { useReport } from '../report'

/** A help link. Main only opens hosts on its allowlist; a refusal is reported like any failed call. */
export function ExternalLink({ url, children, tip }: { url: string; children: ReactNode; tip?: string }) {
  const report = useReport()
  return (
    <button type="button" className="link" data-tip={tip} onClick={() => void call('app.openExternal', { url }).catch(report)}>
      {children}
    </button>
  )
}
