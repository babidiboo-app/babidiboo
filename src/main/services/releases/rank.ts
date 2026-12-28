// SPEC › Quality for Auto, Interactive list, TV Shows. Turns the releases found for a target into
// rows (best first) and the one row Auto takes.
import { musicLosslessAllowed, musicRankInEffect, RESOLUTIONS, type CodecProfile, type MusicGuess, type NearMiss, type OutsideLimits, type ReleaseRow, type Resolution, type Settings, type Trust } from '@shared/types'
import type { RawRelease } from '../indexers'
import { guessCodec, guessMusic, type CodecGuess } from './guess'
import { guessLanguages } from './languageGuess'
import { parseTitle } from './parse'
import { chanceOfSpeaking, codecFamily, codecFit, guessedCodecFit, languageFit, preferredFamily, seedersPoints, sizePoints, WEIGHTS, yearFit, type AskedSpoken, type CodecFamily } from './score'
import type { ParsedTitle, RankInput, RankResult, Ranked } from './types'

export const MIN_SEEDERS = 5
const MB = 1_000_000

/**
 * MB per minute of runtime, inclusive (SPEC › Quality for Auto, default numbers). Above `comfort` a copy still
 * passes, but Auto takes it only when no copy at or under `comfort` passes the hard limits.
 */
export const SIZE_LIMITS: Record<Resolution, { min: number; comfort: number; max: number }> = {
  '480p': { min: 2, comfort: 12, max: 12 },
  '720p': { min: 5, comfort: 25, max: 25 },
  '1080p': { min: 10, comfort: 60, max: 80 },
  '2160p': { min: 30, comfort: 180, max: 180 }
}

export function trustOf(seeders: number | null): Trust {
  const s = seeders ?? 0
  if (s >= 100) return 'veryPopular'
  if (s >= 20) return 'popular'
  if (s >= MIN_SEEDERS) return 'few'
  return 'risky'
}

export const TRUST_PIPS: Record<Trust, number> = { veryPopular: 3, popular: 2, few: 1, risky: 0 }

const CAMERA_SOURCES = new Set(['cam', 'telesync', 'tc', 'dvdscr', 'hdcam'])
const SD_SOURCES = new Set(['dvd', 'dvdrip', 'dvdscr', 'tvrip', 'vhsscr', 'ppvrip'])

function resolutionOf(parsed: ParsedTitle): string | undefined {
  if (parsed.resolution) return parsed.resolution
  if ((parsed.source && SD_SOURCES.has(parsed.source)) || (parsed.codec && codecFamily(parsed.codec) === 'legacy')) {
    return '480p'
  }
  return undefined
}

/**
 * Whether a TV release is about the target at all, and how many episodes it holds ('pack' = count them from the
 * seasons). What kind of copy it is (an episode's own copy, a pack…) is no sort key: the score alone weighs a pack
 * against an episode's own copy (SPEC › TV Shows — what Auto grabs).
 */
function tvEpisodes(target: RankInput['target'], parsed: ParsedTitle): number | 'pack' | null {
  const seasons = parsed.seasons ?? []
  const episodes = parsed.episodes ?? []
  const isPack = episodes.length === 0 && (seasons.length > 0 || parsed.complete === true)
  switch (target.kind) {
    case 'episode':
      if (episodes.length > 0) return seasons.includes(target.season) && episodes.includes(target.episode) ? episodes.length : null
      return isPack && (parsed.complete || seasons.includes(target.season)) ? 'pack' : null
    case 'season':
      // A single episode of the season counts too: a part to build the season from.
      if (episodes.length > 0) return seasons.includes(target.season) ? episodes.length : null
      return isPack && (parsed.complete || seasons.includes(target.season)) ? 'pack' : null
    case 'show':
      return isPack ? 'pack' : null
    default:
      return null
  }
}

