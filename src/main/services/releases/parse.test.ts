import { describe, expect, it } from 'vitest'
import { parseTitle } from './index'

describe('parseTitle', () => {
  it('reads the usual movie facts', () => {
    expect(parseTitle('Dune.Part.Two.2024.2160p.WEB-DL.DV.HDR.x265-FLUX')).toMatchObject({
      title: 'Dune Part Two',
      year: 2024,
      resolution: '2160p',
      source: 'web-dl',
      codec: 'x265',
      hdr: ['HDR', 'DV'],
      group: 'FLUX'
    })
  })

  it('reads AV1 as the video format, not as part of the title', () => {
    const p = parseTitle('Un.village.francais.2009.S03.VFF.1080p.WEBRip.EAC3.2.0.AV1-SEW')
    expect(p).toMatchObject({ title: 'Un village francais', codec: 'av1', resolution: '1080p' })
    expect(parseTitle('Memories of Murder (2003) KOREAN CRITERION 1080p BluRay AV1 Opus 5 1 [RAV1NE]').codec).toBe('av1')
    expect(parseTitle('Film.2020.1080p.WEB-DL.x264-RAV1NE').codec).toBe('x264')
  })

  it('keeps bracket tags out of the title, before or after it', () => {
    expect(parseTitle('Dragon Ball Z: Bojack Unbound [JA - IT] (AMZN WebRip 1080p x264 E-AC-3)').title).toBe(
      'Dragon Ball Z: Bojack Unbound'
    )
    expect(parseTitle('[MKV] Dragon Ball Z - Movie 9 - Bojack Unbound [FR-JA] [DVD Remux]').title).toBe(
      'Dragon Ball Z - Movie 9 - Bojack Unbound'
    )
  })

  describe('resolution', () => {
    it.each([
      ['Film.2020.4K.WEB-DL.x265-G', '2160p'],
      ['Film.2020.2160p.WEB-DL.x265-G', '2160p'],
      ['Film.2020.1080i.HDTV.x264-G', '1080p'],
      ['Film.2020.720p.WEB-DL.x264-G', '720p'],
      ['Film.2020.576p.DVDRip.x264-G', '480p'],
      ['Film.2020.480p.WEB-DL.x264-G', '480p'],
      ['Film.2020.360p.WEB-DL.x264-G', '480p']
    ])('%s → %s', (name, expected) => {
      expect(parseTitle(name).resolution).toBe(expected)
    })

    it('stays absent when the name says nothing', () => {
      expect(parseTitle('Film.2020.WEB-DL.x264-G')).not.toHaveProperty('resolution')
    })
  })

  describe('languages', () => {
    it('MULTi is French + English', () => {
      expect(parseTitle('Film.2020.MULTi.1080p.WEB.x264-G').languages).toEqual(['fr', 'en'])
    })
    it('FRENCH and TRUEFRENCH are French only', () => {
      expect(parseTitle('Film.2020.FRENCH.1080p.WEB.x264-G').languages).toEqual(['fr'])
      expect(parseTitle('Film.2020.TRUEFRENCH.1080p.WEB.x264-G').languages).toEqual(['fr'])
    })
    it('VOSTFR (original audio, French subtitles) does not claim French audio', () => {
      expect(parseTitle('Film.2020.VOSTFR.1080p.BluRay.x264-G').languages).toBeUndefined()
    })
    it('maps other tongues to ISO codes', () => {
      expect(parseTitle('Film.2020.GERMAN.1080p.BluRay.x264-G').languages).toEqual(['de'])
    })
    it('says nothing when the name says nothing: never assumed English', () => {
      expect(parseTitle('Film.2020.1080p.BluRay.x264-G').languages).toBeUndefined()
    })

  describe('spoken language (audio)', () => {
    const audio = (name: string) => {
      const p = parseTitle(name)
      return { languages: p.audioLanguages, multi: p.multiAudio, original: p.originalAudio }
    }
    it.each([
      ['Das Boot (1981) 1080p H 264 Dual GER ENG theater version (moviesbyrizzo)', ['de', 'en']],
      ['Film 2020 1080p BluRay GER ENG ITA FRE x265', ['de', 'en', 'it', 'fr']],
      ['Film.2020.MULTi.FRE.LAT.ITA.JAP.RUS.1080p.x264-G', ['fr', 'it', 'ja', 'ru']],
      ['Film 2020 1080p ITA SPA ENG MULTI x265', ['it', 'es', 'en']],
      ['Film 2020 1080p AC3 ITA ENG Subs ENG FRE SPA', ['it', 'en']],
      ['Show S01E05 GER ENG 1080p WEB x264-G', ['de', 'en']],
      ['Film 2020 1080p GER x264-G', undefined],
      ['Film.2020.FRENCH.1080p.WEB.x264-G', ['fr']],
      ['Film.2020.TRUEFRENCH.1080p.WEB.x264-G', ['fr']],
      ['Film.2020.VFF.1080p.WEB.x264-G', ['fr']],
      ['Film.2020.VFQ.1080p.WEB.x264-G', ['fr']],
      ['Film.2020.GERMAN.1080p.WEB.x264-G', ['de']],
      ['Film.2020.DUTCH.1080p.WEB.x264-G', ['nl']],
      ['Film.2020.NL.1080p.WEB.x264-G', ['nl']],
      ['Film.2020.SPANISH.1080p.WEB.x264-G', ['es']],
      ['Film.2020.LATINO.1080p.WEB.x264-G', ['es']],
      ['Film.2020.ITALIAN.1080p.WEB.x264-G', ['it']],
      ['Film.2020.ENG.1080p.WEB.x264-G', ['en']],
      // Weekly Auto pick audit 2026-12-12: these names were read as saying nothing, so a Hindi copy was taken for English.
      ['RRR (2022) - 1080p HDRip - [Hindi (Line Aud) - x264 - AAC -2', ['hi']],
      ['RRR 2022 576p WEBRip Tamil Hindi AAC HC x264 - mkvAnime', ['ta', 'hi']],
      ['Memories of Murder (2003) KOREAN CRITERION 1080p BluRay AV1 Opus 5 1 [RAV1NE]', ['ko']],
      ['Perfect Blue 1998 1080p BluRay ENG LATINO JAP DD5 1 H264 BEN THE MEN', ['en', 'es', 'ja']],
      ['Perfect Blue (1998) [1080p] [Multi Audio Eng.Jap.Spa.Ita]', ['en', 'ja', 'it']],
      ['Film.2020.DANISH.1080p.WEB.x264-G', ['da']],
      ['Salinui chueok (2003)[DVDRip Xvid AC3][Polish Lektor][AT Team]', ['pl']]
    ])('%s names %j', (name, languages) => {
      expect(audio(name).languages).toEqual(languages)
    })
    it('MULTi names several tracks without naming a language', () => {
      expect(audio('Film.2020.MULTi.1080p.WEB.x264-G')).toEqual({ languages: undefined, multi: true, original: undefined })
    })
    it.each([
      // Weekly Auto pick audit 2026-12-18: Taskmaster S8 left E02 out, its title read as a Russian dub.
      ['Taskmaster S08E02 A Novel About Russian Gulags 1080p ALL4 WEB-DL AAC2 0 H 264-Kitsune', undefined],
      ['Show.S01E05.The.French.Job.720p.HDTV.x264-G', undefined],
      ['Show S02E03 Russian Doll', undefined],
      ['Show.S01E01.FRENCH.1080p.WEB.x264-G', ['fr']],
      ['Show S01E01 Pilot FRENCH 1080p WEB x264-G', ['fr']],
      ['Show.S01E01.GERMAN.DL.1080p.WEB.x264-G', ['de']],
      ['Show.S01E01E02.FRENCH-GROUP', ['fr']],
      ['Show S01E01 Pilot [FRENCH] 1080p', ['fr']]
    ])("an episode's own title is not its sound: %s", (name, languages) => {
      expect(audio(name).languages).toEqual(languages)
    })
    it('MULTi.FRENCH names French and several tracks', () => {
      expect(audio('Film.2020.MULTi.FRENCH.1080p.WEB.x264-G')).toMatchObject({ languages: ['fr'], multi: true })
    })
    it('VOSTFR is the original sound with subtitles, not French audio', () => {
      expect(audio('Film.2020.VOSTFR.1080p.BluRay.x264-G')).toEqual({ languages: undefined, multi: undefined, original: true })
      expect(audio('Film 1985 VOST FR EN JP 1080p x264')).toEqual({ languages: undefined, multi: undefined, original: true })
    })
    it('says nothing when the name says nothing', () => {
      expect(audio('Film.2020.1080p.BluRay.x264-G')).toEqual({ languages: undefined, multi: undefined, original: undefined })
    })
    it('a word of the title is not a tag: "The French Connection" is not a French copy', () => {
      expect(audio('The.French.Connection.1971.1080p.BluRay.x264-G').languages).toBeUndefined()
      expect(audio('The.Italian.Job.1969.1080p.BluRay.x264-G').languages).toBeUndefined()
      expect(audio('The.Korean.War.2020.1080p.BluRay.x264-G').languages).toBeUndefined()
    })
    it('WEB-DL is not a dual-language tag', () => {
      expect(audio('Film.2020.1080p.WEB-DL.x264-G').multi).toBeUndefined()
      expect(audio('Film.2020.1080p.WEB.DL.x264-G').multi).toBeUndefined()
    })
    it.each([
      ['Dragon Ball Z: Bojack Unbound [JA - IT] (AMZN WebRip 1080p x264 E-AC-3)', ['ja', 'it']],
      ['[MKV] Dragon Ball Z - Movie 9 - Bojack Unbound [FR-JA] [DVD Remux]', ['fr', 'ja']],
      ['Film (JPN+ENG) 2020 1080p BluRay x264', ['ja', 'en']],
      ['Film 2020 1080p BluRay x264 ITA-ENG', ['it', 'en']],
      ['Film [Japanese] 2020 1080p BluRay x264', ['ja']]
    ])('reads language groups anywhere in the name: %s names %j', (name, languages) => {
      expect(audio(name).languages).toEqual(languages)
    })
    it('a bare capital code in the title is a word: "It" is a film, not Italian', () => {
      expect(audio('It (2017) 1080p BluRay x264').languages).toBeUndefined()
      expect(audio('IT 2017 1080p BluRay x264').languages).toBeUndefined()
    })
    it('subtitle tags are not sound', () => {
      expect(audio('Film 2020 1080p WEB x264 [ENG SUB]').languages).toBeUndefined()
      expect(audio('Film 2020 1080p WEB x264 [JA] Sub ITA').languages).toEqual(['ja'])
      expect(audio('Film [JPN] 2020 1080p WEB x264 EngSub').languages).toEqual(['ja'])
    })
  })
  })

  describe('seasons and episodes', () => {
    it('one episode', () => {
      expect(parseTitle('The.Bear.S02E03.1080p.WEB-DL.x264-NTb')).toMatchObject({ seasons: [2], episodes: [3] })
    })
    it('a season pack has seasons and no episodes', () => {
      const p = parseTitle('The.Bear.S03.1080p.WEB-DL.DDP5.1.H.264-NTb')
      expect(p.seasons).toEqual([3])
      expect(p.episodes).toBeUndefined()
    })
    it.each([
      ['The Bear S01-S03 1080p', [1, 2, 3]],
      ['The Bear S01-03 1080p', [1, 2, 3]],
      ['The.Bear.Seasons.1-3.720p', [1, 2, 3]],
      ['The.Bear.Saison.2.à.4.720p', [2, 3, 4]]
    ])('season range in %s', (name, seasons) => {
      expect(parseTitle(name).seasons).toEqual(seasons)
    })
    it.each([
      ['Show.S02E01E02.1080p.WEB-DL.x264-G', [1, 2]],
      ['Show.S02E01-E03.1080p.WEB-DL.x264-G', [1, 2, 3]],
      ['Show.S02E01-03.1080p.WEB-DL.x264-G', [1, 2, 3]],
      ['Show.S02E03-1080p.WEB-DL.x264-G', [3]]
    ])('lists every episode of %s', (name, episodes) => {
      expect(parseTitle(name).episodes).toEqual(episodes)
    })
    it('does not expand an absurd range', () => {
      expect(parseTitle('Show.S01E01-E999.1080p').episodes).toEqual([1])
    })
    it('Complete series wording', () => {
      expect(parseTitle('The.Bear.Complete.Series.1080p.WEB-DL.x264-G').complete).toBe(true)
      expect(parseTitle('The.Bear.S02E03.Complete.1080p').complete).toBeUndefined()
      // the wording is not part of the show's name
      expect(parseTitle('The.Bear.Complete.Series.1080p.WEB-DL.x264-G').title).toBe('The Bear')
      expect(parseTitle('The.Bear.The.Complete.Series.1080p').title).toBe('The Bear')
      expect(parseTitle('The.Bear.COMPLETE.1080p').title).toBe('The Bear')
      expect(parseTitle('Le.Bureau.des.Legendes.Integrale.1080p').title).toBe('Le Bureau des Legendes')
      expect(parseTitle('Complete.1080p').title).toBe('Complete')
    })
  })

  it.each([
    'KAAMELOTT.2005.INTEGRALE.VOF.1080p.BLURAY.ISO.DTS.HD.MA.5.1.AVC-NoTAG',
    'Le.Fabuleux.Destin.d.Amelie.Poulain.2001.VOF.1080p.BluRay.BDMV.DTS.HD.MA.5.1.AVC-PTer',
    '[Hindi]Lagaan  Once Upon a Time in India 2001 NTSC DVD9 Ary',
    'Film.2020.1080p.BD50.AVC-G'
  ])('flags a whole disc: %s', (name) => {
    expect(parseTitle(name).discImage).toBe(true)
  })

  it.each([
    'Le.Bateau.1981.DC.MULTI.VFF.1080p.BLURAY.REMUX.DTS.HD.MA.5.1.AVC-SNBX',
    'Kaamelott.2005.INTEGRALE.VFF.1080p.BluRay.AC3.5.1.x264-Dam',
    'ISO.2020.1080p.WEB-DL.x264-G'
  ])('does not take a file or a title for a disc: %s', (name) => {
    expect(parseTitle(name).discImage).toBeUndefined()
  })

  it('flags remuxes', () => {
    expect(parseTitle('Film.2020.1080p.BluRay.REMUX.AVC-G').remux).toBe(true)
    expect(parseTitle('Film.2020.1080p.BluRay.x264-G').remux).toBeUndefined()
  })

  describe('music', () => {
    it.each([
      ['Linkin Park - Meteora (2003) [MP3 320 kbps]', 'mp3', 320],
      ['Linkin Park - Meteora (2003) MP3 320', 'mp3', 320],
      ['Linkin Park - Meteora (2003) [320]', 'mp3', 320],
      ['Linkin Park - Meteora [2003] [V0]', 'mp3', 320],
      ['Linkin Park - Meteora [2003] MP3 V2', 'mp3', 190],
      ['Linkin Park - Meteora (2003) AAC 256', 'aac', 256],
      ['Linkin Park - Meteora (2003) M4A 256kbps', 'aac', 256],
      ['Linkin Park - Meteora (2003) [MP3 128]', 'mp3', 128]
    ])('%s → %s %s', (name, format, rate) => {
      expect(parseTitle(name)).toMatchObject({ audioFormat: format, bitrateKbps: rate })
    })

    it.each([
      'Rosalia  El Mal Querer (2018) Hi Res',
      'Rosalia  El Mal Querer (2018) [24 48]',
      'Rosalia - El Mal Querer (2018) [24-44.1]',
      'Rosalia - El Mal Querer (2018) 24bit WEB'
    ])('a 24-bit album that names no format is lossless: %s', (name) => {
      expect(parseTitle(name)).toMatchObject({ audioFormat: 'flac' })
    })

    it('a named format wins over Hi-Res, and two numbers alone say nothing', () => {
      expect(parseTitle('Rosalia - El Mal Querer (2018) Hi-Res [MP3 320]')).toMatchObject({ audioFormat: 'mp3', bitrateKbps: 320 })
      expect(parseTitle('Bach - Preludes 24 48 Pieces (2018)').audioFormat).toBeUndefined()
      expect(parseTitle('Rosalia - El Mal Querer (2018) [16-44]').audioFormat).toBeUndefined()
    })

    it('FLAC has no bitrate', () => {
      const p = parseTitle('Linkin Park - Meteora (2003) [FLAC 24bit-96kHz]')
      expect(p.audioFormat).toBe('flac')
      expect(p.bitrateKbps).toBeUndefined()
    })

    it('says nothing when the name does not', () => {
      expect(parseTitle('Linkin Park - Meteora (2003)').audioFormat).toBeUndefined()
    })
  })

  describe('version', () => {
    it.each([
      ['The.Lord.of.the.Rings.The.Fellowship.of.the.Ring.2001.EXTENDED.1080p.BluRay.x264-G', 'extended'],
      ["Blade Runner (1982) Director's Cut 1080p BluRay x265", 'directorsCut'],
      ['Kingdom.of.Heaven.2005.Directors.Cut.1080p.BluRay.x264-G', 'directorsCut'],
      ['Daredevil.2003.DC.1080p.BluRay.x264-G', 'directorsCut'],
      ['Apocalypse.Now.1979.Uncut.1080p.BluRay.x264-G', 'uncut'],
      ['Oppenheimer.2023.IMAX.2160p.WEB-DL.x265-G', 'imax'],
      ['Zack.Snyders.Justice.League.2021.Open.Matte.1080p.WEB-DL.x264-G', 'openMatte'],
      ['Seven.Samurai.1954.Criterion.1080p.BluRay.x264-G', 'criterion'],
      ['Alien.1979.REMASTERED.1080p.BluRay.x264-G', 'remastered'],
      ['The.Bear.S03E04.EXTENDED.1080p.WEB.h264-G', 'extended']
    ])('%s → %s', (name, version) => {
      expect(parseTitle(name).version).toBe(version)
    })

    it('a name with several version words counts as the strongest one', () => {
      expect(parseTitle('Kingdom.of.Heaven.2005.Extended.Directors.Cut.1080p.BluRay.x264-G').version).toBe('directorsCut')
      expect(parseTitle('Aliens.1986.Extended.Remastered.1080p.BluRay.x264-G').version).toBe('extended')
    })

    it('Theatrical and an unlabelled name are the standard version, and "DC" in a title is not a cut', () => {
      expect(parseTitle('Blade.Runner.1982.Theatrical.1080p.BluRay.x264-G').version).toBeUndefined()
      expect(parseTitle('Dune.Part.Two.2024.1080p.WEB-DL.x264-G').version).toBeUndefined()
      expect(parseTitle('DC.League.of.Super-Pets.2022.1080p.WEB-DL.x264-G').version).toBeUndefined()
    })
  })
})
