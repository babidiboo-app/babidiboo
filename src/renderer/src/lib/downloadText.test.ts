import { describe, expect, it } from 'vitest'
import type { DownloadRow } from '@shared/types'
import { createI18n } from './i18n'
import { failureText, formatEta, formatSpeed, giveUpText, hasPercent, isIndeterminate, pickInText, progressCount, progressText, statusText } from './downloadText'
import type { GrabProgress } from './DownloadActivity'

const row = (over: Partial<DownloadRow>): DownloadRow => ({
  id: 1, title: 'x', media: 'movie', artwork: null, state: 'downloading', progress: 0, stage: 'downloading', speed: null, eta: null, giveUpAt: null, nextCopy: false,
  target: { kind: 'movie', tmdbId: 1 }, items: [], service: null, failure: null, destPath: null, createdAt: '', finishedAt: null, extraLanguages: null, languages: null, brokenCopy: false, pictureFix: null, loginAsked: false, ...over
})
const tOf = (lng: 'en' | 'fr' | 'de' | 'nl') => createI18n(lng).getFixedT(lng, 'downloads')

describe('failure wording', () => {
  it('names a missing audio converter and says to reinstall, in every language, never the generic sentence', () => {
    const r = row({ state: 'failed', stage: null, failure: 'converterMissing' })
    expect(failureText(tOf('en'), r)).toBe("The app's audio converter is missing. Reinstall babidiboo to bring it back.")
    expect(failureText(tOf('fr'), r)).toBe("Le convertisseur audio de l'application est introuvable. Réinstallez babidiboo pour le récupérer.")
    expect(failureText(tOf('de'), r)).toBe('Der Audio-Konverter der App fehlt. Installier babidiboo neu, um ihn zurückzubekommen.')
    expect(failureText(tOf('nl'), r)).toBe('De audio-omzetter van de app ontbreekt. Installeer babidiboo opnieuw om hem terug te krijgen.')
  })
  it('says every copy had broken timing, not the generic sentence', () => {
    const r = row({ state: 'failed', stage: null, failure: 'brokenTimestamps' })
    expect(failureText(tOf('en'), r)).toBe('Every copy found had broken timing and would stutter.')
    expect(failureText(tOf('fr'), r)).toBe('Toutes les copies trouvées avaient un minutage défectueux et saccaderaient.')
  })
})

describe('stage wording', () => {
  const stages = {
    searching: ['Searching for a copy', "Recherche d'une copie"],
    resolving: ['Getting the link', 'Récupération du lien'],
    connecting: ['Connecting to sharers', 'Connexion aux partageurs'],
    preparing: ['Preparing the file', 'Préparation du fichier'],
    moving: ['Moving to your library', 'Déplacement vers votre bibliothèque'],
    checking: ['Checking the copy', 'Vérification de la copie']
  } as const
  it.each(Object.entries(stages))('%s', (stage, [en, fr]) => {
    const r = row({ stage: stage as DownloadRow['stage'] })
    expect(statusText(tOf('en'), r)).toBe(en)
    expect(statusText(tOf('fr'), r)).toBe(fr)
    expect(isIndeterminate(r)).toBe(true)
  })
  it('a percentage appears only once bytes flow', () => {
    expect(statusText(tOf('en'), row({ progress: 0.42 }))).toBe('Downloading 42%')
    expect(hasPercent(row({ progress: 0 }))).toBe(false)
    expect(isIndeterminate(row({ progress: 0 }))).toBe(true)
    expect(isIndeterminate(row({ progress: 0.1 }))).toBe(false)
  })
  it('waiting, paused and busy-later', () => {
    expect(statusText(tOf('en'), row({ state: 'waiting', stage: null }))).toBe('Waiting in line')
    expect(statusText(tOf('en'), row({ state: 'waiting', stage: 'busyLater' }))).toBe('The service asked us to wait. Trying again soon.')
    expect(statusText(tOf('en'), row({ state: 'paused', stage: null }))).toBe('Paused')
  })
  it('names the debrid service while uploading to it', () => {
    expect(statusText(tOf('en'), row({ stage: 'toService', progress: 0.3, service: 'realdebrid' }))).toBe('Downloading to Real-Debrid servers')
  })
  it('says the debrid service, not this computer, looks for sharers', () => {
    expect(statusText(tOf('en'), row({ stage: 'connecting', service: 'alldebrid' }))).toBe('AllDebrid is looking for sharers')
  })
  it('says when a copy that never started or got stuck is dropped, and whether another copy follows', () => {
    expect(giveUpText(tOf('en'), { nextCopy: true, progress: 0 }, 7 * 60 + 20)).toBe('Trying another copy in 8 min if nothing starts')
    expect(giveUpText(tOf('en'), { nextCopy: false, progress: 0 }, 5)).toBe('Stopping in 1 min if nothing starts')
    expect(giveUpText(tOf('en'), { nextCopy: true, progress: 0.8 }, 19 * 60)).toBe('Trying another copy in 19 min if it stays stuck')
    expect(giveUpText(tOf('en'), { nextCopy: false, progress: 0.8 }, 60)).toBe('Stopping in 1 min if it stays stuck')
    expect(giveUpText(tOf('en'), { nextCopy: true, progress: 0 }, null)).toBeNull()
  })
  it('fixing the picture shows its percentage; a row waiting on the broken-copy question says so', () => {
    const fixing = row({ stage: 'fixing', progress: 0.94 })
    expect(statusText(tOf('en'), fixing)).toBe('Fixing the picture 94%')
    expect(statusText(tOf('fr'), fixing)).toBe('Réparation de l’image 94 %')
    expect(hasPercent(fixing)).toBe(true)
    expect(statusText(tOf('en'), row({ state: 'paused', stage: null, brokenCopy: true }))).toBe('This copy has broken timing and would stutter.')
  })
})

