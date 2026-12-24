import type { Migration } from '../migrate'

// The picture a Downloads row shows on its left: the movie or show poster, or the album cover, as the
// babi-img:// address the other screens use (served from the picture cache). Rows saved before this
// keep NULL and show the plain grey box.
export default {
  version: 802,
  name: 'download_artwork',
  up: `
ALTER TABLE downloads ADD COLUMN artwork TEXT;
`
} satisfies Migration
