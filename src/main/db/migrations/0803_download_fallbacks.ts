import type { Migration } from '../migrate'

// The next copies Auto would take for a row (JSON array of ChosenRelease, best first), tried in turn when the
// chosen copy turns out to have no source. NULL: none (Interactive picks, music, rows queued before this).
export default {
  version: 803,
  name: 'download_fallbacks',
  up: `
ALTER TABLE downloads ADD COLUMN fallbacks TEXT;
`
} satisfies Migration
