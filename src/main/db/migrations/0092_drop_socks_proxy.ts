import type { Migration } from '../migrate'

// The torrent proxy (torrent.socksProxy, Settings' "Send downloads through my VPN") is gone: the
// app recommends a VPN on the whole computer instead. The stored address goes with it.
export default {
  version: 92,
  name: 'drop_socks_proxy',
  up: `
UPDATE settings
SET value = json_remove(value, '$.socksProxy')
WHERE key = 'torrent' AND json_type(value, '$.socksProxy') IS NOT NULL;
`
} satisfies Migration