/** The seasons a release names; a complete pack that names none holds every one. */
const seasonsHeld = (parsed: ParsedTitle, map: Readonly<Record<number, unknown>> | undefined): number[] =>
  parsed.complete && !parsed.seasons?.length ? Object.keys(map ?? {}).map(Number) : (parsed.seasons ?? [])

/** The mean length of the episodes a release holds, or null when none of them has a known length. */
function minutesHeld(parsed: ParsedTitle, map: RankInput['episodeMinutes']): number | null {
  const lengths = seasonsHeld(parsed, map).flatMap((s) => {
    const season = map?.[s] ?? {}
    return parsed.episodes?.length ? parsed.episodes.flatMap((e) => season[e] ?? []) : Object.values(season)
  })
  return lengths.length > 0 ? lengths.reduce((sum, n) => sum + n, 0) / lengths.length : null
}

/** Episodes a release holds, or null when unknown. */
function episodeCountOf(parsed: ParsedTitle, known: number | 'pack', map: RankInput['seasonEpisodes']): number | null {
  if (known !== 'pack') return known
  const seasons = seasonsHeld(parsed, map)
  if (!map || seasons.length === 0) return null
  let total = 0
  for (const s of seasons) {
    const n = map[s]
    if (n === undefined) return null
    total += n
  }
  return total > 0 ? total : null
}

function qualityLabel(parsed: ParsedTitle, resolution: string | undefined): { label: string; pips: number } {
  const hdr = (parsed.hdr?.length ?? 0) > 0
  switch (resolution) {
    case '2160p':
      return { label: hdr ? '4K HDR' : '4K', pips: hdr ? 5 : 4 }
    case '1080p':
      return { label: hdr ? '1080p HDR' : '1080p', pips: 3 }
    case '720p':
      return { label: hdr ? '720p HDR' : '720p', pips: 2 }
    case '480p':
      return { label: '480p', pips: 1 }
    default:
      return { label: 'Unknown', pips: 0 }
  }
}

const LOSSLESS_NAME = { flac: 'FLAC', alac: 'ALAC', wav: 'WAV', ape: 'APE' } as const

interface MusicKind {
  label: string
  pips: number
  lossless: boolean
  /** 0 = what the SPEC prefers (MP3 320 / AAC 256), 1 = lossless, 2 = acceptable lossy below that. */
  family: 0 | 1 | 2
  /** Below the 192 kbps floor, or no format in the name. */
  rejected: boolean
}

function musicKind(parsed: ParsedTitle): MusicKind {
  const format = parsed.audioFormat
  const rate = parsed.bitrateKbps
  if (format === 'flac' || format === 'alac' || format === 'wav' || format === 'ape') {
    return { label: `${LOSSLESS_NAME[format]} (lossless)`, pips: 5, lossless: true, family: 1, rejected: false }
  }
  if (!format) return { label: '', pips: 0, lossless: false, family: 2, rejected: true }
  const name = format === 'mp3' ? 'MP3' : format === 'aac' ? 'AAC' : 'Lossy'
  const label = rate ? `${name} ${rate}` : name
  const rejected = rate !== undefined && rate < 192
  const preferred = (format === 'mp3' && rate !== undefined && rate >= 320) || (format === 'aac' && rate !== undefined && rate >= 256)
  const pips = preferred ? 4 : rate !== undefined && rate >= 192 ? 3 : 1
  return { label, pips, lossless: false, family: preferred ? 0 : 2, rejected }
}

const GUESS_FAMILY: Record<MusicGuess, MusicKind['family']> = { mp3_320: 0, flac: 1, lossy: 2 }

/**
 * Whether the music settings let Auto offer a copy of this guessed format. MP3 and AAC need the MP3 way in the
 * person's order; FLAC is turned into MP3 unless lossless is allowed, and then it must be in the order itself.
 */
function guessAllowed(guess: MusicGuess, music: Settings['quality']['music']): boolean {
  const order = musicRankInEffect(music)
  return order.includes(guess === 'flac' && musicLosslessAllowed(music) ? 'flac' : 'mp3_320')
}

