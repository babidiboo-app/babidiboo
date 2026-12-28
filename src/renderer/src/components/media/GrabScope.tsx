// Everything that happens after the user presses Auto, Interactive or "download this copy":
// the call into main, the sentence that answers it, and the questions Auto may ask first
// ("which languages?", "get it again?", "Only the missing N / All N again", "nothing has exactly
// what you asked for"). Wrap a screen in <GrabScope>; buttons inside reach it through useGrab().
// One <GrabScope background> wraps the whole app (App.tsx): main keeps searching after the screen
// that pressed Auto is closed, and that screen hands the answer over to it, which says it in the
// message bar and asks any question from there ("Answer now").
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { BOOK_LANGUAGES, type AudioLanguage, type AutoLanguages, type BookLanguage, type ClosestCopy, type ConfirmCopy, type FilmVersion, type GrabChoice, type GrabFormat, type GrabOutcome, type GrabPrompt, type GrabTarget, type LanguageRequest, type LanguageWarning, type NearMiss, type OutsideLimits, type OutsidePlan, type VersionFound } from '@shared/types'
import { useNav } from '../../app/nav'
import { call } from '../../lib/babi'
import { useDownloadActivity } from '../../lib/DownloadActivity'
import { checkClock, useChecks } from '../../lib/useChecks'
import { endonym } from '../LanguageLabel'
import { BookModal, type BookInfo, type OneBookTarget } from './BookModal'
import { ChoiceModal } from './ChoiceModal'
import { ClosestModal, LanguagesModal, SubtitlesModal, UnlikelyModal } from './LanguageModals'
import { UnsureModal } from './UnsureModal'
import { VpnModal } from './VpnModal'
import { errorText } from './errorText'
import { formatDate, formatSize } from './format'
import { interactiveParams } from './grabTarget'
import { leftText, planEpisodeText, planSizeText } from './planText'
import { sayLocally } from '../../lib/localNotes'

interface NoteAction {
  label: string
  primary?: boolean
  run(): void
}

interface Note {
  text: string
  actions: NoteAction[]
}

/** What one grab.auto call carries besides its target; a question's answer is the same options plus that answer. */
export interface AutoOptions {
  choice?: GrabChoice
  vpnAccepted?: boolean
  format?: GrabFormat
  /** A copy Auto offered (near miss, closest, without subtitles): queued with no new search. */
  take?: string
  /** The languages window's answer; absent = the saved languages. */
  languages?: LanguageRequest
  /** Search even though the languages will probably find nothing. */
  anyway?: boolean
  /** The version picked when Auto found several (Extended, Director's Cut, …): it picks among that version's copies only. */
  version?: FilmVersion
  /** A book: the edition and format picked in its window (a FoundFormat id); absent = the best copy of any. */
  edition?: string
}

/** Auto found nothing because these sites were waiting for the human check: it runs again once one passes. */
export interface Rerun {
  target: GrabTarget
  title: string
  options: AutoOptions
  sites: string[]
  /** checkClock() when the run started: only a check state that arrived after it counts. */
  since: number
}

interface Ask {
  title: string
  prompt: GrabPrompt
  answer(choice: GrabChoice): void
}

/** Auto's best copy does not state its video format in its name: the person picks it or the best one that does. */
interface Confirm {
  title: string
  unsure: ConfirmCopy
  confirmed: ConfirmCopy | null
  more: number
  answer(format: GrabFormat): void
}

/** Why the offered copy is not taken without asking. */
type Misses =
  | { kind: 'near'; copy: ConfirmCopy; nearMiss: NearMiss }
  /** `waiting`: sites whose check is still open. */
  | { kind: 'outside'; copy: ConfirmCopy; limits: OutsideLimits; left: number; waiting: string[] }
  /** Several copies, all taken by the same yes. */
  | { kind: 'plan'; plan: OutsidePlan; waiting: string[] }

/** Nothing fits every setting, but one copy comes close or some are the best of the others: the person says yes or not now. */
interface Offer {
  title: string
  misses: Misses
  take(): void
  /** Not now. */
  refuse(): void
  /** Interactive instead, for the languages this run searched for. */
  others(): void
}

/** The copies Auto may take come in several versions of the film or episode: the person picks the one to search for. */
interface VersionAsk {
  title: string
  versions: VersionFound[]
  answer(version: FilmVersion): void
}

