import type { Migration } from '../migrate'

// 0093 builds languages.audio from a subquery. From SQLite 3.54 (Node 24.23, Electron 45.6) a JSON value coming
// out of a subquery loses its JSON flag, so json_object stored the list as a string ("[{\"lang\":…}]") instead of
// an array. 0093 is frozen (checksummed), so this turns such a string back into the array it holds.
export default {
  version: 1401,
  name: 'languages_audio_repair',
  up: `
UPDATE settings
SET value = json_set(value, '$.audio', json(json_extract(value, '$.audio')))
WHERE key = 'languages'
  AND json_type(value, '$.audio') = 'text'
  AND json_valid(json_extract(value, '$.audio'));
`
} satisfies Migration
