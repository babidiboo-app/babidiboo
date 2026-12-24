import type { Migration } from '../migrate'

// The video "Save space, same picture" switch (quality.video.preferSmaller) became one of four video
// format profiles (quality.video.codecProfile). Switch on → preferStorage, off → default.
export default {
  version: 90,
  name: 'codec_profile',
  up: `
UPDATE settings
SET value = json_remove(
  json_set(
    value,
    '$.video.codecProfile',
    CASE WHEN json_extract(value, '$.video.preferSmaller') = 1 THEN 'preferStorage' ELSE 'default' END
  ),
  '$.video.preferSmaller'
)
WHERE key = 'quality' AND json_type(value, '$.video.preferSmaller') IS NOT NULL;
`
} satisfies Migration
