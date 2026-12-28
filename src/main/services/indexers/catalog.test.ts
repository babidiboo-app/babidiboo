import { describe, expect, it } from 'vitest'
import { catalogFromIndex, mediaOf } from './catalog'

const entry = (over: Record<string, unknown> = {}) => ({
  id: 'site',
  name: 'Site',
  description: 'A site',
  type: 'public',
  language: 'en-US',
  protocol: 'torrent',
  implementation: 'cardigann',
  caps: { categorymappings: [{ cat: 'Movies/HD' }] },
  settings: [],
  ...over
})

describe('mediaOf', () => {
  it('names the kinds of media the categories cover, in a fixed order', () => {
    expect(mediaOf({ categorymappings: [{ cat: 'Audio/MP3' }, { cat: 'TV/HD' }, { cat: 'Movies' }] })).toEqual(['movie', 'tv', 'music'])
    expect(mediaOf({ categorymappings: [{ cat: 'Books/Comics' }, { cat: 'PC/Games' }] })).toEqual(['book'])
    expect(mediaOf({ categorymappings: [{ cat: 'Audio/Audiobook' }] })).toEqual(['music'])
    expect(mediaOf({ categorymappings: [{ cat: 'PC/Games' }] })).toEqual([])
    expect(mediaOf(undefined)).toEqual([])
  })
})

describe('catalogFromIndex', () => {
  it('keeps torrent sites that carry video, music or books, sorted by name, and adds Knaben and ExT', () => {
    const out = catalogFromIndex([
      entry({ id: 'zed', name: 'Zed' }),
      entry({ id: 'abc', name: 'Abc', caps: { categorymappings: [{ cat: 'Audio' }] } }),
      entry({ id: 'books', name: 'Books', caps: { categorymappings: [{ cat: 'Books' }] } })
    ])
    expect(out.map((e) => e.id)).toEqual(['abc', 'books', 'ext', 'knaben', 'zed'])
    expect(out[0]).toMatchObject({ privacy: 'public', media: ['music'] })
  })

  it('hides what the app cannot use: usenet, other engines, software-only sites, captcha logins, I2P-only sites', () => {
    const out = catalogFromIndex([
      entry({ id: 'usenet', protocol: 'usenet' }),
      entry({ id: 'native', implementation: 'native' }),
      entry({ id: 'software', caps: { categorymappings: [{ cat: 'PC' }] } }),
      entry({ id: 'captcha', login: { captcha: { type: 'image' } } }),
      entry({ id: 'dark', links: ['http://tracker.postman.i2p/'] }),
      entry({ id: 'fine', name: 'Fine' })
    ])
    expect(out.map((e) => e.id)).toEqual(['ext', 'fine', 'knaben'])
  })
})
