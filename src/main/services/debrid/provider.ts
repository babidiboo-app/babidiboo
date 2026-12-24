// The part of Real-Debrid and AllDebrid the download flow depends on. Each service implements
// this over the PoliteClient (realdebrid.ts, alldebrid.ts); the flow in index.ts is written once.
import type { DebridServiceId } from '@shared/types'

export interface Account {
  username: string
  /** Premium right now. */
  premium: boolean
  /** YYYY-MM-DD (UTC) or null when the service gives no end date. */
  premiumUntil: string | null
}

/** A file inside the remote torrent. */
export interface RemoteFile {
  /** Position in the service's file list; what DownloadJob items' fileIndex refers to. */
  index: number
  /** Path inside the torrent, no leading slash, '/' separated. */
  path: string
  bytes: number
  /** The service's own id for the file (Real-Debrid file id). */
  key: string
}

export interface ReadyFile extends RemoteFile {
  /** Hoster link, to be unrestricted into a download URL. */
  link: string
}

export type RemoteStatus =
  /** Real-Debrid only: the torrent waits for the files to fetch to be chosen. */
  | { state: 'choose'; files: RemoteFile[] }
  | {
      state: 'working'
      /** 0–1 on the service's side. */
      progress: number
      /** Nothing is happening yet (looking for peers). */
      idle: boolean
    }
  | { state: 'ready'; files: ReadyFile[] }

export interface Added {
  remoteId: string
  /** The service already had the content (AllDebrid says so at upload). */
  ready: boolean
}

export interface Unrestricted {
  url: string
  /** Size when the service knows it. */
  bytes: number | null
}

export interface DebridProvider {
  readonly id: DebridServiceId
  /** Throws ApiFailure (badKey, subscription…) or AppError (network). */
  account(): Promise<Account>
  addMagnet(magnet: string): Promise<Added>
  addTorrentFile(bytes: Uint8Array, name: string): Promise<Added>
  status(remoteId: string): Promise<RemoteStatus>
  /** Starts the fetch of the chosen files (Real-Debrid); AllDebrid has nothing to choose. */
  select(remoteId: string, files: RemoteFile[]): Promise<void>
  unrestrict(link: string): Promise<Unrestricted>
  /** Removing something already gone is not an error. */
  remove(remoteId: string): Promise<void>
  /** How many torrents the account holds (AllDebrid caps it at 1000). */
  accountSize(): Promise<number>
}

/** Where a service's own API lives and where to find the key (also used by tests). */
export const API_BASE: Record<DebridServiceId, string> = {
  realdebrid: 'https://api.real-debrid.com/rest/1.0',
  alldebrid: 'https://api.alldebrid.com'
}

export function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10)
}
