import type { Migration } from '../migrate'

// The whole V0 schema, so slices start from known tables. Column meaning: build plan, "SQLite schema".
// Times are ISO-8601 UTC strings. JSON columns hold the shared TS types named in the comments.
export default {
  version: 1,
  name: 'initial',
  up: `
-- One row per top-level Settings key; value = JSON of that key's subtree.
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Debrid key, TMDB key, Fanart.tv key, site credentials. value is safeStorage-encrypted when
-- encrypted = 1 (plain text only where the OS offers no keyring).
CREATE TABLE secrets (
  name TEXT PRIMARY KEY,
  value BLOB NOT NULL,
  encrypted INTEGER NOT NULL CHECK (encrypted IN (0, 1)),
  updated_at TEXT NOT NULL
);

-- Small app-owned state that is not a user setting (setup done, yt-dlp version check, updater).
CREATE TABLE kv (
  namespace TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (namespace, key)
);

-- Downloads tab: one row per grab (a whole season or album is one row).
CREATE TABLE downloads (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  media TEXT NOT NULL CHECK (media IN ('movie', 'tv', 'music')),
  target TEXT NOT NULL,                 -- JSON GrabTarget
  method TEXT NOT NULL CHECK (method IN ('torrent', 'debrid', 'ytmusic')),
  release TEXT,                         -- JSON ChosenRelease (src/main/services/downloads/types.ts)
  state TEXT NOT NULL CHECK (state IN ('waiting', 'downloading', 'paused', 'done', 'failed')),
  user_paused INTEGER NOT NULL DEFAULT 0 CHECK (user_paused IN (0, 1)),
  position INTEGER NOT NULL,            -- queue order among waiting rows
  progress REAL NOT NULL DEFAULT 0 CHECK (progress >= 0 AND progress <= 1),
  phase TEXT CHECK (phase IN ('remote', 'local')),
  failure TEXT,                         -- FailureCode
  method_state TEXT,                    -- JSON, opaque to everyone but the method that wrote it
  dest_path TEXT,
  cleared INTEGER NOT NULL DEFAULT 0 CHECK (cleared IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX downloads_queue ON downloads (state, position) WHERE cleared = 0;

-- The files inside a grab: one per movie / episode / song. Drives per-item progress, naming,
-- moving and, on success, a history row.
CREATE TABLE download_items (
  id INTEGER PRIMARY KEY,
  download_id INTEGER NOT NULL REFERENCES downloads (id) ON DELETE CASCADE,
  item_kind TEXT NOT NULL CHECK (item_kind IN ('movie', 'episode', 'song')),
  tmdb_id INTEGER,
  season INTEGER,
  episode INTEGER,
  recording_id TEXT,
  album_id TEXT,
  title TEXT NOT NULL,
  file_index INTEGER,                   -- index in the torrent / debrid file list
  source_path TEXT,                     -- where the method left the file (hidden folder)
  dest_path TEXT,                       -- final named path
  progress REAL NOT NULL DEFAULT 0 CHECK (progress >= 0 AND progress <= 1),
  state TEXT NOT NULL CHECK (state IN ('pending', 'fetching', 'fetched', 'moving', 'done', 'failed', 'skipped'))
);
CREATE INDEX download_items_download ON download_items (download_id);

-- Moves (or copies, when the original keeps seeding hidden) not finished yet; replayed at startup.
CREATE TABLE pending_moves (
  id INTEGER PRIMARY KEY,
  download_item_id INTEGER REFERENCES download_items (id) ON DELETE CASCADE,
  source_path TEXT NOT NULL,
  dest_path TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('move', 'copy')),
  created_at TEXT NOT NULL
);

-- The one-time Downloaded flags (SPEC L135-153). Several rows per item are fine ("get it again").
CREATE TABLE history (
  id INTEGER PRIMARY KEY,
  item_kind TEXT NOT NULL CHECK (item_kind IN ('movie', 'episode', 'song')),
  tmdb_id INTEGER,
  season INTEGER,
  episode INTEGER,
  recording_id TEXT,
  album_id TEXT,
  title TEXT NOT NULL,
  release_name TEXT,
  site TEXT,
  infohash TEXT,
  method TEXT NOT NULL CHECK (method IN ('torrent', 'debrid', 'ytmusic')),
  dest_path TEXT NOT NULL,
  download_id INTEGER REFERENCES downloads (id) ON DELETE SET NULL,
  downloaded_at TEXT NOT NULL,
  CHECK (
    (item_kind = 'movie' AND tmdb_id IS NOT NULL) OR
    (item_kind = 'episode' AND tmdb_id IS NOT NULL AND season IS NOT NULL AND episode IS NOT NULL) OR
    (item_kind = 'song' AND recording_id IS NOT NULL AND album_id IS NOT NULL)
  )
);
CREATE INDEX history_movie ON history (tmdb_id) WHERE item_kind = 'movie';
CREATE INDEX history_episode ON history (tmdb_id, season, episode) WHERE item_kind = 'episode';
CREATE INDEX history_song ON history (recording_id, album_id) WHERE item_kind = 'song';
CREATE INDEX history_album ON history (album_id) WHERE item_kind = 'song';
CREATE INDEX history_release ON history (release_name);

-- Torrents known to the librqbit helper, and their seeding life (SPEC L184-195).
CREATE TABLE torrents (
  infohash TEXT PRIMARY KEY,
  download_id INTEGER REFERENCES downloads (id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  site TEXT,
  private INTEGER NOT NULL DEFAULT 0 CHECK (private IN (0, 1)),
  magnet TEXT,
  torrent_file BLOB,
  added_at TEXT NOT NULL,
  seed_started_at TEXT,
  uploaded_bytes INTEGER NOT NULL DEFAULT 0,
  downloaded_bytes INTEGER NOT NULL DEFAULT 0,
  seed_state TEXT NOT NULL CHECK (seed_state IN ('downloading', 'seeding', 'stopped', 'gone')),
  stop_reason TEXT CHECK (stop_reason IN ('ratio', 'time', 'fileGone', 'recheckFailed', 'seedingOff', 'hiddenCap', 'user'))
);
CREATE INDEX torrents_seeding ON torrents (seed_state);

-- Per torrent file: where its bytes live now (renamed destination or hidden folder).
CREATE TABLE torrent_files (
  infohash TEXT NOT NULL REFERENCES torrents (infohash) ON DELETE CASCADE,
  file_index INTEGER NOT NULL,
  torrent_path TEXT NOT NULL,
  current_path TEXT,
  size_bytes INTEGER NOT NULL,
  selected INTEGER NOT NULL DEFAULT 0 CHECK (selected IN (0, 1)),
  hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  lossless INTEGER NOT NULL DEFAULT 0 CHECK (lossless IN (0, 1)),
  PRIMARY KEY (infohash, file_index)
);
CREATE INDEX torrent_files_hidden ON torrent_files (hidden) WHERE hidden = 1;

-- Torrents sent to a debrid account, for the ~1 month cleanup and the AllDebrid 1000 cap.
CREATE TABLE debrid_torrents (
  id INTEGER PRIMARY KEY,
  service TEXT NOT NULL CHECK (service IN ('realdebrid', 'alldebrid')),
  remote_id TEXT NOT NULL,
  download_id INTEGER REFERENCES downloads (id) ON DELETE SET NULL,
  infohash TEXT,
  added_at TEXT NOT NULL,
  finished_at TEXT,
  removed_at TEXT,
  UNIQUE (service, remote_id)
);
CREATE INDEX debrid_torrents_cleanup ON debrid_torrents (service, removed_at, added_at);

-- Resume state of multi-connection HTTP downloads (debrid links).
CREATE TABLE http_parts (
  id INTEGER PRIMARY KEY,
  download_id INTEGER NOT NULL REFERENCES downloads (id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  file_path TEXT NOT NULL,
  total_bytes INTEGER,
  done_ranges TEXT NOT NULL DEFAULT '[]', -- JSON [[start, endExclusive], …]
  updated_at TEXT NOT NULL,
  UNIQUE (download_id, file_path)
);

-- Sites the user has an account on (and C411). Credentials sit in secrets under secret_name.
CREATE TABLE indexer_accounts (
  id INTEGER PRIMARY KEY,
  definition_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  private INTEGER NOT NULL DEFAULT 1 CHECK (private IN (0, 1)),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  secret_name TEXT NOT NULL,
  added_at TEXT NOT NULL
);

-- Last fetched copies of the Prowlarr definitions and our recommended-sites file.
-- name examples: 'prowlarr:index', 'prowlarr:def:1337x', 'recommended'.
CREATE TABLE feeds (
  name TEXT PRIMARY KEY,
  fetched_at TEXT NOT NULL,
  etag TEXT,
  body BLOB NOT NULL
);

-- Which listed address of a site worked last (SPEC L162: try the next address before giving up).
CREATE TABLE indexer_health (
  definition_id TEXT PRIMARY KEY,
  working_url TEXT,
  last_ok_at TEXT,
  last_error TEXT,
  last_error_at TEXT
);
`
} satisfies Migration
