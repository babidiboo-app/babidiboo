// Every user choice. Set in first-run setup, editable in Settings (SPEC L11-19, L98-107).
// Secrets (debrid key, TMDB key, Fanart.tv key, site passwords) are NOT here: they live encrypted
// in the `secrets` table and the renderer only learns whether each one is set.
import type { AlbumKind, BrowseSort, SongKind } from './music'
import { DEFAULT_HIDDEN_ALBUM_KINDS, DEFAULT_HIDDEN_SONG_KINDS } from './music'
import type { DebridServiceId } from './downloads'

export const LANGUAGES = ['en', 'fr', 'de', 'nl'] as const
export type Language = (typeof LANGUAGES)[number]

export type Resolution = '480p' | '720p' | '1080p' | '2160p'
export const RESOLUTIONS: readonly Resolution[] = ['480p', '720p', '1080p', '2160p']

export type MusicSource = 'youtubeMusic' | 'mp3_320' | 'flac'

/**
 * Which video formats Auto may take, and which it takes first (SPEC › Video format profiles).
 * compatibility = H.264 only, storage = HEVC only (each excludes the other format),
 * default = both, H.264 first, preferStorage = both, HEVC first.
 */
export const CODEC_PROFILES = ['compatibility', 'storage', 'default', 'preferStorage'] as const
export type CodecProfile = (typeof CODEC_PROFILES)[number]

/**
 * Which language the person wants to hear in a film or show (SPEC › Audio language).
 * 'original' = the language it was made in; the others are the languages release names can say.
 */
export const AUDIO_LANGUAGES = ['en', 'fr', 'de', 'nl', 'es', 'it'] as const
export type AudioLanguage = (typeof AUDIO_LANGUAGES)[number]
export const AUDIO_PREFERENCES = ['original', ...AUDIO_LANGUAGES] as const
export type AudioPreference = (typeof AUDIO_PREFERENCES)[number]

/** How much a spoken language matters: 'must' = Auto never takes a copy known to lack it, 'nice' = kept and preferred. */
export const LANGUAGE_NEEDS = ['must', 'nice'] as const
export type LanguageNeed = (typeof LANGUAGE_NEEDS)[number]

/** One spoken language the person wants ('original' = the language the film or show was made in). */
export interface SpokenLanguage {
  lang: AudioPreference
  need: LanguageNeed
}

/**
 * The languages one download is for (SPEC › Audio language): the spoken ones (never empty, no language twice),
 * the one players start with (one of `audio`), and the subtitles to keep, preferred order (never required: a copy
 * without them is still taken).
 */
export interface LanguageRequest {
  audio: SpokenLanguage[]
  playsFirst: AudioPreference
  subtitles: AudioLanguage[]
}

/** Why a language request cannot be saved, or null when it is fine. Shared by the IPC schema and the settings service. */
export function languageRequestProblem(r: LanguageRequest): string | null {
  if (r.audio.length === 0) return 'at least one spoken language is needed'
  const langs = r.audio.map((a) => a.lang)
  if (new Set(langs).size !== langs.length) return 'a spoken language is listed twice'
  if (!langs.includes(r.playsFirst)) return 'the language played first must be one of the spoken languages'
  if (new Set(r.subtitles).size !== r.subtitles.length) return 'a subtitle language is listed twice'
  return null
}

/** The saved languages: the request every download starts from, plus how Auto and finished downloads behave. */
export interface LanguageSettings extends LanguageRequest {
  /** Auto asks which languages before it searches. Default on. */
  askBeforeAuto: boolean
  /** Asked about extra languages when a download finishes, or never. Default 'ask'. */
  extraLanguages: ExtraLanguageChoice
}

/**
 * What happens when a finished film or episode holds languages beyond the wanted ones, or tracks without a clear
 * name (SPEC › Keeping only some languages): 'ask' = a window asks as soon as it finishes (default), 'never' = the
 * files are left exactly as they are.
 */
export const EXTRA_LANGUAGE_CHOICES = ['ask', 'never'] as const
export type ExtraLanguageChoice = (typeof EXTRA_LANGUAGE_CHOICES)[number]

/**
 * What Auto does when the best video copy does not state its format (SPEC › When the format is unsure):
 * 'ask' (default) shows the choice; 'confirmed' always takes the best copy that states it; 'best' always takes the best copy.
 */
export const UNSURE_CHOICES = ['ask', 'confirmed', 'best'] as const
export type UnsureChoice = (typeof UNSURE_CHOICES)[number]

export type SeedingMode = 'default' | 'forever' | 'off'