/**
 * The two "only" profiles are hard limits for Auto (Interactive still lists those copies, after the ones Auto may take).
 * HEVC copies are practically always named x265/HEVC/H.265 while many H.264 copies carry no codec
 * word at all, so "H.264 only" drops copies known to be HEVC (or AV1, which plays in even fewer places), and
 * "HEVC only" takes only copies known to be HEVC.
 */
function codecAllowed(profile: CodecProfile, family: CodecFamily): boolean {
  if (profile === 'compatibility') return family !== 'hevc' && family !== 'av1'
  if (profile === 'storage') return family === 'hevc'
  return true
}

/**
 * Whether a profile still lets Auto consider a copy whose name states no format, given our guess from its size.
 * A copy like that is never "confirmed": when it fits, it is an unsure one (see `askFirst`).
 * "H.264 only" drops it when we guess HEVC, "HEVC only" keeps it only when we guess HEVC; the other profiles keep it.
 */
function unlabelledAllowed(profile: CodecProfile, guess: CodecGuess | null): boolean {
  if (profile === 'compatibility') return guess?.codec !== 'hevc'
  if (profile === 'storage') return guess?.codec === 'hevc'
  return true
}

function sizeWindow(
  resolution: Resolution,
  runtimeMinutes: number,
  allowLossless: boolean,
  remux: boolean
): { min: number; comfort: number; max: number } {
  const limits = SIZE_LIMITS[resolution]
  // Opting into lossless video lifts the ceiling for the copies that need it.
  const lifted = allowLossless && remux
  return {
    min: limits.min * runtimeMinutes * MB,
    comfort: lifted ? Infinity : limits.comfort * runtimeMinutes * MB,
    max: lifted ? Infinity : limits.max * runtimeMinutes * MB
  }
}

interface Candidate {
  index: number
  release: RawRelease
  parsed: ParsedTitle
  trust: Trust
  /** Confirmed: it passes every hard limit and its name states its video format. Auto takes it without asking. */
  autoOk: boolean
  /**
   * Unsure: it passes every hard limit but its name states no format (video: we guess it, or cannot; music: we guess
   * it). Auto asks before taking it as the best, unless (video only) the person said to remember an answer.
   */
  askFirst: boolean
  /** Video: it would pass every hard limit but for these must-have spoken languages, which it lacks or most likely lacks (SPEC › What a copy speaks). */
  missing: string[]
  /** Sort keys, ascending. Video: the strict ones first, the score (negated) last; filled once the pool is scored. */
  keys: number[]
  /** Video: what the strict keys hold; the score decides among copies that tie on all of them. */
  strict: number[]
  /** Video: per-episode size, for the score's size part. */
  perEpisode: number | null
  /** Video: score parts that do not depend on the rest of the pool. */
  fixedScore: number
  score: number
  row: ReleaseRow
  /** TV: what one episode of it weighs; null for the rest, or when it cannot be told. */
  episodeBytes: number | null
  /** Video, not ok: it has the wanted sound and misses only on few sharers (1–4) and/or a size above the window. */
  nearMiss: NearMiss | null
  /** Video, not ok: the resolution and size limits it misses, when it passes everything else. */
  outside: OutsideLimits | null
}

/** Each resolution step away from the wanted one, for the copies outside the limits: more than sharers and size weigh together. */
const RESOLUTION_STEP = 2

/** The score of a copy outside the limits. A copy that states no resolution counts as the lowest one. */
function outsideScore(c: Candidate, limits: OutsideLimits): number {
  const steps = Math.abs(RESOLUTIONS.indexOf(c.row.resolution ?? '480p') - RESOLUTIONS.indexOf(limits.wanted))
  return c.score - RESOLUTION_STEP * steps
}

function tv(target: RankInput['target']): boolean {
  return target.kind === 'show' || target.kind === 'season' || target.kind === 'episode'
}

