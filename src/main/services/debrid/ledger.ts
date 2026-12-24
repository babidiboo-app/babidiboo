// What the debrid slice keeps in the database: the torrents it put on the user's account (for the
// monthly cleanup and AllDebrid's 1000-torrent cap) and the saved ranges of half-downloaded files.
import type { DebridServiceId } from '@shared/types'
import type { Db } from '../../db/database'
import type { PartStore } from './download'
import { parseRanges } from './ranges'

export interface TorrentRecord {
  id: number
  service: DebridServiceId
  remoteId: string
  addedAt: string
}

export interface Ledger {
  record(service: DebridServiceId, remoteId: string, downloadId: number, infohash: string | null): void
  markFinished(service: DebridServiceId, remoteId: string): void
  markRemoved(service: DebridServiceId, remoteId: string): void
  /** Still-on-the-account torrents of a service added before `cutoff` (ISO), oldest first. */
  addedBefore(service: DebridServiceId, cutoff: string): TorrentRecord[]
  /** Finished, still-on-the-account torrents, oldest first. */
  oldestFinished(service: DebridServiceId, limit: number): TorrentRecord[]
  /** Part stores are per download: file paths are only unique inside one. */
  parts(downloadId: number): PartStore & { paths(): string[]; clearAll(): void }
}

interface Row {
  id: number
  service: DebridServiceId
  remote_id: string
  added_at: string
}

const record = (row: Row): TorrentRecord => ({ id: row.id, service: row.service, remoteId: row.remote_id, addedAt: row.added_at })

export function createLedger(db: Db, now: () => Date = () => new Date()): Ledger {
  const insert = db.prepare(
    `INSERT INTO debrid_torrents (service, remote_id, download_id, infohash, added_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (service, remote_id) DO UPDATE SET download_id = excluded.download_id, removed_at = NULL`
  )
  const finish = db.prepare('UPDATE debrid_torrents SET finished_at = ? WHERE service = ? AND remote_id = ?')
  const remove = db.prepare('UPDATE debrid_torrents SET removed_at = ? WHERE service = ? AND remote_id = ?')
  const before = db.prepare(
    'SELECT id, service, remote_id, added_at FROM debrid_torrents WHERE service = ? AND removed_at IS NULL AND added_at < ? ORDER BY added_at, id'
  )
  const finished = db.prepare(
    `SELECT id, service, remote_id, added_at FROM debrid_torrents
     WHERE service = ? AND removed_at IS NULL AND finished_at IS NOT NULL ORDER BY added_at, id LIMIT ?`
  )
  const load = db.prepare('SELECT url, total_bytes, done_ranges FROM http_parts WHERE download_id = ? AND file_path = ?')
  const save = db.prepare(
    `INSERT INTO http_parts (download_id, url, file_path, total_bytes, done_ranges, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (download_id, file_path) DO UPDATE SET url = excluded.url, total_bytes = excluded.total_bytes,
       done_ranges = excluded.done_ranges, updated_at = excluded.updated_at`
  )
  const drop = db.prepare('DELETE FROM http_parts WHERE download_id = ? AND file_path = ?')
  const dropAll = db.prepare('DELETE FROM http_parts WHERE download_id = ?')
  const list = db.prepare('SELECT file_path FROM http_parts WHERE download_id = ?')

  return {
    record: (service, remoteId, downloadId, infohash) => void insert.run(service, remoteId, downloadId, infohash, now().toISOString()),
    markFinished: (service, remoteId) => void finish.run(now().toISOString(), service, remoteId),
    markRemoved: (service, remoteId) => void remove.run(now().toISOString(), service, remoteId),
    addedBefore: (service, cutoff) => (before.all(service, cutoff) as unknown as Row[]).map(record),
    oldestFinished: (service, limit) => (finished.all(service, limit) as unknown as Row[]).map(record),
    parts: (downloadId) => ({
      load(path) {
        const row = load.get(downloadId, path) as { url: string; total_bytes: number | null; done_ranges: string } | undefined
        return row && row.total_bytes !== null ? { url: row.url, totalBytes: row.total_bytes, ranges: parseRanges(row.done_ranges) } : null
      },
      save: (path, parts) => void save.run(downloadId, parts.url, path, parts.totalBytes, JSON.stringify(parts.ranges), now().toISOString()),
      clear: (path) => void drop.run(downloadId, path),
      paths: () => (list.all(downloadId) as unknown as { file_path: string }[]).map((r) => r.file_path),
      clearAll: () => void dropAll.run(downloadId)
    })
  }
}