describe('speed and time left', () => {
  it('speed in MB/s or kB/s', () => {
    expect(formatSpeed(4_200_000, 'en')).toMatch(/4\.2\s?MB\/s/)
    expect(formatSpeed(380_000, 'en')).toMatch(/380\s?kB\/s/)
  })
  it('time left in plain words', () => {
    const t = tOf('en')
    expect(formatEta(t, 30)).toBe('30 s left')
    expect(formatEta(t, 12 * 60)).toBe('12 min left')
    expect(formatEta(t, 3900)).toBe('1 h 05 min left')
  })
})

describe('what Auto says while it works', () => {
  const progress = (over: Partial<GrabProgress>): GrabProgress => ({ phase: 'searching', total: 0, done: 0, searching: [], checks: [], pickAt: null, ...over })
  it.each([
    ['en', 'Waiting for 1337x, YTS', 'Searching for a copy'],
    ['fr', 'En attente de 1337x, YTS', "Recherche d'une copie"]
  ] as const)('%s', (lng, waiting, searching) => {
    const t = tOf(lng)
    expect(progressText(t, progress({ phase: 'waiting', total: 3, done: 1, checks: ['1337x', 'YTS'] }))).toBe(waiting)
    expect(progressText(t, progress({ searching: ['a', 'b', 'c'], total: 3 }))).toBe(searching)
    expect(progressText(t, null)).toBeNull()
  })

  it('names the sites still out only while one or two are', () => {
    const t = tOf('en')
    expect(progressText(t, progress({ total: 5, done: 3, searching: ['YTS', 'Knaben'] }))).toBe('Waiting for YTS, Knaben')
    expect(progressText(t, progress({ total: 5, done: 1, searching: ['a', 'b', 'c', 'd'] }))).toBe('Searching for a copy')
  })

  it.each([
    ['en', 0, 5, '0 of 5 sites answered'],
    ['en', 1, 5, '1 of 5 sites answered'],
    ['en', 4, 5, '4 of 5 sites answered'],
    ['fr', 0, 5, '0 site sur 5 a répondu'],
    ['fr', 1, 5, '1 site sur 5 a répondu'],
    ['fr', 3, 5, '3 sites sur 5 ont répondu']
  ] as const)('the count, %s: %i of %i', (lng, done, total, text) => {
    expect(progressCount(tOf(lng), progress({ total, done }))).toBe(text)
  })

  it('says no count for a single site, or before main has said anything', () => {
    expect(progressCount(tOf('en'), progress({ total: 1, done: 0, searching: ['YTS'] }))).toBeNull()
    expect(progressCount(tOf('en'), progress({ total: 0 }))).toBeNull()
    expect(progressCount(tOf('en'), null)).toBeNull()
  })

  it.each([
    ['en', ['1337x'], "Picking in 24 s if 1337x doesn't answer"],
    ['en', ['1337x', 'YTS'], "Picking in 24 s if 1337x, YTS don't answer"],
    ['fr', ['1337x'], 'Choix dans 24 s si 1337x ne répond pas'],
    ['fr', ['1337x', 'YTS'], 'Choix dans 24 s si 1337x, YTS ne répondent pas']
  ] as const)('the countdown to the pick, %s %j', (lng, checks, text) => {
    expect(pickInText(tOf(lng), progress({ phase: 'waiting', total: 5, done: 4, checks: [...checks], pickAt: 1 }), 24)).toBe(text)
  })

  it('has no countdown outside the wait', () => {
    expect(pickInText(tOf('en'), progress({ total: 5, done: 2, searching: ['a'] }), null)).toBeNull()
    expect(pickInText(tOf('en'), progress({ phase: 'waiting', total: 5, done: 4, checks: ['a'] }), null)).toBeNull()
    expect(pickInText(tOf('en'), null, 24)).toBeNull()
  })
})
