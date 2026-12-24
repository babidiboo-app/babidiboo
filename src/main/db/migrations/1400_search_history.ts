import type { Migration } from '../migrate'

// Search history (slice 14): what the user searched on Movies, TV Shows and Music, newest first.
// Stays on this computer; nothing reads it but the search box's suggestions.
export default {
  version: 1400,
  name: 'search_history',
  up: `
CREATE TABLE search_history (
  kind TEXT NOT NULL CHECK (kind IN ('movies', 'tv', 'music')),
  -- The search as last typed (trimmed, spaces collapsed).
  query TEXT NOT NULL,
  -- Lowercased query: one row per search whatever its capitals.
  folded TEXT NOT NULL,
  -- Grows with every search; the highest is the newest.
  used INTEGER NOT NULL,
  PRIMARY KEY (kind, folded)
);
CREATE INDEX search_history_newest ON search_history (kind, used DESC);
`
} satisfies Migration
