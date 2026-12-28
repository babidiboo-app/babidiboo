// Music lists: a playlist, album or song link pasted in the Music search box, or a library file from
// "Import from another service". Main owns each list: it matches the lines to the catalog one at a
// time, hands the ticked ones to Auto, follows their downloads, and keeps all of it across restarts.
import type { GrabFormat, GrabOutcome } from './releases'
import type { ImportFile, ImportItem, ImportMatch, ImportSource, LinkContents, LinkSource } from './import'

/** Where a line stands with the catalog. */
export type ListCheck = { status: 'waiting' } | { status: 'matching' } | { status: 'failed' } | ImportMatch

/** A line the catalog or YouTube Music found: it can go to Auto. */
export type ListFound = Extract<ImportMatch, { status: 'found' | 'close' | 'ytm' }>

/**
 * Where a line stands once ticked and sent with Download:
 *  - queued: waiting its turn for Auto;
 *  - sending: Auto is looking for a copy;
 *  - added: Auto put it in Downloads (`downloads` follows each of its rows);
 *  - noCopy: Auto found no good copy;
 *  - later: no copy yet, Auto tries again each day by itself;
 *  - needsYou: Auto asked a question (`ask`), the list goes on without it;
 *  - failed: Auto could not be asked;
 *  - downloadFailed: one of its downloads failed in Downloads.
 */
export type ListOutcome = 'queued' | 'sending' | 'added' | 'noCopy' | 'later' | 'needsYou' | 'failed' | 'downloadFailed'

/** One download row a line was added as, and how it went. */
export interface ListDownload {
  id: number
  state: 'going' | 'done' | 'failed'
}

/** The answer to Auto's question, sent with the line the next time it goes to Auto. */
export interface ListReply {
  choice?: 'again' | 'missing' | 'all'
  vpnAccepted?: boolean
  /** 'best' = take the copy whose format is only guessed. */
  format?: GrabFormat
}

export interface ListLine {
  check: ListCheck
  /**
   * Epoch ms of the first time the catalog was busy or out of reach for this line, while it keeps asking again;
   * null otherwise. The line shows as failed only after an hour of that.
   */
  busySince: number | null
  /** Epoch ms when the job asks again (a busy catalog), or hands the line to Auto again (`later`); null when not waiting. */
  againAt: number | null
  ticked: boolean
  outcome: ListOutcome | null
  /** What Auto asked, while `outcome` is needsYou. */
  ask: GrabOutcome | null
  reply: ListReply | null
  downloads: ListDownload[]
}

/** 'file': an import from another service; otherwise what the pasted link pointed at. */
export type ListKind = LinkContents['kind'] | 'file'

interface ListHead {
  id: number
  kind: ListKind
  source: ImportSource | LinkSource
  /** The playlist's, album's or song's name; for a file, the name the import screen gave it. */
  name: string
  createdAt: number
}

export interface MusicList extends ListHead {
  /** In the service's order; a key may come more than once (a song in two playlists), its line is shared. */
  items: ImportItem[]
  /** By item key. */
  lines: Record<string, ListLine>
  /** Playlist songs the service would not show (Spotify past 100); absent when none. */
  unread?: number
}

/** How many lines of a list stand where, each line counted once. */
export interface ListCounts {
  total: number
  /** Not asked yet, or being asked. */
  matching: number
  /** Waiting because the catalog is busy or out of reach. */
  busy: number
  /** Found and not downloaded before (close and YouTube Music lines included). */
  found: number
  close: number
  ytm: number
  notFound: number
  have: number
  /** The catalog could not be asked. */
  failed: number
  /** Waiting for Auto, or with Auto now. */
  sending: number
  /** In Downloads (still downloading or done). */
  added: number
  downloading: number
  needsYou: number
  noCopy: number
  later: number
  /** Auto could not be asked, or a download failed. */
  notAdded: number
}

export interface ListSummary extends ListHead {
  counts: ListCounts
  /** Every line settled: nothing being matched, sent or downloaded. */
  settled: boolean
}

/** A new list: what a pasted link read, or an imported file with the name the import screen gives it. */
export type ListStart = { contents: LinkContents } | { file: ImportFile; name: string }

/** The answer to Auto's question for one line; `skip` drops the line from the download instead. */
export interface ListAnswer extends ListReply {
  skip?: boolean
}

/** A list's lines that changed, by item key. */
export interface ListLinesChange {
  id: number
  lines: Record<string, ListLine>
}
