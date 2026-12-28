import { useEffect, useState } from 'react'
import type { IndexerAccount, RecommendedSites, TrackerInfo } from '@shared/types'
import { call, on } from '../../../lib/babi'
import { useReport } from '../report'

export interface SitesData {
  /** null until the first answer. */
  recommended: RecommendedSites | null
  accounts: IndexerAccount[]
  /** A saved account replaces the one for the same site; a removed id leaves the list. */
  accountSaved(account: IndexerAccount): void
  accountRemoved(id: number): void
}

export function useSites(): SitesData {
  const report = useReport()
  const [recommended, setRecommended] = useState<RecommendedSites | null>(null)
  const [accounts, setAccounts] = useState<IndexerAccount[]>([])
  const accountSaved = (account: IndexerAccount) =>
    setAccounts((all) => [...all.filter((a) => a.id !== account.id && a.definitionId !== account.definitionId), account])

  useEffect(() => {
    let live = true
    // The sign-up window saves an account from main.
    const off = on('indexers.accountSaved', accountSaved)
    call('indexers.recommended').then((r) => live && setRecommended(r), report)
    call('indexers.accounts').then((a) => live && setAccounts(a), report)
    return () => {
      live = false
      off()
    }
    // report only changes identity with the owner's render; one load per mount is the point
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return {
    recommended,
    accounts,
    accountSaved,
    accountRemoved: (id) => setAccounts((all) => all.filter((a) => a.id !== id))
  }
}

/**
 * Which site card is open (one at a time across languages and contents: `lang:<code>` or `content:<kind>`),
 * and which trackers are ticked with their details not yet checked.
 */
export interface TrackerPicks {
  open: string | null
  setOpen(card: string | null): void
  asking: string[]
  setAsking(trackerId: string, on: boolean): void
}

export function useTrackerPicks(): TrackerPicks {
  const [open, setOpen] = useState<string | null>(null)
  const [asking, setAskingIds] = useState<string[]>([])
  return {
    open,
    setOpen,
    asking,
    setAsking: (id, on) => setAskingIds((ids) => (on ? [...ids.filter((x) => x !== id), id] : ids.filter((x) => x !== id)))
  }
}

/** Trackers ticked whose check has not passed yet: nothing was added for them. */
export function pendingTrackers(sites: SitesData, picks: TrackerPicks): TrackerInfo[] {
  const trackers = sites.recommended?.languages.flatMap((l) => l.trackers) ?? []
  return trackers.filter((tr) => picks.asking.includes(tr.id) && !sites.accounts.some((a) => a.definitionId === tr.id))
}
