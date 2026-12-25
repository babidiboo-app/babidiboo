import type { Migration } from '../migrate'

// Audiobooks: having read a book is not having it to listen to, so the history tells the two apart. An audiobook
// of many files has one history row per file.
export default {
  version: 2101,
  name: 'audiobooks',
  up: `
ALTER TABLE history ADD COLUMN audio INTEGER NOT NULL DEFAULT 0 CHECK (audio IN (0, 1));
`
} satisfies Migration
