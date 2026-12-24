// Wire types of the librqbit helper (helpers/torrent, src/protocol.rs). One JSON object per line;
// requests carry an `id`, answers repeat it, events carry an `event` name.

export const PROTOCOL_VERSION = 3

export type HelperErrorCode =
  | 'bad_request'
  | 'bad_source'
  | 'metadata_timeout'
  | 'not_found'
  | 'disk_full'
  | 'io'
  | 'network'
  | 'cancelled'
  | 'internal'
  /** The helper process ended (or was never reachable) while a call was waiting. */
  | 'exited'
  /** No helper program to run. */
  | 'unavailable'
  /** The helper speaks something this app does not understand. */
  | 'protocol'

export class HelperError extends Error {
  constructor(
    readonly code: HelperErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'HelperError'
  }
}

export interface SeedLimits {
  /** Stop once this many bytes were uploaded (counted since the helper started). */
  stopAtUploadedBytes?: number
  /** Stop at this time, ms since epoch. */
  stopAtEpochMs?: number
}

export type TorrentSource =
  | { type: 'magnet'; uri: string }
  | { type: 'torrentBase64'; data: string }
  | { type: 'cached'; infohash: string }

export interface FilePath {
  index: number
  path: string
}

export interface AddArgs {
  source: TorrentSource
  /** Absolute folder the torrent's own top-level name goes into. */
  folder: string
  /** Files to fetch; all when absent, none when empty (seed what is on disk). */
  files?: number[]
  paused?: boolean
  pathOverrides?: FilePath[]
  metadataTimeoutSecs?: number
  limits?: SeedLimits
  peers?: string[]
}

export interface AddedFile {
  index: number
  relativePath: string
  size: number
}

export interface Added {
  infohash: string
  name: string | null
  private: boolean
  totalBytes: number
  files: AddedFile[]
  alreadyManaged: boolean
}

/**
 * `readHead`: copies the first `bytes` of a file (all of it when shorter) to `path`, fetching those pieces before any
 * other while the rest of the selection carries on. Answers with the bytes written; waits for peers until cancelled.
 */
export interface ReadHeadArgs {
  infohash: string
  fileIndex: number
  bytes: number
  /** Absolute path of the copy. */
  path: string
}

export type TorrentState = 'checking' | 'downloading' | 'seeding' | 'paused' | 'error'

export interface FileStatus {
  index: number
  path: string
  size: number
  haveBytes: number
  selected: boolean
}

export interface TorrentStatus {
  infohash: string
  name: string | null
  state: TorrentState
  progress: number
  selectedBytes: number
  doneBytes: number
  uploadedBytes: number
  pieceLength: number
  downBytesPerSec: number
  upBytesPerSec: number
  peers: number
  finished: boolean
  error: { code: HelperErrorCode; message: string } | null
  /** Only in answers to `status` and `list`, not in the periodic events. */
  files?: FileStatus[]
}

export interface Hello {
  protocol: number
  version: string
  listenPort: number | null
}

export type HelperEvent =
  | { event: 'status'; torrents: TorrentStatus[] }
  | { event: 'completed'; infohash: string }
  | { event: 'limitReached'; infohash: string; reason: 'ratio' | 'time' }
  /** The helper needs a name looked up (trackers, DHT): main answers with `resolved` (private DNS). */
  | { event: 'resolve'; query: number; host: string }

/** The `resolved` request's arguments: the answer to one `resolve` event. */
export interface Resolved {
  query: number
  addresses: string[]
  /** null on success; 'notFound' = the name does not exist; 'unreachable' = no private DNS server answered. */
  error: 'notFound' | 'unreachable' | null
}
