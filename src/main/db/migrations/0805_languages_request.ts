import type { Migration } from '../migrate'

// The languages a film or show download was asked for (JSON LanguageRequest, shared/types/settings): what Auto or
// the Interactive list ranked for, kept so the finished file's tracks are judged against the same request.
// 'original' is stored resolved to the title's language when that is one the app can name. NULL = an older row
// (the saved settings stand in) or music.
export default {
  version: 805,
  name: 'languages_request',
  up: `
ALTER TABLE downloads ADD COLUMN languages TEXT;
`
} satisfies Migration
