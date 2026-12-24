import type { Migration } from '../migrate'

// How each listed address of a site has been answering (speed, Cloudflare check, failures), as JSON keyed by address.
export default {
  version: 302,
  name: 'indexers_address_stats',
  up: `
ALTER TABLE indexer_health ADD COLUMN address_stats TEXT NOT NULL DEFAULT '{}';
`
} satisfies Migration