/** The windows around Auto's languages (LanguageModals.tsx), one at a time. */
type Languages =
  | { kind: 'choose'; target: GrabTarget; info: AutoLanguages; request: LanguageRequest | null }
  | { kind: 'unlikely'; warning: LanguageWarning; back(): void; anyway(): void; suggestion(): void }
  | { kind: 'closest'; target: GrabTarget; title: string; musts: string[]; copies: ClosestCopy[]; take(id: string): void; change(): void }
  | { kind: 'subtitles'; title: string; copy: ConfirmCopy; missing: AudioLanguage[]; take(): void; others(): void }

export interface Grab {
  /**
   * Auto: asks which languages (video, books), then queues the best copy, or asks what it needs to first.
   * `book`: what its window says of one book or one volume; `listen`: it can also be had read aloud.
   */
  auto(target: GrabTarget, options?: { book?: BookInfo; listen?: boolean }): Promise<void>
  /** Interactive: opens the list of copies. `title` is only shown while the list loads. */
  interactive(target: GrabTarget, options?: { title?: string }): void
  /** Download one row of the list. Resolves with the outcome, or null when the call failed. */
  pick(target: GrabTarget, releaseId: string): Promise<GrabOutcome | null>
}

/**
 * Where a closed screen hands what Auto still has going: the background scope around the whole app.
 * Main goes on searching whatever the screens do; only the answer needs somewhere to land.
 */
export interface LeftBehind {
  /**
   * grab.auto answered after its screen was closed. `options`: what that call carried, for the answer to any question;
   * `since`: checkClock() when that call started.
   */
  answered(target: GrabTarget, outcome: GrabOutcome, options: AutoOptions, since: number): void
  /** grab.auto failed after its screen was closed: nothing was added. */
  failed(reason: string): void
  /** Main said whether to show the languages window after its screen was closed: Auto goes on, or asks from the bar. */
  languages(target: GrabTarget, info: AutoLanguages, request: LanguageRequest | null, always: boolean): void
  /** Auto is still to run again once a site's check passes. */
  rerun(rerun: Rerun): void
}

const GrabContext = createContext<Grab | null>(null)
const LeftBehindContext = createContext<LeftBehind | null>(null)

export function useGrab(): Grab {
  const grab = useContext(GrabContext)
  if (!grab) throw new Error('useGrab outside GrabScope')
  return grab
}

/** The app-wide background scope; null outside it (a scope rendered alone in a test). */
export function useLeftBehind(): LeftBehind | null {
  return useContext(LeftBehindContext)
}

// The questions Auto asks before it adds anything; a picked copy is never asked about.
const ASKS: GrabOutcome['status'][] = ['needsChoice', 'needsVersion', 'needsConfirm', 'needsNearMiss', 'needsClosest', 'needsSubtitles', 'unlikelyLanguages']

/** Such a copy's quality label only says "Unknown", which the question already says in words. */
const resolutionUnstated = (misses: Misses) => misses.kind === 'outside' && misses.limits.resolution === 'unstated'

/** A resolution as the app writes it. */
const shownResolution = (resolution: string) => (resolution === '2160p' ? '4K' : resolution)

type BookTarget = Extract<GrabTarget, { kind: 'book' | 'bookVolume' | 'bookSeries' }>
const isBook = (target: GrabTarget): target is BookTarget => target.kind === 'book' || target.kind === 'bookVolume' || target.kind === 'bookSeries'

const sameTarget = (a: GrabTarget, b: GrabTarget) => JSON.stringify(a) === JSON.stringify(b)

