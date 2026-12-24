// Deciding whether a YouTube Music track is the same recording as the one the catalogue lists
// (SPEC "Music — where it comes from": tolerated differences, strict versions, length rule).
import { typoGap } from '@shared/fuzzy'

export interface WantedTrack {
  artist: string
  title: string
  album: string
  /** null when the catalogue does not know the length: the length rule is then skipped. */
  durationSeconds: number | null
}

/** One YouTube Music result, as read from a search or album answer. */
export interface Candidate {
  videoId: string
  title: string
  /** Artist names as printed, "A & B" or "A, B". Empty when the answer carried none (album pages). */
  artist: string
  /** null on album pages (the album is the page itself). */
  album: string | null
  durationSeconds: number | null
  /** True for the official audio track ("song"), false for an uploaded video. */
  isSong: boolean
}

/**
 * The length rule: within 5 seconds or 3 %, whichever is looser. On the wanted album's own page
 * (`albumKnown`) the title already names that album's track, so only a clearly different length
 * counts against it: within 15 seconds or 10 %. Catalogue and YouTube often disagree there by a
 * hidden outro or silence (Rihanna "Close to You": 238 s listed, 224 s on YouTube Music).
 */
export function lengthsAgree(wanted: number, found: number, albumKnown = false): boolean {
  const [seconds, share] = albumKnown ? [15, 0.1] : [5, 0.03]
  return Math.abs(wanted - found) <= Math.max(seconds, wanted * share)
}

