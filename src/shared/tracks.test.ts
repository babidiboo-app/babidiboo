import { describe, expect, it } from 'vitest'
import { canKeep, clearName, defaultKeep, firstAudio, inferLanguages, needsClearNames, normalLanguage, resolveLanguageRequest, wantedLanguages } from './tracks'
import type { AudioLanguage, AudioPreference, LanguageRequest, MediaTrack } from './types'

const track = (index: number, kind: MediaTrack['kind'], language: string | null, extra: Partial<MediaTrack> = {}): MediaTrack => ({
  index, kind, language, codec: 'x', title: null, channels: null, default: false, forced: false, ...extra
})

// Bojack Unbound as Nyaa had it: Japanese and Italian sound, English and forced Italian subtitles.
const bojack = [
  track(0, 'video', null),
  track(1, 'audio', 'ja', { default: true }),
  track(2, 'audio', 'it'),
  track(3, 'subtitle', 'en'),
  track(4, 'subtitle', 'it', { forced: true }),
  track(5, 'attachment', null)
]
/** One must language played first, then nice ones. */
const ask = (first: AudioPreference, subtitles: AudioLanguage[] = [], nice: AudioLanguage[] = []): LanguageRequest => ({
  audio: [{ lang: first, need: 'must' }, ...nice.map((lang) => ({ lang, need: 'nice' as const }))],
  playsFirst: first,
  subtitles
})
const originalEn = wantedLanguages(ask('original', ['en']), 'ja')

describe('normalLanguage', () => {
  it('turns the three-letter codes files use into two letters, and "not said" into null', () => {
    expect(['jpn', 'fre', 'fra', 'ger', 'ITA', 'en-US'].map(normalLanguage)).toEqual(['ja', 'fr', 'fr', 'de', 'it', 'en'])
    expect(['und', 'zxx', '', null].map(normalLanguage)).toEqual([null, null, null, null])
  })
})

describe('defaultKeep', () => {
  it('original sound plus subtitles in my language; the forced ones of a dropped dub go too', () => {
    expect(defaultKeep(bojack, originalEn)).toEqual([1, 3])
  })

  it('keeps forced subtitles of a spoken language that stays', () => {
    const tracks = [track(0, 'video', null), track(1, 'audio', 'it'), track(2, 'audio', 'ja'), track(3, 'subtitle', 'it', { forced: true })]
    expect(defaultKeep(tracks, wantedLanguages(ask('it'), 'ja'))).toEqual([1, 3])
  })

  it('never drops sound it cannot judge: no track in the wanted language keeps every one, unnamed tracks stay', () => {
    const noJapanese = [track(1, 'audio', 'en'), track(2, 'audio', 'fr')]
    expect(defaultKeep(noJapanese, originalEn)).toEqual([1, 2])
    expect(defaultKeep([track(1, 'audio', 'ja'), track(2, 'audio', null), track(3, 'audio', 'it')], originalEn)).toEqual([1, 2])
    // Unknown original language: every sound stays, and with it the forced Italian lines.
    expect(defaultKeep(bojack, wantedLanguages(ask('original'), null))).toEqual([1, 2, 4])
    // The same with French as a nice extra: the original still cannot be judged, so nothing is dropped.
    expect(defaultKeep(bojack, wantedLanguages(ask('original', [], ['fr']), null))).toEqual([1, 2, 4])
  })

  it('subtitles that do not say their language stay only when subtitles are wanted', () => {
    const tracks = [track(1, 'audio', 'ja'), track(2, 'subtitle', null)]
    expect(defaultKeep(tracks, originalEn)).toEqual([1, 2])
    expect(defaultKeep(tracks, { audio: 'ja', alsoAudio: [], unknownOriginal: false, subtitles: [] })).toEqual([1])
  })

  it('keeps every spoken language asked for when the file has it, the one played first included', () => {
    // Original version plus French: a Japanese film with French, German and Italian sound keeps Japanese and French.
    const tracks = [track(0, 'video', null), track(1, 'audio', 'ja'), track(2, 'audio', 'fr'), track(3, 'audio', 'de'), track(4, 'audio', 'it')]
    const mine = wantedLanguages(ask('original', [], ['fr']), 'ja')
    expect(mine).toEqual({ audio: 'ja', alsoAudio: ['fr'], unknownOriginal: false, subtitles: [] })
    expect(defaultKeep(tracks, mine)).toEqual([1, 2])
    // Someone who always wants French keeps French alone.
    expect(defaultKeep(tracks, wantedLanguages(ask('fr'), 'ja'))).toEqual([2])
  })

  it('keeps every subtitle language asked for', () => {
    const tracks = [track(1, 'audio', 'ja'), track(2, 'subtitle', 'en'), track(3, 'subtitle', 'fr'), track(4, 'subtitle', 'de')]
    expect(defaultKeep(tracks, wantedLanguages(ask('original', ['fr', 'en']), 'ja'))).toEqual([1, 2, 3])
  })
})