export function GrabScope({ children, background = false }: { children: ReactNode; background?: boolean }) {
  const { t, i18n } = useTranslation()
  const nav = useNav()
  const [note, setNote] = useState<Note | null>(null)
  const [ask, setAsk] = useState<Ask | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [offer, setOffer] = useState<Offer | null>(null)
  const [versionAsk, setVersionAsk] = useState<VersionAsk | null>(null)
  const [languages, setLanguages] = useState<Languages | null>(null)
  /** A book's language, asked before every download and every list, and never remembered. */
  const [bookLanguage, setBookLanguage] = useState<{ goOn(language: BookLanguage): void } | null>(null)
  /** Auto on one book or one volume: its window, up to the edition. */
  const [bookAsk, setBookAsk] = useState<{ target: OneBookTarget; book: BookInfo; listen: boolean } | null>(null)
  const { begin, end } = useDownloadActivity()
  // Auto runs waiting for a site's check. A screen keeps only its newest run's; the background
  // scope keeps one per target, since several closed screens may have handed theirs over.
  const [reruns, setReruns] = useState<Rerun[]>([])
  // A direct torrent and no VPN seen: waits for the person's answer before anything is added.
  const [vpn, setVpn] = useState<{ goOn(): void; cancel(): void } | null>(null)
  const { states, arrived, forget } = useChecks()
  // Newest request wins on a screen: an older answer arriving late must not overwrite the sentence of a newer one.
  // The background scope says every answer: each is about its own title, and none is on screen anywhere else.
  const latest = useRef(0)
  const from = nav.place.screen
  const language = i18n.language
  // False once this screen is closed: an answer landing after that is handed to the background scope.
  const open = useRef(true)
  // Read when the answer lands, not when the call started: the background scope's handlers follow the app.
  const leftBehindNow = useLeftBehind()
  const leftBehind = useRef(leftBehindNow)
  leftBehind.current = leftBehindNow
  // Reruns still waiting for a check when the screen closes are handed over too.
  const pendingReruns = useRef<Rerun[]>([])
  pendingReruns.current = reruns
  useEffect(() => {
    open.current = true
    return () => {
      open.current = false
      for (const rerun of pendingReruns.current) leftBehind.current?.rerun(rerun)
    }
  }, [])

  const keepRerun = useCallback(
    (rerun: Rerun) =>
      setReruns((list) => (background ? [...list.filter((r) => !sameTarget(r.target, rerun.target)), rerun] : [rerun])),
    [background]
  )
  /** A new run for a target replaces its rerun; on a screen any new run replaces it. */
  const dropRerun = useCallback(
    (target: GrabTarget) => setReruns((list) => (background ? list.filter((r) => !sameTarget(r.target, target)) : [])),
    [background]
  )

  /** `stay`: a question; in the background it waits in the corner for its answer instead of fading. */
  const say = useCallback(
    (text: string, actions: NoteAction[] = [], stay = false) =>
      background ? sayLocally({ level: 'info', text, actions, stay }) : setNote({ text, actions }),
    [background]
  )
  // On a screen the sentence sits under the title it is about; in the message bar it names it.
  const noMatchText = useCallback(
    (title: string, waiting: string[]) =>
      waiting.length > 0
        ? t(background ? 'grab.leftNoMatchWaiting' : 'grab.noMatchWaiting', { count: waiting.length, sites: waiting.join(', '), title })
        : t(background ? 'grab.leftNoMatch' : 'grab.noMatch', { title }),
    [background, t]
  )
  /** `languages`: the languages a run of Auto searched for, so the list is ranked, filtered and queued for them too. */
  const goInteractive = useCallback(
    (target: GrabTarget, title?: string, languages?: LanguageRequest) =>
      nav.go('interactive', interactiveParams(target, { from, ...(title ? { title } : {}), ...(languages ? { languages } : {}) })),
    [nav, from]
  )

  // Filled below: the languages window and Auto call each other (Back, Change languages, Search).
  const chooseLanguages = useRef<(target: GrabTarget, request: LanguageRequest | null, always: boolean) => void>(() => undefined)

  /**
   * What an outcome becomes on screen. `again` calls grab.auto once more with the same options plus the answer;
   * `request` is the languages this run searched for (absent = the saved ones), for Back and Change languages.
   */
  const outcomeNote = useCallback(
    (target: GrabTarget, outcome: GrabOutcome, again: (answer: AutoOptions) => void, request: LanguageRequest | undefined, chosen: boolean) => {
      const interactive = (title: string): NoteAction => ({ label: t('actions.interactive'), primary: true, run: () => goInteractive(target, title, request) })
      const seeDownloads: NoteAction = { label: t('bar.seeDownloads'), primary: true, run: () => nav.tab('downloads') }
      const reopen = () => chooseLanguages.current(target, request ?? null, true)
      switch (outcome.status) {
        case 'queued':
          say(t(chosen ? 'grab.queuedChosen' : 'grab.queued', { title: outcome.title }), [seeDownloads])
          break
        case 'alreadyQueued':
          say(t('grab.alreadyQueued', { title: outcome.title }), [seeDownloads])
          break
        case 'noMatch':
          // A site still waiting may yet bring a good copy, so that is said rather than "no good match".
          say(noMatchText(outcome.title, outcome.waiting), [interactive(outcome.title)])
          break
        case 'notOut':
          say(t('grab.notOut', { title: outcome.title, date: formatDate(outcome.releaseDate, language) }))
          break
        case 'needsVpnConfirm':
          break
        case 'needsNearMiss':
          setNote(null)
          setOffer({
            title: outcome.title,
            misses:
              'plan' in outcome
                ? { kind: 'plan', plan: outcome.plan, waiting: outcome.waiting }
                : 'outside' in outcome
                  ? { kind: 'outside', copy: outcome.copy, limits: outcome.outside, left: outcome.left, waiting: outcome.waiting }
                  : { kind: 'near', copy: outcome.copy, nearMiss: outcome.nearMiss },
            take: () => again({ take: outcome.id }),
            // Without the copies outside the limits, the request ends as it would have with no copy at all.
            refuse: () => ('nearMiss' in outcome ? say(t('grab.nothingAdded')) : say(noMatchText(outcome.title, []), [interactive(outcome.title)])),
            others: () => goInteractive(target, outcome.title, request)
          })
          break
        case 'needsClosest':
          setNote(null)
          setLanguages({ kind: 'closest', target, title: outcome.title, musts: outcome.musts, copies: outcome.copies, take: (id) => again({ take: id }), change: reopen })
          break
        case 'needsSubtitles':
          setNote(null)
          setLanguages({
            kind: 'subtitles',
            title: outcome.title,
            copy: outcome.copy,
            missing: outcome.missing,
            take: () => again({ take: outcome.id }),
            others: () => goInteractive(target, outcome.title, request)
          })
          break
        case 'unlikelyLanguages':
          setNote(null)
          setLanguages({
            kind: 'unlikely',
            warning: outcome.warning,
            back: reopen,
            anyway: () => again({ anyway: true }),
            suggestion: () => again({ languages: outcome.warning.suggestion, anyway: true })
          })
          break
        case 'needsVersion':
          setNote(null)
          setVersionAsk({ title: outcome.title, versions: outcome.versions, answer: (version) => again({ version }) })
          break
        case 'needsConfirm':
          setNote(null)
          setConfirm({ title: outcome.title, unsure: outcome.unsure, confirmed: outcome.confirmed, more: outcome.more, answer: (format) => again({ format }) })
          break
        case 'needsChoice':
          setNote(null)
          if (outcome.prompt.kind === 'again') {
            say(
              t('grab.again'),
              [
                // The question goes away the instant it is answered; the button shows the work from here on.
                { label: t('grab.againYes'), primary: true, run: () => (setNote(null), again({ choice: 'again' })) },
                { label: t('grab.againNo'), run: () => say(t('grab.nothingAdded')) }
              ],
              true
            )
          } else setAsk({ title: outcome.title, prompt: outcome.prompt, answer: (choice) => again({ choice }) })
          break
      }
    },
    [t, say, nav, goInteractive, language, noMatchText]
  )

  // Filled below: answering a question runs Auto again, and Auto shows what it answered.
  const again = useRef<(target: GrabTarget, options: AutoOptions) => void>(() => undefined)

  /** What grab.auto answered, on this scope: a sentence, a question, or a run again once a check passes. `since`: when that run started. */
  const present = useCallback(
    (target: GrabTarget, outcome: GrabOutcome, options: AutoOptions, since: number) => {
      if (outcome.status === 'needsVpnConfirm') {
        setNote(null)
        setVpn({
          goOn: () => again.current(target, { ...options, vpnAccepted: true }),
          cancel: () => say(t('grab.nothingAdded'))
        })
        return
      }
      outcomeNote(target, outcome, (answer) => again.current(target, { ...options, ...answer }), options.languages, options.edition !== undefined)
      if (outcome.status === 'noMatch' && outcome.waiting.length > 0) keepRerun({ target, title: outcome.title, options, sites: outcome.waiting, since })
    },
    [outcomeNote, say, t, keepRerun]
  )

  const auto = useCallback(
    async (target: GrabTarget, options: AutoOptions = {}): Promise<void> => {
      // The button is already busy for this target: a second press does nothing.
      if (!begin(target)) return
      const mine = ++latest.current
      setNote(null)
      dropRerun(target)
      // A check state from before this run is already in its search (or long stale); only one that lands meanwhile counts.
      const since = checkClock()
      // A screen also forgets them; the app-wide scope keeps them, other reruns may still need theirs.
      if (!background) forget()
      let queued = false
      try {
        const outcome = await call('grab.auto', { target, ...options })
        queued = outcome.status === 'queued'
        if (!open.current) leftBehind.current?.answered(target, outcome, options, since)
        else if (background || mine === latest.current) present(target, outcome, options, since)
      } catch (e) {
        // Nothing was queued: the button comes back and the reason is said plainly.
        if (!open.current) leftBehind.current?.failed(errorText(t, e))
        else if (background || mine === latest.current) say(errorText(t, e))
      } finally {
        end(target, queued)
      }
    },
    [present, say, t, forget, begin, end, background, dropRerun]
  )
  again.current = (target, options) => void auto(target, options)

  /**
   * Video Auto starts with the languages window, filled from the settings and the show's last download.
   * `always`: open it even when Settings say not to ask (Back from a warning, Change languages).
   */
  const askLanguages = useCallback(
    async (target: GrabTarget, request: LanguageRequest | null, always: boolean): Promise<void> => {
      if (target.kind === 'song' || target.kind === 'album' || isBook(target)) return auto(target)
      if (!begin(target)) return
      const mine = ++latest.current
      setNote(null)
      dropRerun(target)
      let info: AutoLanguages
      try {
        info = await call('grab.languages', { target })
      } catch (e) {
        if (!open.current) leftBehind.current?.failed(errorText(t, e))
        else if (background || mine === latest.current) say(errorText(t, e))
        return
      } finally {
        // The question is on screen from here: the button is a button again until it is answered.
        end(target)
      }
      // The screen closed meanwhile: Auto still goes on, and the languages window opens from the message bar.
      if (!open.current) return leftBehind.current?.languages(target, info, request, always)
      if (!background && mine !== latest.current) return
      if (always || info.ask) setLanguages({ kind: 'choose', target, info, request })
      else await auto(target)
    },
    [auto, begin, end, say, t, background, dropRerun]
  )
  chooseLanguages.current = (target, request, always) => void askLanguages(target, request, always)

  const pick = useCallback(
    async (target: GrabTarget, releaseId: string, vpnAccepted?: boolean): Promise<GrabOutcome | null> => {
      if (!begin(target)) return null
      const mine = ++latest.current
      setNote(null)
      dropRerun(target)
      let queued = false
      let handedOver = false
      try {
        const outcome = await call('grab.pick', { target, releaseId, ...(vpnAccepted ? { vpnAccepted } : {}) })
        queued = outcome.status === 'queued'
        if (outcome.status === 'needsVpnConfirm') {
          // The list's button waits for the answer, then learns what became of the download. Until
          // then it is a button again (the question is on screen); answering starts a new request.
          handedOver = true
          end(target)
          return await new Promise<GrabOutcome | null>((resolve) =>
            setVpn({
              goOn: () => resolve(pick(target, releaseId, true)),
              cancel: () => {
                say(t('grab.nothingAdded'))
                resolve(null)
              }
            })
          )
        }
        if (background || mine === latest.current) {
          // A picked copy is never asked about: the user chose it on purpose.
          if (ASKS.includes(outcome.status)) say(t('common:errors.generic'))
          else outcomeNote(target, outcome, () => undefined, undefined, true)
        }
        return outcome
      } catch (e) {
        if (background || mine === latest.current) say(errorText(t, e))
        return null
      } finally {
        if (!handedOver) end(target, queued)
      }
    },
    [outcomeNote, say, t, begin, end, background, dropRerun]
  )

  // Auto left sites out while their check waited for the person: when one passes, Auto runs once more;
  // when every one failed, that is said. Each rerun is settled on its own.
  useEffect(() => {
    const now = (r: Rerun, site: string, state: 'passed' | 'failed') => states[site] === state && (arrived[site] ?? 0) > r.since
    const passed = reruns.filter((r) => r.sites.some((site) => now(r, site, 'passed')))
    const failed = reruns.filter((r) => !passed.includes(r) && r.sites.every((site) => now(r, site, 'failed')))
    if (passed.length === 0 && failed.length === 0) return
    setReruns((list) => list.filter((r) => !passed.includes(r) && !failed.includes(r)))
    for (const r of failed)
      say(noMatchText(r.title, []), [{ label: t('actions.interactive'), primary: true, run: () => goInteractive(r.target, r.title, r.options.languages) }])
    for (const r of passed) void auto(r.target, r.options)
  }, [reruns, states, arrived, auto, say, t, goInteractive, noMatchText])

  const value = useMemo<Grab>(
    () => ({
      auto: async (target, options) => {
        if (!isBook(target) || target.language) await askLanguages(target, null, false)
        else if (target.kind === 'bookSeries') setBookLanguage({ goOn: (chosen) => void auto({ ...target, language: chosen }) })
        else setBookAsk({ target, book: options?.book ?? { title: '', authors: [], coverUrl: null }, listen: options?.listen ?? false })
      },
      interactive: (target, options) => {
        if (isBook(target) && !target.language) setBookLanguage({ goOn: (chosen) => goInteractive({ ...target, language: chosen }, options?.title) })
        else goInteractive(target, options?.title)
      },
      pick
    }),
    [auto, askLanguages, goInteractive, pick]
  )

  // Only the background scope takes over: a question waits in the message bar behind "Answer now".
  const handOver = useMemo<LeftBehind>(() => {
    const askFromBar = (title: string, show: () => void) => say(t('grab.needsAnswer', { title }), [{ label: t('grab.answerNow'), primary: true, run: show }], true)
    return {
      answered: (target, outcome, options, since) =>
        ASKS.includes(outcome.status) || outcome.status === 'needsVpnConfirm'
          ? askFromBar(outcome.title, () => present(target, outcome, options, since))
          : present(target, outcome, options, since),
      failed: (reason) => say(t('grab.leftFailed', { reason })),
      languages: (target, info, request, always) =>
        always || info.ask ? askFromBar(info.title, () => setLanguages({ kind: 'choose', target, info, request })) : void auto(target),
      rerun: keepRerun
    }
  }, [say, t, present, auto, keepRerun])

  const answerVpn = (goOn: boolean) => {
    const answer = vpn
    setVpn(null)
    if (goOn) answer?.goOn()
    else answer?.cancel()
  }

  const choose = (choice: GrabChoice) => {
    if (!ask) return
    const { answer } = ask
    setAsk(null)
    answer(choice)
  }

  const waitingText = (sites: string[]): string[] => (sites.length > 0 ? [t('grab.nearMiss.waiting', { count: sites.length, sites: sites.join(', ') })] : [])

  /** The copy outside the resolution and size limits in plain words: what it is and each limit it misses. */
  const outsideText = ({ copy, limits, left, waiting }: Extract<Misses, { kind: 'outside' }>): string => {
    const size = limits.episodeBytes ?? copy.sizeBytes
    const wanted = shownResolution(limits.wanted)
    const missing = leftText(left, 'copy', t)
    return [
      t('grab.nearMiss.outsideIntro'),
      ...(limits.resolution === 'unstated' ? [t('grab.nearMiss.noResolution', { wanted })] : []),
      ...(limits.resolution === 'other' ? [t('grab.nearMiss.otherResolution', { resolution: copy.qualityLabel, wanted })] : []),
      ...(size !== null && limits.episodeBytes !== null
        ? [t(limits.tooBig ? 'grab.nearMiss.tooBigEpisode' : 'grab.nearMiss.episodeSize', { size: formatSize(size, language) })]
        : size !== null && limits.tooBig
          ? [t('grab.nearMiss.tooBig', { size: formatSize(size, language) })]
          : []),
      ...(limits.formatUnstated ? [t('grab.nearMiss.formatUnstated')] : []),
      ...(missing ? [missing] : []),
      ...waitingText(waiting)
    ].join(' ')
  }

  /** Several copies outside the limits in plain words: only what is true of them all, or of how many. */
  const planText = ({ plan, waiting }: Extract<Misses, { kind: 'plan' }>): string => {
    const { copies, pictures, tooBig, formatUnstated, left } = plan
    const perEpisode = planEpisodeText(plan, t, language)
    const missing = leftText(left, 'plan', t)
    return [
      t('grab.nearMiss.planIntro'),
      ...(pictures.some((p) => p.resolution !== plan.wanted)
        ? [
            t('grab.nearMiss.planPictures', {
              pictures: pictures
                .map((p) => (p.resolution === null ? t('grab.nearMiss.planUnstated', { copies: p.copies }) : t('grab.nearMiss.planResolution', { copies: p.copies, resolution: shownResolution(p.resolution) })))
                .join(', '),
              wanted: shownResolution(plan.wanted)
            })
          ]
        : []),
      ...(perEpisode ? [perEpisode] : []),
      ...(tooBig === copies ? [t('grab.nearMiss.planAllTooBig')] : tooBig > 0 ? [t('grab.nearMiss.planTooBig', { count: tooBig })] : []),
      ...(formatUnstated === copies ? [t('grab.nearMiss.planAllFormatUnstated')] : formatUnstated > 0 ? [t('grab.nearMiss.planFormatUnstated', { count: formatUnstated })] : []),
      ...(missing ? [missing] : []),
      ...waitingText(waiting)
    ].join(' ')
  }

  /** What Download would take: every copy of a plan, or the one copy. */
  const downloadSub = (misses: Misses): string => {
    if (misses.kind === 'plan') return planSizeText(misses.plan, t, language)
    const { copy } = misses
    return [resolutionUnstated(misses) ? null : copy.qualityLabel || t('interactive:formatNotStated'), copy.sizeBytes === null ? null : formatSize(copy.sizeBytes, language), copy.site]
      .filter((part): part is string => !!part)
      .join(' · ')
  }

  /** The offer in plain words: what it has, then each way it misses (SPEC › Quality for Auto › When nothing fits). */
  const offerText = (misses: Misses): string => {
    if (misses.kind === 'plan') return planText(misses)
    if (misses.kind === 'outside') return outsideText(misses)
    const { copy, nearMiss } = misses
    return [
      t('grab.nearMiss.intro'),
      t('grab.nearMiss.hasAudio', { language: endonym(nearMiss.language) }),
      ...(nearMiss.fewSharers ? [t('grab.nearMiss.fewSharers')] : []),
      ...(nearMiss.tooBig && copy.sizeBytes !== null ? [t('grab.nearMiss.tooBig', { size: formatSize(copy.sizeBytes, language) })] : []),
      ...(nearMiss.extraLanguages.length > 0 ? [t('grab.nearMiss.extraAudio', { languages: nearMiss.extraLanguages.map(endonym).join(', ') })] : [])
    ].join(' ')
  }

  const closeOffer = (then: () => void) => {
    setOffer(null)
    then()
  }

  /** Every languages window closes the instant it is answered, before the call it starts comes back. */
  const answerLanguages = (then: () => void) => {
    setLanguages(null)
    then()
  }
  const nothingAdded = () => answerLanguages(() => say(t('grab.nothingAdded')))

  const confirmed = (format: GrabFormat) => {
    if (!confirm) return
    const { answer } = confirm
    setConfirm(null)
    answer(format)
  }

  // The app's language comes first, so Enter takes it.
  const bookLanguages = [...BOOK_LANGUAGES].sort((a, b) => Number(b === language) - Number(a === language))

  return (
    <GrabContext.Provider value={value}>
      {background ? <LeftBehindContext.Provider value={handOver}>{children}</LeftBehindContext.Provider> : children}
      {note ? (
        <div className="win grab-note" role="status">
          <span className="grab-text">{note.text}</span>
          {note.actions.map((a, i) => (
            <button key={i} className={a.primary ? 'btn sm pri' : 'btn sm'} onClick={a.run}>
              {a.label}
            </button>
          ))}
          <button className="grab-x" aria-label={t('bar.close')} onClick={() => setNote(null)}>
            {'\u00d7'}
          </button>
        </div>
      ) : null}
      {ask && ask.prompt.kind === 'partly' ? (
        <ChoiceModal
          title={t('grab.partlyTitle', { title: ask.title })}
          text={t('grab.partlyText', { have: ask.prompt.have, total: ask.prompt.total, unit: t(`grab.units.${ask.prompt.unit}`) })}
          choices={[
            { label: t('grab.missing', { count: ask.prompt.total - ask.prompt.have }), sub: t('grab.missingSub'), onPick: () => choose('missing') },
            { label: t('grab.all', { count: ask.prompt.total }), sub: t('grab.allSub'), onPick: () => choose('all') }
          ]}
          onCancel={() => setAsk(null)}
        />
      ) : null}
      {vpn ? <VpnModal onContinue={() => answerVpn(true)} onCancel={() => answerVpn(false)} /> : null}
      {confirm ? (
        <UnsureModal
          title={confirm.title}
          unsure={confirm.unsure}
          confirmed={confirm.confirmed}
          more={confirm.more}
          onAnswer={confirmed}
          onCancel={() => setConfirm(null)}
        />
      ) : null}
      {versionAsk ? (
        <ChoiceModal
          title={t('grab.versions.title', { title: versionAsk.title })}
          text={t('grab.versions.text')}
          choices={versionAsk.versions.map((v) => ({
            label: t(`grab.versions.names.${v.version}`),
            sub: t('grab.versions.found', { count: v.copies, quality: v.quality }),
            onPick: () => {
              setVersionAsk(null)
              versionAsk.answer(v.version)
            }
          }))}
          onCancel={() => {
            setVersionAsk(null)
            say(t('grab.nothingAdded'))
          }}
        />
      ) : null}
      {offer ? (
        <ChoiceModal
          title={offer.misses.kind === 'plan' ? t('grab.nearMiss.planTitle', { title: offer.title, copies: offer.misses.plan.copies }) : t('grab.nearMiss.title', { title: offer.title })}
          text={offerText(offer.misses)}
          choices={[
            {
              label: t('grab.nearMiss.download'),
              sub: downloadSub(offer.misses),
              onPick: () => closeOffer(offer.take)
            },
            { label: t('actions.interactive'), sub: t('grab.nearMiss.interactiveSub'), onPick: () => closeOffer(offer.others) }
          ]}
          cancelLabel={t('grab.nearMiss.notNow')}
          onCancel={() => closeOffer(offer.refuse)}
        />
      ) : null}
      {bookLanguage ? (
        <ChoiceModal
          title={t('grab.bookLanguage.title')}
          text={t('grab.bookLanguage.text')}
          choices={bookLanguages.map((code) => ({
            label: endonym(code),
            onPick: () => {
              setBookLanguage(null)
              bookLanguage.goOn(code)
            }
          }))}
          onCancel={() => setBookLanguage(null)}
        />
      ) : null}
      {bookAsk ? (
        <BookModal
          target={bookAsk.target}
          book={bookAsk.book}
          listen={bookAsk.listen}
          languages={bookLanguages}
          onDownload={(target, edition) => {
            setBookAsk(null)
            void auto(target, edition === undefined ? {} : { edition })
          }}
          onCancel={() => setBookAsk(null)}
        />
      ) : null}
      {languages?.kind === 'choose' ? (
        <LanguagesModal
          info={languages.info}
          season={languages.target.kind === 'season' ? languages.target.season : null}
          request={languages.request}
          onSearch={(request) => answerLanguages(() => void auto(languages.target, { languages: request }))}
          onCancel={() => setLanguages(null)}
        />
      ) : null}
      {languages?.kind === 'unlikely' ? (
        <UnlikelyModal
          warning={languages.warning}
          onBack={() => answerLanguages(languages.back)}
          onAnyway={() => answerLanguages(languages.anyway)}
          onSuggestion={() => answerLanguages(languages.suggestion)}
        />
      ) : null}
      {languages?.kind === 'closest' ? (
        <ClosestModal
          title={languages.title}
          musts={languages.musts}
          copies={languages.copies}
          film={languages.target.kind === 'movie'}
          onTake={(id) => answerLanguages(() => languages.take(id))}
          onChangeLanguages={() => answerLanguages(languages.change)}
          onCancel={nothingAdded}
        />
      ) : null}
      {languages?.kind === 'subtitles' ? (
        <SubtitlesModal
          title={languages.title}
          copy={languages.copy}
          missing={languages.missing}
          onOthers={() => answerLanguages(languages.others)}
          onWithout={() => answerLanguages(languages.take)}
          onCancel={nothingAdded}
        />
      ) : null}
    </GrabContext.Provider>
  )
}
