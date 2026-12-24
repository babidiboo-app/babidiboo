import type { Migration } from '../migrate'

// Self-healing state of a site: failed rounds in a row, and when it may be tried again.
export default {
  version: 301,
  name: 'indexers_health',
  up: `
ALTER TABLE indexer_health ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE indexer_health ADD COLUMN disabled_until TEXT;
`
} satisfies Migration
