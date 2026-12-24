import { describe, expect, it } from 'vitest'
import { fixture } from '@test/helpers/http'
import { detailsLanguages, languageCode, ytsLanguages, ytsTabOf } from './audio'

const page = (body: string): string => `<html><body>${body}</body></html>`

describe('languageCode', () => {
  it('reads names and ISO codes, and nothing else', () => {
    expect(languageCode('Japanese')).toBe('ja')
    expect(languageCode(' english ')).toBe('en')
    expect(languageCode('jpn')).toBe('ja')
    expect(languageCode('fr')).toBe('fr')
    expect(languageCode('Klingon')).toBeNull()
  })
})

describe('detailsLanguages', () => {
  it('a MediaInfo track list in the description wins over the Language field the upload form fills with English', () => {
    expect(detailsLanguages(fixture('indexers', '1337x-details-japanese.html'))).toEqual(['ja'])
  })

  it('lists every sound track in order, once each', () => {
    const html = page(`<div id="description"><p>Audio #1<br>Format : AC-3<br>Language : Japanese</p><p>Audio #2<br>Language : English</p><p>Audio #3<br>Language : Japanese</p></div>`)
    expect(detailsLanguages(html)).toEqual(['ja', 'en'])
  })

  it('reads an uploader’s "Audio: …" summary lines', () => {
    expect(detailsLanguages(page(`<div id="description"><p>Video: 1080p x264<br>Audio: Japanese FLAC 2.0<br>Subtitles: English</p></div>`))).toEqual(['ja'])
  })

  it('a subtitle track’s language is not a sound track', () => {
    expect(detailsLanguages(page(`<div id="description"><p>Text #1<br>Language : English</p></div>`))).toBeNull()
  })

  it('takes the Language field when it is not the form’s English default', () => {
    expect(detailsLanguages(page(`<ul class="list"><li><strong>Language</strong> <span>Japanese</span></li></ul>`))).toEqual(['ja'])
    expect(detailsLanguages(page(`<ul class="list"><li><strong>Language</strong> <span>English</span></li></ul>`))).toBeNull()
  })

  it('says nothing for a page without any of it', () => {
    expect(detailsLanguages(fixture('indexers', '1337x-details.html'))).toBeNull()
    expect(detailsLanguages(fixture('indexers', 'limetorrents-details.html'))).toBeNull()
  })
})

describe('YTS film page', () => {
  it('maps each copy’s tab to the language its tech specs list (the real Bojack Unbound page: both English dubs)', () => {
    const tabs = ytsLanguages(fixture('indexers', 'yts-movie-bojack.html'))
    expect([...tabs.entries()]).toEqual([
      ['720p.BLU', ['en']],
      ['1080p.BLU', ['en']]
    ])
  })

  it('answers nothing when tabs and blocks do not line up', () => {
    const html = page(`<div id="movie-tech-specs"><span class="tech-quality">720p.BLU</span><span class="tech-quality">1080p.BLU</span>
      <div class="tech-spec-info"><div class="tech-spec-element"><span title="Language"></span> English 2.0 </div></div></div>`)
    expect(ytsLanguages(html).size).toBe(0)
  })

  it('finds a copy’s tab from the name babidiboo gives YTS copies', () => {
    const tabs = ['720p.BLU', '1080p.BLU', '1080p.WEB']
    expect(ytsTabOf('Dragon Ball Z Ginga Giri-Giri!! Butchigiri no Sugoi Yatsu (1993) 1080p BRRip 5.1 x264 -YTS', tabs)).toBe('1080p.BLU')
    expect(ytsTabOf('Film (2020) 1080p WEBRip x264 -YTS', tabs)).toBe('1080p.WEB')
    expect(ytsTabOf('Film (2020) 2160p BRRip x265 -YTS', tabs)).toBeNull()
  })
})
