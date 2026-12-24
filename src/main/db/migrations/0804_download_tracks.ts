import type { Migration } from '../migrate'

// Keeping only some languages of a finished film or episode (SPEC › Keeping only some languages).
// original_language: the title's spoken language from TMDB at enqueue (ISO 639-1); NULL when unknown or music.
// tracks_state: NULL nothing to offer, 'offer' extra languages inside, 'working' rewriting the file.
// tracks_failure: why the last rewrite did not happen (KeepTracksFailure); NULL otherwise.
// download_items.tracks_decided: the person chose what to keep in this file (or kept everything): never offered again.
export default {
  version: 804,
  name: 'download_tracks',
  up: `
ALTER TABLE downloads ADD COLUMN original_language TEXT;
ALTER TABLE downloads ADD COLUMN tracks_state TEXT;
ALTER TABLE downloads ADD COLUMN tracks_failure TEXT;
ALTER TABLE download_items ADD COLUMN tracks_decided INTEGER NOT NULL DEFAULT 0;
`
} satisfies Migration
