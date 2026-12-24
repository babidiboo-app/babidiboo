import type { Migration } from '../migrate'

// Books: the closed lists (CHECK) learn 'book' and 'zlibrary', and a book is identified by its catalog id plus,
// for a series, its volume. SQLite cannot change a CHECK in place. downloads and download_items have rows that
// die with them (ON DELETE CASCADE, foreign keys are on), so their columns are swapped instead of rebuilding the
// tables; nothing points at history and search_history, so those are rebuilt.
export default {
  version: 2100,
  name: 'books',
  up: `
ALTER TABLE downloads ADD COLUMN media_new TEXT NOT NULL DEFAULT 'movie' CHECK (media_new IN ('movie', 'tv', 'music', 'book'));
UPDATE downloads SET media_new = media;
ALTER TABLE downloads DROP COLUMN media;
ALTER TABLE downloads RENAME COLUMN media_new TO media;

ALTER TABLE downloads ADD COLUMN method_new TEXT NOT NULL DEFAULT 'torrent' CHECK (method_new IN ('torrent', 'debrid', 'ytmusic', 'zlibrary'));
UPDATE downloads SET method_new = method;
ALTER TABLE downloads DROP COLUMN method;
ALTER TABLE downloads RENAME COLUMN method_new TO method;

-- 1 = the row is paused on "Z-Library's free downloads are used up for today: log in?".
ALTER TABLE downloads ADD COLUMN login_asked INTEGER NOT NULL DEFAULT 0 CHECK (login_asked IN (0, 1));

ALTER TABLE download_items ADD COLUMN item_kind_new TEXT NOT NULL DEFAULT 'movie' CHECK (item_kind_new IN ('movie', 'episode', 'song', 'book'));
UPDATE download_items SET item_kind_new = item_kind;
ALTER TABLE download_items DROP COLUMN item_kind;
ALTER TABLE download_items RENAME COLUMN item_kind_new TO item_kind;
ALTER TABLE download_items ADD COLUMN book_id TEXT;
ALTER TABLE download_items ADD COLUMN volume INTEGER;

CREATE TABLE history_new (
  id INTEGER PRIMARY KEY,
  item_kind TEXT NOT NULL CHECK (item_kind IN ('movie', 'episode', 'song', 'book')),
  tmdb_id INTEGER,
  season INTEGER,
  episode INTEGER,
  recording_id TEXT,
  album_id TEXT,
  book_id TEXT,
  volume INTEGER,                       -- NULL for a book on its own
  title TEXT NOT NULL,
  release_name TEXT,
  site TEXT,
  infohash TEXT,
  method TEXT NOT NULL CHECK (method IN ('torrent', 'debrid', 'ytmusic', 'zlibrary')),
  dest_path TEXT NOT NULL,
  download_id INTEGER REFERENCES downloads (id) ON DELETE SET NULL,
  downloaded_at TEXT NOT NULL,
  CHECK (
    (item_kind = 'movie' AND tmdb_id IS NOT NULL) OR
    (item_kind = 'episode' AND tmdb_id IS NOT NULL AND season IS NOT NULL AND episode IS NOT NULL) OR
    (item_kind = 'song' AND recording_id IS NOT NULL AND album_id IS NOT NULL) OR
    (item_kind = 'book' AND book_id IS NOT NULL)
  )
);
INSERT INTO history_new (id, item_kind, tmdb_id, season, episode, recording_id, album_id, title, release_name, site, infohash, method, dest_path, download_id, downloaded_at)
  SELECT id, item_kind, tmdb_id, season, episode, recording_id, album_id, title, release_name, site, infohash, method, dest_path, download_id, downloaded_at FROM history;
DROP TABLE history;
ALTER TABLE history_new RENAME TO history;
CREATE INDEX history_movie ON history (tmdb_id) WHERE item_kind = 'movie';
CREATE INDEX history_episode ON history (tmdb_id, season, episode) WHERE item_kind = 'episode';
CREATE INDEX history_song ON history (recording_id, album_id) WHERE item_kind = 'song';
CREATE INDEX history_album ON history (album_id) WHERE item_kind = 'song';
CREATE INDEX history_book ON history (book_id, volume) WHERE item_kind = 'book';
CREATE INDEX history_release ON history (release_name);

CREATE TABLE search_history_new (
  kind TEXT NOT NULL CHECK (kind IN ('movies', 'tv', 'music', 'books')),
  query TEXT NOT NULL,
  folded TEXT NOT NULL,
  used INTEGER NOT NULL,
  PRIMARY KEY (kind, folded)
);
INSERT INTO search_history_new (kind, query, folded, used) SELECT kind, query, folded, used FROM search_history;
DROP TABLE search_history;
ALTER TABLE search_history_new RENAME TO search_history;
CREATE INDEX search_history_newest ON search_history (kind, used DESC);
`
} satisfies Migration