/**
 * What the copy's page said it speaks (indexers: `RawRelease.audioLanguages`) counts as if the name said it, but
 * only when the name itself is silent about sound: a name that states a language, MULTi or VOSTFR wins.
 */
function withPageLanguages(parsed: ParsedTitle, fromPage: string[] | undefined): ParsedTitle {
  if (!fromPage || fromPage.length === 0) return parsed
  if ((parsed.audioLanguages?.length ?? 0) > 0 || parsed.multiAudio || parsed.originalAudio) return parsed
  return { ...parsed, audioLanguages: fromPage, languages: fromPage }
}

/**
 * A copy that is not ok but comes close (SPEC › Quality for Auto › When nothing fits): it is known to speak every
 * must-have language, and it misses only on sharers (1 to MIN_SEEDERS − 1; nobody sharing is never close) and/or a
 * size above the window (too small or unknown is never close). Other sound languages beside the asked ones are
 * named, never a miss on their own. The caller has already checked everything else. `musts`: the must-have
 * languages, the one played first first; null when one of them cannot be told (the original, unknown).
 */
function nearMissOf(stated: string[] | null, seeders: number | null, sizeOk: boolean, tooBig: boolean, musts: string[] | null): NearMiss | null {
  const language = musts?.[0]
  if (!musts || language === undefined) return null
  const spoken = stated ?? []
  if (!musts.every((l) => spoken.includes(l))) return null
  const s = seeders ?? 0
  const fewSharers = s > 0 && s < MIN_SEEDERS
  if (s < MIN_SEEDERS && !fewSharers) return null
  if (!sizeOk && !tooBig) return null
  if (!fewSharers && !tooBig) return null
  return { language, fewSharers, tooBig, extraLanguages: spoken.filter((l) => !musts.includes(l)) }
}