describe('resolveLanguageRequest', () => {
  it('puts the original as the title’s own language, a language listed twice once, as a must when either was', () => {
    const request: LanguageRequest = { audio: [{ lang: 'fr', need: 'nice' }, { lang: 'original', need: 'must' }], playsFirst: 'original', subtitles: ['en'] }
    expect(resolveLanguageRequest(request, 'fre')).toEqual({ audio: [{ lang: 'fr', need: 'must' }], playsFirst: 'fr', subtitles: ['en'] })
  })

  it('leaves the original as it is when the title’s language is unknown or not one the app names', () => {
    const request = ask('original', [], ['fr'])
    expect(resolveLanguageRequest(request, null)).toEqual(request)
    expect(resolveLanguageRequest(request, 'ja')).toEqual(request)
  })
})

describe('canKeep', () => {
  it('needs one spoken language, only choosable tracks of this file, and something dropped', () => {
    expect(canKeep(bojack, [1, 3])).toBe(true)
    expect(canKeep(bojack, [3])).toBe(false)
    expect(canKeep(bojack, [0, 1])).toBe(false)
    expect(canKeep(bojack, [1, 9])).toBe(false)
    expect(canKeep(bojack, [1, 2, 3, 4])).toBe(false)
    // Keeping everything is a change when the tracks get clear names.
    expect(canKeep(bojack, [1, 2, 3, 4], true)).toBe(true)
  })

  it('a file without sound may drop subtitles alone', () => {
    expect(canKeep([track(0, 'video', null), track(1, 'subtitle', 'en'), track(2, 'subtitle', 'it')], [1])).toBe(true)
  })
})

describe('inferLanguages', () => {
  const unnamed = [track(0, 'video', null), track(1, 'audio', null), track(2, 'audio', null), track(3, 'subtitle', null)]

  it('gives unlabelled spoken tracks the languages the release names, in order, when they are exactly as many', () => {
    // "Show.S01E01.[FR-JA].mkv" with two unlabelled sound tracks.
    const out = inferLanguages(unnamed, ['fr', 'ja'])
    expect(out.map((t) => [t.language, t.inferred ?? false])).toEqual([[null, false], ['fr', true], ['ja', true], [null, false]])
  })

  it('leaves them alone when the count does not match or the release says nothing', () => {
    expect(inferLanguages(unnamed, ['fr']).map((t) => t.language)).toEqual([null, null, null, null])
    expect(inferLanguages(unnamed, null).map((t) => t.language)).toEqual([null, null, null, null])
  })

  it('only counts the languages no labelled track already speaks', () => {
    const tracks = [track(1, 'audio', 'en'), track(2, 'audio', null)]
    expect(inferLanguages(tracks, ['en', 'fr']).map((t) => t.language)).toEqual(['en', 'fr'])
  })
})

describe('clear names', () => {
  it('names a track by its language, channels and what its old name said it is', () => {
    expect(clearName(track(1, 'audio', 'en', { channels: '5.1(side)' }), 'en')).toBe('English 5.1')
    expect(clearName(track(1, 'audio', 'en', { channels: 'stereo', title: 'Director commentary AC3' }), 'en')).toBe('English 2.0 – Commentary')
    expect(clearName(track(2, 'audio', 'ja', { channels: 'stereo' }), 'fr')).toBe('Japonais 2.0')
    expect(clearName(track(3, 'subtitle', 'fr', { forced: true }), 'en')).toBe('French – Forced')
    expect(clearName(track(4, 'subtitle', 'en', { title: 'English SDH' }), 'en')).toBe('English – SDH')
    expect(clearName(track(5, 'audio', null, { title: 'Track 1' }), 'en')).toBeNull()
  })

  it('asks to rename when a language was found from the release, or a name is release jargon', () => {
    expect(needsClearNames([track(1, 'audio', 'en', { title: 'English' })])).toBe(false)
    expect(needsClearNames([track(1, 'audio', 'en', { title: 'AC3 5.1 @ 640 Kbps' })])).toBe(true)
    expect(needsClearNames([track(1, 'audio', 'fr', { title: 'VFF x264-GRP' })])).toBe(true)
    expect(needsClearNames(inferLanguages([track(1, 'audio', null)], ['fr']))).toBe(true)
  })

  it('the language to hear plays first, never its commentary', () => {
    const kept = [track(1, 'audio', 'fr', { default: true }), track(2, 'audio', 'ja', { title: 'Commentary' }), track(3, 'audio', 'ja')]
    expect(firstAudio(kept, 'ja')?.index).toBe(3)
    expect(firstAudio(kept, 'de')?.index).toBe(1)
  })
})
