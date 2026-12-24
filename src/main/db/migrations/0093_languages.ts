import type { Migration } from '../migrate'

// The language choices left Settings › Quality for their own `languages` row (shared/types/settings LanguageSettings).
// quality.audio becomes the one must-have spoken language and the one played first; each quality.alsoKeep language
// becomes a nice-to-have one (the audio language itself is not listed twice); quality.subtitles 'mine' becomes the
// app's saved language (English when none was saved), 'none' no subtitles, a code that one language;
// quality.extraLanguages moves as is. The old quality keys are removed. Nothing saved = nothing written: the
// defaults apply.
export default {
  version: 93,
  name: 'languages',
  up: `
WITH
  q AS (
    SELECT value AS v FROM settings
    WHERE key = 'quality'
      AND (json_type(value, '$.audio') IS NOT NULL OR json_type(value, '$.subtitles') IS NOT NULL
        OR json_type(value, '$.extraLanguages') IS NOT NULL OR json_type(value, '$.alsoKeep') IS NOT NULL)
  ),
  app AS (SELECT COALESCE((SELECT json_extract(value, '$') FROM settings WHERE key = 'language'), 'en') AS l),
  heard AS (SELECT COALESCE(json_extract(v, '$.audio'), 'original') AS a FROM q),
  spoken AS (
    SELECT -1 AS pos, a AS lang, 'must' AS need FROM heard
    UNION ALL
    SELECT MIN(e.key), e.value, 'nice' FROM q, heard, json_each(q.v, '$.alsoKeep') AS e
    WHERE e.value <> heard.a
    GROUP BY e.value
  )
INSERT INTO settings (key, value)
SELECT 'languages', json_object(
  'audio', (SELECT json_group_array(json_object('lang', lang, 'need', need)) FROM (SELECT lang, need FROM spoken ORDER BY pos)),
  'playsFirst', heard.a,
  'subtitles', CASE COALESCE(json_extract(q.v, '$.subtitles'), 'mine')
    WHEN 'none' THEN json_array()
    WHEN 'mine' THEN json_array(app.l)
    ELSE json_array(json_extract(q.v, '$.subtitles'))
  END,
  'extraLanguages', COALESCE(json_extract(q.v, '$.extraLanguages'), 'ask')
)
FROM q, heard, app
WHERE true
ON CONFLICT (key) DO NOTHING;

UPDATE settings
SET value = json_remove(value, '$.audio', '$.subtitles', '$.extraLanguages', '$.alsoKeep')
WHERE key = 'quality';
`
} satisfies Migration
