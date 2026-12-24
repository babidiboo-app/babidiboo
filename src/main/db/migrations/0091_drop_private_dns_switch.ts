import type { Migration } from '../migrate'

// Private DNS is no longer a choice (SPEC › Private DNS): the app always looks names up over its
// own encrypted DNS, so the "network.privateDns" switch and its settings row are gone.
export default {
  version: 91,
  name: 'drop_private_dns_switch',
  up: `DELETE FROM settings WHERE key = 'network';`
} satisfies Migration
