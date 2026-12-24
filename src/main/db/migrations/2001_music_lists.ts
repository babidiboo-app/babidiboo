import type { Migration } from '../migrate'

// Music lists (SPEC › Music — links, Import from another service): a pasted link or an imported library file,
// matched and handed to Auto by a job in main that goes on across restarts.
export default {
  version: 2001,
  name: 'music_lists',
  up: `
CREATE TABLE music_lists (
  -- AUTOINCREMENT: a removed list's id is never given to a new one, so a screen holding it never shows another list.
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- 'song' | 'album' | 'playlist' (a link) or 'file' (an import).
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  name TEXT NOT NULL,
  -- Playlist songs the service would not show; NULL when none.
  unread INTEGER,
  -- JSON ImportItem[], in the service's order.
  items TEXT NOT NULL,
  -- 1 once the "list done" notice was shown for the list as it stands.
  noticed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- One row per item key, written alone when that line changes: a long list is never rewritten whole.
CREATE TABLE music_list_lines (
  list_id INTEGER NOT NULL REFERENCES music_lists (id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  -- JSON ListLine.
  data TEXT NOT NULL,
  PRIMARY KEY (list_id, key)
);
`
} satisfies Migration
