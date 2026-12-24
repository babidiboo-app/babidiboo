import type { Migration } from '../migrate'

// A finished film or episode waits for its language choice before it counts as Complete (SPEC › Downloads tab).
// tracks_state gains 'checking': the files are in place and their tracks are being read.
// tracks_extra: JSON { drops: string[], renames: boolean } for the file the row asks about (what the row says).
// tracks_snoozed_until: epoch ms when "Ask me later" opens the window again by itself; NULL = ask now.
export default {
  version: 806,
  name: 'download_tracks_ask',
  up: `
ALTER TABLE downloads ADD COLUMN tracks_extra TEXT;
ALTER TABLE downloads ADD COLUMN tracks_snoozed_until INTEGER;
`
} satisfies Migration
