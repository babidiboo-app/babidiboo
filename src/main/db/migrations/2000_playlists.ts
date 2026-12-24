import type { Migration } from '../migrate'

// Playlists (SPEC › Music — links › Playlist file): a playlist the user downloaded from a link, kept so
// <music folder>/Playlists/<name>.m3u can be rewritten as each of its songs finishes.
export default {
  version: 2000,
  name: 'playlists',
  up: `
CREATE TABLE playlists (
  id INTEGER PRIMARY KEY,
  -- The name as the user gave it (trimmed).
  name TEXT NOT NULL,
  -- The file name it gets, lowercased: one playlist per file whatever its capitals.
  folded TEXT NOT NULL UNIQUE,
  saved_at TEXT NOT NULL
);

-- The songs of a playlist, in order (a song may come twice).
CREATE TABLE playlist_songs (
  playlist_id INTEGER NOT NULL REFERENCES playlists (id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  recording_id TEXT NOT NULL,
  -- Length of the downloaded file, read once; NULL until known.
  seconds INTEGER,
  PRIMARY KEY (playlist_id, position)
);
CREATE INDEX playlist_songs_recording ON playlist_songs (recording_id);
`
} satisfies Migration