function rankVideo(input: RankInput): Candidate[] {
  const { target, settings, runtimeMinutes } = input
  const video = settings.quality.video
  const custom = video.mode === 'custom'
  const allowLossless = custom && video.allowLossless
  const profile: CodecProfile = custom ? video.codecProfile : 'default'
  const preferred = preferredFamily(profile)
  // The languages asked for this search (Auto's question, else the saved ones); Interactive filters may replace the
  // spoken ones for a look at the list. 'original' is the title's language, null when TMDB does not say.
  const request = input.languages ?? settings.languages
  const originalLanguage = input.originalLanguage ?? null
  // 'original' and the same language named outright count once, as a must when either is.
  const asked: AskedSpoken[] = []
  for (const a of input.wants?.spoken ?? request.audio) {
    const lang = a.lang === 'original' ? originalLanguage : a.lang
    const had = asked.find((x) => x.lang === lang)
    if (!had) asked.push({ lang, need: a.need })
    else if (a.need === 'must') had.need = 'must'
  }
  const playsFirst = request.playsFirst === 'original' ? originalLanguage : request.playsFirst
  const mustLangs = asked.flatMap((a) => (a.need === 'must' && a.lang !== null ? [a.lang] : []))
  const musts = asked.some((a) => a.need === 'must' && a.lang === null)
    ? null
    : playsFirst !== null && mustLangs.includes(playsFirst)
      ? [playsFirst, ...mustLangs.filter((l) => l !== playsFirst)]
      : mustLangs
  const wanted: Resolution = input.wants?.resolution ?? (target.kind === 'movie' ? video.resolution.movies : video.resolution.tv)
  const usualRuntime = runtimeMinutes !== null && runtimeMinutes > 0 ? runtimeMinutes : null
  const isTv = tv(target)
  const out: Candidate[] = []

  input.releases.forEach((release, index) => {
    const parsed = withPageLanguages(parseTitle(release.title), release.audioLanguages)
    const version = parsed.version ?? 'standard'
    if (input.version && version !== input.version) return
    let episodes: number | null = 1
    const runtime = (isTv ? minutesHeld(parsed, input.episodeMinutes) : null) ?? usualRuntime
    if (isTv) {
      const held = tvEpisodes(target, parsed)
      if (held === null) return
      episodes = episodeCountOf(parsed, held, input.seasonEpisodes)
    } else if (target.kind === 'movie' && ((parsed.seasons?.length ?? 0) > 0 || (parsed.episodes?.length ?? 0) > 0)) {
      return
    }

    const resolution = resolutionOf(parsed)
    const trust = trustOf(release.seeders)
    const remux = parsed.remux === true
    const camera = parsed.source !== undefined && CAMERA_SOURCES.has(parsed.source)

    let sizeOk = true
    let tooBig = false
    // Passes, but above the comfortable size: ranked after every copy that is not (SPEC › Quality for Auto).
    let big = false
    if (runtime !== null) {
      if (release.sizeBytes === null || episodes === null) sizeOk = false
      else {
        const perEpisode = release.sizeBytes / episodes
        const w = sizeWindow(wanted, runtime, allowLossless, remux)
        sizeOk = perEpisode >= w.min && perEpisode <= w.max
        tooBig = perEpisode > w.max
        big = perEpisode > w.comfort
      }
    }

    // Everything but the sharers and the size: what a near miss must still pass.
    const shapeOk = resolution === wanted && !camera && !parsed.discImage && (!remux || allowLossless)
    const baseOk = shapeOk && sizeOk && trust !== 'risky'

    const family = codecFamily(parsed.codec)
    const perEpisode = release.sizeBytes === null ? null : release.sizeBytes / (episodes ?? 1)
    const guess =
      family === 'unknown'
        ? guessCodec({
            parsed,
            rawName: release.title,
            resolution: resolution as Resolution | undefined,
            perEpisodeBytes: perEpisode,
            runtimeMinutes: runtime
          })
        : null
    const sure = family !== 'unknown'
    const allowed = sure ? codecAllowed(profile, family) : unlabelledAllowed(profile, guess)
    // Known to lack a must-have language: Auto never takes it, the list still shows it.
    const named = parsed.audioLanguages ?? []
    const stated = parsed.originalAudio ? [...new Set([...named, ...(originalLanguage ? [originalLanguage] : [])])] : named.length > 0 ? named : null
    const languageGuess = stated ? null : guessLanguages({ parsed, siteLanguage: release.siteLanguage ?? null, originalLanguage })
    // A MULTi or Dual copy that names two languages or more has listed its sound tracks: nothing is left unnamed.
    const multiOriginal = parsed.multiAudio && !parsed.dualAudio && named.length === 1 && named[0] === 'fr' ? originalLanguage : null
    const sound = { stated, multiAudio: parsed.multiAudio === true && named.length < 2, multiOriginal, guess: languageGuess }
    const { fit, missingMust } = languageFit(asked, playsFirst, sound)
    // A silent copy (or a bare Dual) says nothing of a dub, and dubs are nearly always named: a must-have nothing
    // hints at is most likely not there, so Auto may only offer it. A bare MULTi may hold any dub.
    const silent = !stated && originalLanguage !== null && (!parsed.multiAudio || parsed.dualAudio === true)
    const missing = silent ? mustLangs.filter((l) => chanceOfSpeaking(l, sound) === 0) : missingMust
    const autoOk = baseOk && allowed && sure && missing.length === 0
    const askFirst = baseOk && allowed && !sure && missing.length === 0
    const nearMiss = autoOk || askFirst || !shapeOk || !allowed || !sure ? null : nearMissOf(stated, release.seeders, sizeOk, tooBig, musts)
    // Outside the resolution or size limits and nothing else. A size too small for the copy's own resolution is a
    // likely fake, and a size nobody can judge is no better: neither is offered.
    const offResolution = resolution !== wanted
    const believable =
      runtime === null || (perEpisode !== null && episodes !== null && perEpisode >= SIZE_LIMITS[(resolution as Resolution | undefined) ?? '480p'].min * runtime * MB)
    const episodeBytes = isTv && episodes !== null && perEpisode !== null ? Math.round(perEpisode) : null
    const outside: OutsideLimits | null =
      (offResolution || tooBig) && believable && trust !== 'risky' && !camera && !parsed.discImage && (!remux || allowLossless) && allowed && missing.length === 0
        ? {
            resolution: !offResolution ? null : resolution === undefined ? 'unstated' : 'other',
            wanted,
            tooBig,
            episodeBytes,
            formatUnstated: !sure
          }
        : null
    const hdrKey = wanted === '2160p' && (parsed.hdr?.length ?? 0) === 0 ? 1 : 0
    const losslessKey = allowLossless && !remux ? 1 : 0
    const fixedScore =
      WEIGHTS.codec * (guess ? guessedCodecFit(guess.codec, guess.confidence, preferred) : codecFit(family, preferred)) +
      seedersPoints(release.seeders) +
      WEIGHTS.audio * fit +
      (input.years ? WEIGHTS.year * yearFit(parsed.year, input.years.main, input.years.known) : 0)

    const { label, pips } = qualityLabel(parsed, resolution)
    out.push({
      index,
      release,
      parsed,
      trust,
      autoOk,
      askFirst,
      missing: baseOk && allowed ? missing : [],
      keys: [],
      // Near misses sit right under the copies Auto may take, above every other copy (dubs included).
      strict: [autoOk || askFirst ? 0 : nearMiss ? 1 : 2, resolution === wanted ? 0 : 1, big ? 1 : 0, hdrKey, losslessKey],
      perEpisode,
      episodeBytes,
      fixedScore,
      score: 0,
      row: {
        id: `r${index}`,
        media: 'video',
        source: 'torrent',
        qualityLabel: label,
        codec: family === 'hevc' || family === 'h264' || family === 'av1' ? family : null,
        qualityPips: pips,
        guessedCodec: guess,
        smallerFile: family === 'hevc' || family === 'av1',
        becomesMp3: false,
        sizeBytes: release.sizeBytes,
        languages: stated && stated.length > 0 ? stated : null,
        languageGuess,
        resolution: RESOLUTIONS.find((r) => r === resolution) ?? null,
        missingMust,
        trust,
        trustPips: TRUST_PIPS[trust],
        best: false,
        downloaded: input.downloadedNames.has(release.title),
        rawName: release.title,
        site: release.site,
        version
      },
      nearMiss,
      outside
    })
  })
  scoreVideo(out)
  return out
}