/** Lower case, no accents, apostrophes of every shape dropped, other punctuation = one space. */
export function normalize(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’‘`´ʼ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

const TOLERATED_GROUP: RegExp[] = [
  /^(feat|ft|featuring)\b/,
  /^radio (edit|mix)$/,
  /^(\d{4} )?(digital )?remaster(ed)?( \d{4})?( version)?$/,
  /^(album|original) version$/,
  /^remaster(ed)? (\d{4})$/
]

const isTolerated = (group: string): boolean => {
  const n = normalize(group)
  return TOLERATED_GROUP.some((pattern) => pattern.test(n))
}

/**
 * The title with the details that do not change the recording removed: "feat. …", "Radio Edit",
 * "Remastered", "Album Version", and the artist's name in front ("Einaudi: Nuvole Bianche").
 * Everything else stays and so counts against a match.
 */
export function coreTitle(title: string, artist: string): string {
  let text = title
  // Bracketed groups and " - …" tails: drop the tolerated ones, keep the words of the others.
  text = text.replace(/[([{]([^)\]}]*)[)\]}]/g, (_all, inner: string) => (isTolerated(inner) ? ' ' : ` ${inner} `))
  const [head = '', ...tails] = text.split(/\s+[-–—]\s+/)
  text = [head, ...tails.filter((tail) => !isTolerated(tail))].join(' ')
  text = text.replace(/\b(feat|ft|featuring)\b\.?.*$/i, ' ')
  text = text.replace(/\bradio (edit|mix)\b/gi, ' ').replace(/\b(\d{4} )?remaster(ed)?( \d{4})?\b/gi, ' ')
  const prefixed = /^([^:]{1,60}):\s*(.+)$/.exec(text)
  if (prefixed) {
    const artistWords = new Set(normalize(artist).split(' '))
    const prefixWords = normalize(prefixed[1] ?? '')
      .split(' ')
      .filter(Boolean)
    if (prefixWords.length > 0 && prefixWords.every((word) => artistWords.has(word))) text = prefixed[2] ?? ''
  }
  return normalize(text)
}

const VERSION_WORDS: [string, RegExp][] = [
  ['live', /\blive\b/],
  ['acoustic', /\bacoustic\b/],
  ['remix', /\b(remix|remixes|remixed|rmx)\b/],
  ['demo', /\bdemos?\b/],
  ['sped up', /\b(sped|speed|speeded) up\b/],
  ['slowed', /\bslowed\b/],
  ['nightcore', /\bnightcore\b/],
  ['instrumental', /\binstrumental\b/],
  ['karaoke', /\bkaraoke\b/],
  ['version', /\bversion\b/]
]

/** The "other version" words found in a piece of text. */
export function versionWords(text: string): Set<string> {
  const n = normalize(text.replace(/\b(album|original) version\b/gi, ' '))
  return new Set(VERSION_WORDS.filter(([, pattern]) => pattern.test(n)).map(([word]) => word))
}

/** The leader's own unnamed backing band, once its "his / her / their" is cut: "(famous) orchestra", "trio". */
const BACKING_BAND = /\b(orchestra|band|trio|quartet|quintet|sextet|septet|octet|all stars)$/

/**
 * The names of an artist credit, lead first. A leader's backing credit is read as the leader's:
 * "and His Orchestra" adds no name, "and His Gramercy Five" names "Gramercy Five" (MusicBrainz
 * "Artie Shaw and His Gramercy Five" = YouTube "Artie Shaw and His Orchestra & Gramercy Five").
 */
export function artistNames(text: string): string[] {
  const out: string[] = []
  // Split on the raw text: normalize() would turn "," into a space.
  for (const part of text.split(/\s*(?:,|;|&|\band\b|\bx\b|\bfeat\.?|\bft\.?|\bfeaturing\b)\s*/i)) {
    const normalized = normalize(part)
    const backing = /^(his|her|their) (.+)$/.exec(normalized)
    const name = backing ? (BACKING_BAND.test(backing[2] ?? '') ? '' : (backing[2] ?? '')) : normalized
    if (name && !out.includes(name)) out.push(name)
  }
  return out
}

/** Same artist(s): every name of one side appears on the other side, give or take a spelling slip. */
export function artistsAgree(wanted: string, found: string): boolean {
  const a = artistNames(wanted)
  const b = artistNames(found)
  if (a.length === 0 || b.length === 0) return false
  const subset = (small: string[], big: string[]): boolean => small.every((name) => big.some((other) => typoGap(other, name) !== null))
  return subset(a, b) || subset(b, a)
}

/**
 * The title as compared. On the wanted album's own page a leading article is ignored too, where
 * catalogue typos like "A Man I Love" for "The Man I Love" show up and the length rule still has to hold.
 */
function titleKey(title: string, artist: string, albumKnown: boolean): string {
  const core = coreTitle(title, artist)
  return albumKnown ? core.replace(/^(a|an|the) /, '') : core
}

/** Does this candidate pass every rule? `albumKnown` = the candidate comes from the wanted album's own page. */
export function isSameRecording(wanted: WantedTrack, candidate: Candidate, albumKnown = false): boolean {
  if (candidate.artist && !artistsAgree(wanted.artist, candidate.artist)) return false
  const found = titleKey(candidate.title, wanted.artist, albumKnown)
  const asked = titleKey(wanted.title, wanted.artist, albumKnown)
  if (typoGap(found, asked) === null) return false
  // A spelling slip is tolerated, another version is not: "Numb (Live)" against "Numb".
  const titleVersions = versionWords(asked)
  for (const word of versionWords(found)) if (!titleVersions.has(word)) return false
  if (!albumKnown && candidate.album !== null) {
    // A track filed on a live/remix/demo/"… version" album is another version of the song.
    const allowed = versionWords(wanted.album)
    for (const word of versionWords(candidate.album)) if (!allowed.has(word)) return false
  }
  if (wanted.durationSeconds !== null && candidate.durationSeconds !== null)
    if (!lengthsAgree(wanted.durationSeconds, candidate.durationSeconds, albumKnown)) return false
  return true
}

/** The best passing candidate: the wanted album first, official audio over videos, closest length, then search order. */
export function pickCandidate(wanted: WantedTrack, candidates: Candidate[], albumKnown = false): Candidate | null {
  const wantedAlbum = normalize(wanted.album)
  const scored = candidates
    .map((candidate, order) => ({ candidate, order }))
    .filter(({ candidate }) => isSameRecording(wanted, candidate, albumKnown))
    .map(({ candidate, order }) => ({
      candidate,
      order,
      sameAlbum: candidate.album !== null && typoGap(normalize(candidate.album), wantedAlbum) !== null ? 0 : 1,
      official: candidate.isSong ? 0 : 1,
      gap:
        wanted.durationSeconds !== null && candidate.durationSeconds !== null
          ? Math.abs(wanted.durationSeconds - candidate.durationSeconds)
          : 0
    }))
  scored.sort((a, b) => a.sameAlbum - b.sameAlbum || a.official - b.official || a.gap - b.gap || a.order - b.order)
  return scored[0]?.candidate ?? null
}

/**
 * A song known by its names only (an imported line the music catalog does not list), from a song search:
 * the same rules, the album only preferred. Without a length to check, a spelling slip is not enough: the
 * title must be the same once the tolerated details are dropped, and the result must name its artist.
 */
export function pickByName(wanted: WantedTrack, candidates: Candidate[]): Candidate | null {
  if (wanted.durationSeconds !== null) return pickCandidate(wanted, candidates)
  const asked = coreTitle(wanted.title, wanted.artist)
  return pickCandidate(
    wanted,
    candidates.filter((c) => c.artist !== '' && typoGap(coreTitle(c.title, wanted.artist), asked) === 0)
  )
}

/** "3:08" or "1:02:03" → seconds; null when it is not a length. */
export function parseClock(text: string): number | null {
  if (!/^\d{1,2}(:\d{2}){1,2}$/.test(text.trim())) return null
  return text
    .trim()
    .split(':')
    .reduce((total, part) => total * 60 + Number(part), 0)
}
