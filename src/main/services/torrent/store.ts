// The torrents / torrent_files tables (created by the skeleton migration; this engine owns them).
import type { Db } from '../../db/database'
import { transaction } from '../../db/database'

export type SeedState = 'downloading' | 'seeding' | 'stopped' | 'gone'
export type StopReason = 'ratio' | 'time' | 'fileGone' | 'recheckFailed' | 'seedingOff' | 'hiddenCap' | 'user'

export interface TorrentRow {
  infohash: string
  download_id: number | null
  name: string
  site: string | null
  private: number
  magnet: string | null
  torrent_file: Uint8Array | null
  added_at: string
  seed_started_at: string | null
  uploaded_bytes: number
  downloaded_bytes: number
  seed_state: SeedState
  stop_reason: StopReason | null
}

export interface TorrentFileRow {
  infohash: string
  file_index: number
  torrent_path: string
  current_path: string | null
  size_bytes: number
  selected: number
  hidden: number
  lossless: number
}

export interface NewTorrent {
  infohash: string
  downloadId: number
  name: string
  site: string | null
  private: boolean
  magnet: string | null
  torrentFile: Uint8Array | null
  addedAt: string
}

export interface NewFile {
  index: number
  torrentPath: string
  size: number
  selected: boolean
  hidden: boolean
  lossless: boolean
}

export function createTorrentStore(db: Db) {
  const one = <T>(sql: string, ...params: (string | number)[]): T | undefined => db.prepare(sql).get(...params) as T | undefined
  const all = <T>(sql: string, ...params: (string | number)[]): T[] => db.prepare(sql).all(...params) as T[]

  return {
    row: (infohash: string) => one<TorrentRow>('SELECT * FROM torrents WHERE infohash = ?', infohash),
    byDownload: (downloadId: number) => all<TorrentRow>('SELECT * FROM torrents WHERE download_id = ? ORDER BY added_at', downloadId),
    inState: (state: SeedState) => all<TorrentRow>('SELECT * FROM torrents WHERE seed_state = ? ORDER BY added_at', state),
    files: (infohash: string) => all<TorrentFileRow>('SELECT * FROM torrent_files WHERE infohash = ? ORDER BY file_index', infohash),

    /** A torrent about to download (again). Resets the seeding life of an older row for the same infohash. */
    begin(torrent: NewTorrent, files: NewFile[]): void {
      transaction(db, () => {
        db.prepare(
          `INSERT INTO torrents (infohash, download_id, name, site, private, magnet, torrent_file, added_at, seed_state)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'downloading')
           ON CONFLICT (infohash) DO UPDATE SET
             download_id = excluded.download_id, name = excluded.name, site = excluded.site, private = excluded.private,
             magnet = COALESCE(excluded.magnet, magnet), torrent_file = COALESCE(excluded.torrent_file, torrent_file),
             seed_state = 'downloading', stop_reason = NULL, seed_started_at = NULL, uploaded_bytes = 0, downloaded_bytes = 0`
        ).run(
          torrent.infohash,
          torrent.downloadId,
          torrent.name,
          torrent.site,
          torrent.private ? 1 : 0,
          torrent.magnet,
          torrent.torrentFile,
          torrent.addedAt
        )
        db.prepare('DELETE FROM torrent_files WHERE infohash = ?').run(torrent.infohash)
        const insert = db.prepare(
          `INSERT INTO torrent_files (infohash, file_index, torrent_path, current_path, size_bytes, selected, hidden, lossless)
           VALUES (?, ?, ?, NULL, ?, ?, ?, ?)`
        )
        for (const f of files) insert.run(torrent.infohash, f.index, f.torrentPath, f.size, f.selected ? 1 : 0, f.hidden ? 1 : 0, f.lossless ? 1 : 0)
      })
    },

    setPaths(infohash: string, paths: { index: number; path: string }[]): void {
      const update = db.prepare('UPDATE torrent_files SET current_path = ? WHERE infohash = ? AND file_index = ?')
      transaction(db, () => {
        for (const p of paths) update.run(p.path, infohash, p.index)
      })
    },

    startSeeding(infohash: string, startedAt: string, downloadedBytes: number, uploadedBytes: number): void {
      db.prepare(
        `UPDATE torrents SET seed_state = 'seeding', stop_reason = NULL, seed_started_at = ?, downloaded_bytes = ?, uploaded_bytes = ? WHERE infohash = ?`
      ).run(startedAt, downloadedBytes, uploadedBytes, infohash)
    },

    stop(infohash: string, reason: StopReason): void {
      db.prepare("UPDATE torrents SET seed_state = 'stopped', stop_reason = ? WHERE infohash = ? AND seed_state != 'gone'").run(reason, infohash)
    },

    setUploaded(infohash: string, bytes: number): void {
      db.prepare('UPDATE torrents SET uploaded_bytes = ? WHERE infohash = ? AND uploaded_bytes < ?').run(bytes, infohash, bytes)
    },

    drop(infohash: string): void {
      db.prepare('DELETE FROM torrents WHERE infohash = ?').run(infohash)
    },

    /** Bytes the hidden folder holds or has been promised: selected hidden files of non-private torrents still alive. */
    hiddenBytes(): number {
      const row = one<{ total: number | null }>(
        `SELECT SUM(f.size_bytes) AS total FROM torrent_files f JOIN torrents t ON t.infohash = f.infohash
         WHERE f.hidden = 1 AND f.selected = 1 AND t.private = 0 AND t.seed_state IN ('downloading', 'seeding')`
      )
      return row?.total ?? 0
    },

    hiddenSeeding(): (TorrentRow & { bytes: number })[] {
      return all<TorrentRow & { bytes: number }>(
        `SELECT t.*, SUM(f.size_bytes) AS bytes FROM torrents t JOIN torrent_files f ON f.infohash = t.infohash
         WHERE t.seed_state = 'seeding' AND t.private = 0 AND f.hidden = 1 AND f.selected = 1
         GROUP BY t.infohash ORDER BY t.seed_started_at DESC`
      )
    }
  }
}

export type TorrentStore = ReturnType<typeof createTorrentStore>