/** Adds the size part, which compares each copy with the middle of what was found, then builds the sort keys. */
function scoreVideo(candidates: Candidate[]): void {
  const sizes = candidates.flatMap((c) => (c.perEpisode === null ? [] : [c.perEpisode])).sort((a, b) => a - b)
  const reference = sizes.length === 0 ? null : (sizes[Math.floor((sizes.length - 1) / 2)] ?? null)
  for (const c of candidates) {
    c.score = c.fixedScore + sizePoints(c.perEpisode, reference)
    c.keys = [...c.strict, -c.score]
  }
}

function rankMusic(input: RankInput): Candidate[] {
  const music = input.settings.quality.music
  const allowLossless = musicLosslessAllowed(music)
  const ranking = music.mode === 'custom' ? music.rank : []
  const flacAt = ranking.indexOf('flac')
  const mp3At = ranking.indexOf('mp3_320')
  const losslessFirst = allowLossless && flacAt !== -1 && (mp3At === -1 || flacAt < mp3At)
  const familyTier = (family: 0 | 1 | 2): number => {
    if (family === 2) return 2
    if (family === 1) return losslessFirst ? 0 : 1
    return losslessFirst ? 1 : 0
  }
  const out: Candidate[] = []

  input.releases.forEach((release, index) => {
    const parsed = parseTitle(release.title)
    const kind = musicKind(parsed)
    const trust = trustOf(release.seeders)
    const autoOk = !kind.rejected && trust !== 'risky'
    const guess = guessMusic({ parsed, sizeBytes: release.sizeBytes, seconds: input.musicSeconds?.(release.title) ?? null })
    const askFirst = guess !== null && trust !== 'risky' && guessAllowed(guess, music)
    out.push({
      index,
      release,
      parsed,
      trust,
      autoOk,
      askFirst,
      missing: [],
      strict: [],
      perEpisode: null,
      episodeBytes: null,
      fixedScore: 0,
      score: 0,
      keys: [
        // A copy that states its format always comes before one we only guess.
        autoOk ? 0 : askFirst ? 1 : 2,
        kind.rejected ? 1 : 0,
        familyTier(askFirst ? GUESS_FAMILY[guess] : kind.family),
        -TRUST_PIPS[trust],
        release.sizeBytes ?? Infinity,
        -(release.seeders ?? 0)
      ],
      row: {
        id: `r${index}`,
        media: 'music',
        source: 'torrent',
        qualityLabel: kind.label,
        codec: null,
        guessedCodec: null,
        ...(guess ? { guessedMusic: guess } : {}),
        qualityPips: kind.pips,
        smallerFile: false,
        becomesMp3: kind.lossless && !allowLossless,
        sizeBytes: release.sizeBytes,
        languages: null,
        languageGuess: null,
        resolution: null,
        missingMust: [],
        trust,
        trustPips: TRUST_PIPS[trust],
        best: false,
        downloaded: input.downloadedNames.has(release.title),
        rawName: release.title,
        site: release.site,
        version: null
      },
      nearMiss: null,
      outside: null
    })
  })
  return out
}

