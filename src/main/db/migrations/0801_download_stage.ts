import type { Migration } from '../migrate'

// Download feedback. `stage` is what a row is doing right now (searching, getting the link,
// connecting, downloading, preparing, moving, busyLater); it replaces the two-valued `phase`
// ('remote' | 'local'), whose 'remote' is now the stage 'toService'. Rows in flight when the app
// closes go back to waiting at the next start, so no stage has to be carried over.
// `asked` is the target the user pressed Download on, kept when the queue rows get finer targets
// (a season Auto may queue one row per episode), so every screen can show the status on the right button.
export default {
  version: 801,
  name: 'download_stage',
  up: `
ALTER TABLE downloads ADD COLUMN stage TEXT CHECK (stage IN ('searching', 'resolving', 'connecting', 'downloading', 'toService', 'preparing', 'moving', 'busyLater'));
ALTER TABLE downloads ADD COLUMN asked TEXT;
ALTER TABLE downloads DROP COLUMN phase;
`
} satisfies Migration
