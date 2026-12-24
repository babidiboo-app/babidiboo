import type { Migration } from '../migrate'

// Slice 8 (downloads queue). What a restart needs that 0001 left out.
export default {
  version: 800,
  name: 'downloads',
  up: `
-- Debrid service the row was queued for, so a later Settings change does not rename old rows.
ALTER TABLE downloads ADD COLUMN service TEXT CHECK (service IN ('realdebrid', 'alldebrid'));

-- Naming facts of the item (JSON: year, showTitle, showYear, artist, album, trackNumber), kept so
-- a move finished after a crash names the file exactly as planned.
ALTER TABLE download_items ADD COLUMN naming TEXT;
`
} satisfies Migration