export interface Settings {
  language: Language
  /**
   * "Titles and posters": true = movies and TV shows carry their original title and poster (unless the
   * original is not written in the Latin alphabet, then the app language's), false = all in the app language.
   */
  originalTitles: boolean
  folders: { movies: string; tv: string; music: string; books: string }
  /** Torrent by default: it works with no outside account. Setup saves the choice, so this only reaches a fresh copy. */
  downloadMethod: 'torrent' | 'debrid'
  debrid: {
    service: DebridServiceId
    /** Last successful key check: drives "Connected to <Service> as <user>, premium until <date>". */
    account: { username: string; premiumUntil: string | null; checkedAt: string } | null
  }
  sites: {
    /** "Use our recommended sites". On by default (skipping the step = same). */
    useRecommended: boolean
  }
  /** Spoken languages and subtitles for films and shows (SPEC › Audio language). */
  languages: LanguageSettings
  quality: {
    /** What Auto does when its best video copy does not state its format. Default 'ask'. */
    unsure: UnsureChoice
    video: {
      mode: 'default' | 'custom'
      /** Customize only: the video format profile. Use defaults always means 'default'. */
      codecProfile: CodecProfile
      /** Customize only: allow remux / lossless video. */
      allowLossless: boolean
      resolution: { movies: Resolution; tv: Resolution }
    }
    music: {
      mode: 'default' | 'custom'
      allowLossless: boolean
      /** Use defaults only: try shared copies (MP3 320) before YouTube Music, or the other way round. */
      first: 'torrent' | 'youtube'
      /** Ranked sources; 'flac' present only when allowLossless. */
      rank: MusicSource[]
    }
  }
  seeding: {
    mode: SeedingMode
    hiddenCapLossyGB: number
    hiddenCapLosslessGB: number
  }
  /** Direct torrent downloads only. */
  torrent: {
    /** Warn before a torrent starts when this computer does not seem to be behind a VPN. */
    vpnWarning: boolean
  }
  books: {
    /** Ask for a Z-Library login when its downloads are used up for today; false after "Don't ask again". */
    askZlibraryLogin: boolean
  }
  startAtLogin: boolean
  showMessageBar: boolean
  /**
   * The window offering the sites for one kind of thing (Anime → Nyaa) was shown, or never needs to be:
   * finishing setup sets it, so only people whose setup ended before release 0.1.12 see that window, once.
   */
  contentSitesOffered: boolean
  /**
   * The one-time window offering to tidy the films and episodes downloaded before 0.1.16 was answered, or never
   * needs to be: finishing setup sets it (nothing is downloaded yet).
   */
  tracksLibraryOffered: boolean
  artistView: {
    sort: { albums: BrowseSort; songs: BrowseSort }
    hidden: { albums: AlbumKind[]; songs: SongKind[] }
  }
}

export type DeepPartial<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T

export type SettingsPatch = DeepPartial<Settings>

/** Folder defaults are platform paths, so the settings service passes them in. */
export function defaultSettings(folders: Settings['folders']): Settings {
  return {
    language: 'en',
    originalTitles: true,
    folders,
    downloadMethod: 'torrent',
    debrid: { service: 'alldebrid', account: null },
    sites: { useRecommended: true },
    languages: {
      audio: [{ lang: 'original', need: 'must' }],
      playsFirst: 'original',
      subtitles: ['en'],
      askBeforeAuto: true,
      extraLanguages: 'ask'
    },
    quality: {
      unsure: 'ask',
      video: {
        mode: 'default',
        codecProfile: 'default',
        allowLossless: false,
        resolution: { movies: '1080p', tv: '1080p' }
      },
      music: { mode: 'default', allowLossless: false, first: 'torrent', rank: [...DEFAULT_MUSIC_RANK.torrent] }
    },
    seeding: { mode: 'default', hiddenCapLossyGB: 2, hiddenCapLosslessGB: 5 },
    torrent: { vpnWarning: true },
    books: { askZlibraryLogin: true },
    startAtLogin: false,
    showMessageBar: true,
    contentSitesOffered: false,
    tracksLibraryOffered: false,
    artistView: {
      sort: { albums: 'popular', songs: 'popular' },
      hidden: { albums: [...DEFAULT_HIDDEN_ALBUM_KINDS], songs: [...DEFAULT_HIDDEN_SONG_KINDS] }
    }
  }
}

/**
 * Lossless music counts only in Customize: while the music quality is Use defaults, a stored
 * allowLossless flag is ignored everywhere (ranking, finishing, hidden-folder cap).
 */
export function musicLosslessAllowed(music: Pick<Settings['quality']['music'], 'mode' | 'allowLossless'>): boolean {
  return music.mode === 'custom' && music.allowLossless
}

/** The music orders Use defaults stands for, by which way goes first (shared copies first by default). */
export const DEFAULT_MUSIC_RANK: Readonly<Record<Settings['quality']['music']['first'], readonly MusicSource[]>> = {
  torrent: ['mp3_320', 'youtubeMusic'],
  youtube: ['youtubeMusic', 'mp3_320']
}

/** The order the music ways are tried in: the user's only in Customize, a stored one is ignored in Use defaults. */
export function musicRankInEffect(music: Pick<Settings['quality']['music'], 'mode' | 'first' | 'rank'>): readonly MusicSource[] {
  return music.mode === 'custom' ? music.rank : DEFAULT_MUSIC_RANK[music.first]
}

/** Secrets the renderer may set (never read back). Site credentials go through indexers.saveAccount. */
export type SecretName = 'debridKey' | 'tmdbKey' | 'fanartKey'
export const SECRET_NAMES: readonly SecretName[] = ['debridKey', 'tmdbKey', 'fanartKey']