function compare(a: Candidate, b: Candidate): number {
  const length = Math.max(a.keys.length, b.keys.length)
  for (let i = 0; i < length; i++) {
    const x = a.keys[i] ?? 0
    const y = b.keys[i] ?? 0
    if (x !== y) return x < y ? -1 : 1
  }
  return a.index - b.index
}

export function rank(input: RankInput): RankResult {
  const music = input.target.kind === 'song' || input.target.kind === 'album'
  const candidates = music ? rankMusic(input) : rankVideo(input)
  candidates.sort(compare)
  const rows: Ranked[] = candidates.map((c) => ({
    release: c.release,
    parsed: c.parsed,
    row: c.row,
    score: c.score,
    askFirst: c.askFirst,
    ok: c.autoOk || c.askFirst,
    missing: c.missing,
    episodeBytes: c.episodeBytes,
    ...(c.outside ? { outside: { limits: c.outside, score: outsideScore(c, c.outside) } } : {})
  }))
  // The best score among the copies Auto may take, an unsure one included; `safe` is the best of the confirmed ones.
  const first = candidates[0]
  const best = first && (first.autoOk || first.askFirst) ? (rows[0] ?? null) : null
  const safeAt = candidates.findIndex((c) => c.autoOk)
  const safe = safeAt === -1 ? null : (rows[safeAt] ?? null)
  if (best) best.row.best = true
  // Nothing Auto may take, yet some copies failed on language alone: what they speak, for the "No good match" reason.
  const refused = best ? [] : candidates.filter((c) => c.missing.length > 0)
  const spoken = refused.flatMap((c) => c.row.languages ?? [])
  // Nothing Auto may take: the closest copy with the wanted sound, to offer instead (the first near miss is the best scored).
  const closeAt = best ? -1 : candidates.findIndex((c) => c.nearMiss !== null)
  const close = closeAt === -1 ? undefined : candidates[closeAt]
  const nearMiss = close?.nearMiss && rows[closeAt] ? { row: rows[closeAt], nearMiss: close.nearMiss } : null
  return { rows, best, safe, wrongLanguages: [...new Set(spoken)], nearMiss }
}
