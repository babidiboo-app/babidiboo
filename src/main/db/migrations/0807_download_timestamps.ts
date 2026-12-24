import type { Migration } from '../migrate'

// Copies with broken timestamps (SPEC › Copies with broken timestamps, issue #217).
// hand_picked: the copy was picked in the Interactive list; fallbacks only serve once the person answers 'switch'.
// timing_answer: NULL not asked; 'switch' move on by itself from now on; 'keep' keep this copy and fix it.
// timing_state: NULL; 'ask' paused on the question; 'checked' the current copy's start was checked and passed or is
//   kept (never peeked again on resume); 'fixFailed' a file could not be re-encoded and stayed as it was.
// download_items.timing_checked: this placed file was checked (and fixed when broken): never again after a restart.
// stage gains 'checking' (the start of the copy is checked) and 'fixing' (the picture is re-encoded). SQLite cannot
// change a CHECK in place, so the column is rebuilt; RENAME COLUMN carries the constraint's name over.
export default {
  version: 807,
  name: 'download_timestamps',
  up: `
ALTER TABLE downloads ADD COLUMN hand_picked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE downloads ADD COLUMN timing_answer TEXT;
ALTER TABLE downloads ADD COLUMN timing_state TEXT;
ALTER TABLE download_items ADD COLUMN timing_checked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE downloads ADD COLUMN stage_new TEXT CHECK (stage_new IN ('searching', 'resolving', 'connecting', 'downloading', 'toService', 'preparing', 'moving', 'busyLater', 'checking', 'fixing'));
UPDATE downloads SET stage_new = stage;
ALTER TABLE downloads DROP COLUMN stage;
ALTER TABLE downloads RENAME COLUMN stage_new TO stage;
`
} satisfies Migration
