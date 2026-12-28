// "Pick a copy": every copy found for one target, best first, plain words. Serves movies, TV, music and books.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { targetKey } from '@shared/downloadTargets'
import { AUDIO_PREFERENCES, RESOLUTIONS, type AudioPreference, type GrabTarget, type LanguageGuessReason, type ListFilters, type ListWants, type ReleaseList, type ReleaseRow, type SpokenLanguage } from '@shared/types'
import { useNav } from '../../app/nav'
import { call } from '../../lib/babi'
import { useDownloadActivity, useTargetActivity, type GrabProgress } from '../../lib/DownloadActivity'
import { statusText } from '../../lib/downloadText'
import { useChecks } from '../../lib/useChecks'
import { BusyMark } from '../../components/BusyMark'
import { LanguageLabel, endonym, orderLanguages } from '../../components/LanguageLabel'
import { PixelIcon } from '../../components/PixelIcon'
import { SiteSteps } from '../../components/SiteSteps'
import { BackButton, Cover, errorText, formatSize, GrabScope, languageName, MarkBadge, parseLanguages, parseTarget, Pips, useGrab } from '../../components/media'
import { AlbumAlternatives } from '../music/Alternatives'
import { isAscending, nextSort, sortRows, type Sort, type SortKey } from './sort'
import { applyFilters } from './filters'
import './interactive.css'

/** Video format names are the same in every language. */
const CODEC_NAME = { hevc: 'HEVC', h264: 'H.264', av1: 'AV1' } as const

/**
 * The plain header word of a sortable column. Music and books may come from somewhere that is not a site of the
 * person's list, so theirs is called Source; what tells two copies of a book apart is the file format.
 */
function columnName(t: TFunction<'interactive'>, key: SortKey, media: ReleaseRow['media'] | undefined): string {
  if (key === 'quality' && media === 'book') return t('format')
  if (key === 'site' && (media === 'music' || media === 'book')) return t('source')
  return t(key === 'trust' ? 'trustHeading' : key)
}

/** What tells two copies of a book apart: the printing where the site states it, else the name of the copy. */
function printingText({ printing, rawName }: ReleaseRow): string {
  return [printing?.publisher, printing?.year, printing?.edition].filter(Boolean).join(' · ') || rawName
}

/** "1–26" for a run of seasons, "1 + 3" otherwise. */
function seasonSpan(seasons: readonly number[]): string {
  const sorted = [...seasons].sort((a, b) => a - b)
  const run = sorted.every((s, i) => i === 0 || s === sorted[i - 1]! + 1)
  return run && sorted.length > 2 ? `${sorted[0]}–${sorted.at(-1)}` : sorted.join(' + ')
}

/**
 * What a copy that is not the exact kind asked for brings, in plain words. A pack in an episode list: where the
 * episode comes from ("From the season 1 pack") and that only it is downloaded.
 */
function fitTag(t: TFunction<'interactive'>, target: GrabTarget, row: ReleaseRow): { from: string | null; note: string } | null {
  const fit = row.fit
  if (!fit || fit.exact) return null
  switch (target.kind) {
    case 'episode': {
      const from = fit.seasons.length === 0 ? t('fits.fromShow') : fit.seasons.length === 1 ? t('fits.fromSeason', { season: fit.seasons[0] }) : t('fits.fromSeasons', { seasons: seasonSpan(fit.seasons) })
      return { from, note: t('fits.onlyEpisode', { episode: target.episode }) }
    }
    case 'season':
      return { from: null, note: fit.holds === 'episode' ? t('fits.tag.episodes', { count: fit.episodes.length, list: fit.episodes.join(' + ') }) : t('fits.tag.multiForSeason', { season: target.season }) }
    case 'show':
      return { from: null, note: t('fits.tag.seasonForShow', { season: fit.seasons.join(' + ') }) }
    default:
      return null
  }
}

export function Interactive() {
  return (
    <GrabScope>
      <InteractivePage />
    </GrabScope>
  )
}

function InteractivePage() {
  const { t, i18n } = useTranslation('interactive')
  const nav = useNav()
  const { target: rawTarget, title: hintTitle, from, languages: rawLanguages } = nav.place.params
  const target = parseTarget(rawTarget)
  // Opened from one of Auto's windows: the languages that run searched for rank, filter and travel with the copies.
  const languages = parseLanguages(rawLanguages)
  const [list, setList] = useState<ReleaseList | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  /** The last site that joined the search, and how many copies it brought. */
  const [joined, setJoined] = useState<{ site: string; added: number } | null>(null)
  /** Sites being searched again right now, so their line does not come back meanwhile. */
  const [joining, setJoining] = useState<readonly string[]>([])
  /** Sites whose search could not be carried on: not waited for any more. */
  const [gaveUp, setGaveUp] = useState<readonly string[]>([])
  const { states, forget } = useChecks()
  const latest = useRef(0)
  /** The column the list is sorted by; null = the app's own order (Best match on top). */
  const [sort, setSort] = useState<Sort | null>(null)
  /** The person asked to see the copies that lack a must-have language; a new language choice hides them again. */
  const [showLacking, setShowLacking] = useState(false)
  // Runs what the album section below an empty list offers instead.
  const grab = useGrab()

  const load = useCallback(async () => {
    if (!target) return
    const mine = ++latest.current
    setList(null)
    setFailed(null)
    setJoined(null)
    setGaveUp([])
    setShowLacking(false)
    try {
      const result = await call('releases.list', languages ? { target, languages } : { target })
      if (mine === latest.current) setList(result)
    } catch (e) {
      if (mine === latest.current) setFailed(errorText(t, e))
    }
    // The target and languages only change with the screen, which remounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawTarget, t])
  useEffect(() => {
    void load()
  }, [load])

  // Sites left out while their check window was open (or whose window is open now). A site whose
  // check passed is searched again; its copies join the list that is on screen. Until every site
  // has answered, failed or been given up on, the list is not final: no "Best match" yet.
  const open = Object.keys(states).filter((site) => states[site] === 'shown')
  const waiting = [...new Set([...(list?.waiting ?? []), ...open])].filter((site) => states[site] !== 'failed' && states[site] !== 'passed' && !joining.includes(site) && !gaveUp.includes(site))
  const settled = list !== null && waiting.length === 0 && joining.length === 0
  // How many of this list's sites are in: the ones left out for a check or searched again are not.
  const unanswered = [...new Set([...waiting, ...joining])]
  const total = new Set([...(list?.sites ?? []), ...unanswered]).size
  const { progress: grabProgress } = useDownloadActivity()
  const progress = target ? (grabProgress.get(targetKey(target)) ?? null) : null
  const passed = list ? Object.keys(states).filter((site) => states[site] === 'passed') : []
  useEffect(() => {
    if (!target || !list || passed.length === 0) return
    const mine = latest.current
    for (const site of passed) {
      forget(site)
      setJoining((j) => [...j, site])
      call('releases.join', { target, site }).then(
        (result) => {
          if (mine !== latest.current) return
          setList(result.list)
          setJoined({ site, added: result.added })
        },
        () => setGaveUp((g) => [...g, site])
      ).finally(() => setJoining((j) => j.filter((s) => s !== site)))
    }
    // `passed` is derived from states and list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [states, list])

  /**
   * A filter changed: the bar and the hiding follow at once, then main ranks the copies already found for it (no new
   * search), so Best match and the order follow too. Joins answer for the same filters, main keeps them with the list.
   */
  const refilter = (wants: ListWants) => {
    if (!target || !list?.filters) return
    const mine = latest.current
    const before = list.filters.wants
    const withWants = (w: ListWants) => (l: ReleaseList | null) => (l?.filters ? { ...l, filters: { ...l.filters, wants: w } } : l)
    if (JSON.stringify(wants.spoken) !== JSON.stringify(before.spoken)) setShowLacking(false)
    setList(withWants(wants))
    call('releases.rerank', { target, wants }).then(
      (result) => {
        if (mine === latest.current) setList(result)
      },
      () => {
        if (mine === latest.current) setList(withWants(before))
      }
    )
  }

  const back = <BackButton place={String(from ?? 'interactive')} />
  const heading = list?.title ?? (hintTitle ? String(hintTitle) : '')
  const subtitle = sort && list ? t(settled ? 'subSorted' : 'subSortedPending', { title: heading, column: columnName(t, sort.key, list.rows[0]?.media) }) : t(settled ? 'sub' : 'subPending', { title: heading })

  return (
    <div className="pad">
      {back}
      <header className="ph">
        <div>
          <h1 className="title">{t('title')}</h1>
          {heading ? <p>{subtitle}</p> : null}
        </div>
      </header>
      {!target ? (
        <p className="empty" role="alert">
          {t('badTarget')}
        </p>
      ) : failed ? (
        <div className="stat" role="alert">
          <p>{failed}</p>
          <button className="btn" onClick={() => void load()}>
            {t('retry')}
          </button>
        </div>
      ) : !list ? (
        <Loading progress={progress} waiting={waiting} />
      ) : (
        <>
          <Notes waiting={waiting} searching={joining} joined={joined} total={total} done={total - unanswered.length} />
          {list.rows.length === 0 ? (
            <>
              <p className="empty">{'language' in target && target.language ? t('emptyIn', { language: languageName(target.language, i18n.language) }) : t('empty')}</p>
              {target.kind === 'album' ? (
                <AlbumAlternatives albumId={target.albumId} from="interactive" auto={(album) => void grab.auto(album)} interactive={(album, title) => grab.interactive(album, { title })} />
              ) : null}
            </>
          ) : (
            <Filtered list={list} sort={sort} setSort={setSort} settled={settled} refilter={refilter} showLacking={showLacking} setShowLacking={setShowLacking} />
          )}
        </>
      )}
    </div>
  )
}

/**
 * The filter bar, then the copies the filters let through, with a line for what each filter hides: the Quality one
 * clears that filter, the language one shows the copies that lack a must-have language without changing the choice.
 */
function Filtered({
  list,
  sort,
  setSort,
  settled,
  refilter,
  showLacking,
  setShowLacking
}: {
  list: ReleaseList
  sort: Sort | null
  setSort: (sort: Sort | null) => void
  settled: boolean
  refilter: (wants: ListWants) => void
  showLacking: boolean
  setShowLacking: (show: boolean) => void
}) {
  const { t, i18n } = useTranslation('interactive')
  const wants = list.filters?.wants
  const { shown, byQuality, lacking } = wants ? applyFilters(list.rows, wants, showLacking) : { shown: list.rows, byQuality: 0, lacking: [] }
  const missing = [...new Set(lacking.flatMap((r) => r.missingMust))]
  return (
    <>
      {list.filters ? <Filters filters={list.filters} rows={list.rows} refilter={refilter} /> : null}
      {byQuality > 0 && wants ? (
        <p className="hidden-count">
          <button type="button" className="link" title={t('filters.clearTip')} onClick={() => refilter({ ...wants, resolution: null })}>
            {t(shown.length === 0 && lacking.length === 0 ? 'filters.allHidden' : 'filters.hidden', { count: byQuality })}
          </button>
        </p>
      ) : null}
      {lacking.length > 0 ? (
        <p className="hidden-count">
          {showLacking ? null : `${t('filters.lacking', { count: lacking.length, languages: new Intl.ListFormat(i18n.language, { type: 'disjunction' }).format(orderLanguages(missing).map(endonym)) })} `}
          <button type="button" className="link" onClick={() => setShowLacking(!showLacking)}>
            {t(showLacking ? 'filters.hideLacking' : 'filters.showLacking', { count: lacking.length })}
          </button>
        </p>
      ) : null}
      {shown.length === 0 ? null : <Copies list={{ ...list, rows: shown }} sort={sort} setSort={setSort} settled={settled} />}
    </>
  )
}

/** Every language a chip can stand for: the original first, then the app's order. */
function chipLanguages(filters: ListFilters, rows: readonly ReleaseRow[]): AudioPreference[] {
  const { wants, defaults, originalLanguage } = filters
  const asked = [...(defaults.spoken ?? []), ...(wants.spoken ?? [])].map((s) => s.lang)
  const seen = rows.flatMap((r) => r.languages ?? [])
  const known = [...new Set([...asked, ...seen])].filter((c): c is AudioPreference => AUDIO_PREFERENCES.some((l) => l === c))
  const hasOriginal = known.includes('original')
  // The original version stands for its language: no second chip for it.
  const languages = known.filter((c) => c !== 'original' && !(hasOriginal && c === originalLanguage))
  return [...(hasOriginal ? (['original'] as const) : []), ...orderLanguages(languages)]
}

/**
 * Quality and the spoken languages that must be there, preset from the saved settings for this kind of media. Each
 * language is a chip: pressed, copies that clearly lack it are hidden. The chips are the asked languages and every
 * language a copy here says it has.
 */
function Filters({ filters, rows, refilter }: { filters: ListFilters; rows: readonly ReleaseRow[]; refilter: (wants: ListWants) => void }) {
  const { t } = useTranslation('interactive')
  const { wants, defaults, originalLanguage } = filters
  const qualities = RESOLUTIONS.filter((r) => r !== '480p' || wants.resolution === r || defaults.resolution === r)
  const spoken = wants.spoken ?? []
  const isMust = (lang: AudioPreference) => spoken.some((s) => s.lang === lang && s.need === 'must')
  const toggle = (lang: AudioPreference) => {
    let next: SpokenLanguage[]
    if (isMust(lang)) {
      // Not a must any more: it stays a nice to have when the settings ask for it, otherwise it goes.
      const nice = defaults.spoken?.some((s) => s.lang === lang) ?? false
      next = nice ? spoken.map((s) => (s.lang === lang ? { lang, need: 'nice' } : s)) : spoken.filter((s) => s.lang !== lang)
    } else {
      next = spoken.some((s) => s.lang === lang) ? spoken.map((s) => (s.lang === lang ? { lang, need: 'must' } : s)) : [...spoken, { lang, need: 'must' }]
    }
    refilter({ ...wants, spoken: next.length > 0 ? next : null })
  }
  const atDefaults = wants.resolution === defaults.resolution && JSON.stringify(wants.spoken) === JSON.stringify(defaults.spoken)
  return (
    <div className="filters list-filters">
      <label>
        <span>{t('filters.quality')}</span>
        <select className="field" value={wants.resolution ?? ''} onChange={(e) => refilter({ ...wants, resolution: qualities.find((r) => r === e.target.value) ?? null })}>
          <option value="">{t('filters.any')}</option>
          {qualities.map((r) => (
            <option key={r} value={r}>
              {r === '2160p' ? t('filters.uhd') : r}
            </option>
          ))}
        </select>
      </label>
      <div className="spoken" role="group" aria-labelledby="spoken-heading">
        <span id="spoken-heading">{t('filters.spoken')}</span>
        <span className="chiprow">
          {chipLanguages(filters, rows).map((lang) => (
            <button key={lang} type="button" className="lchip" aria-pressed={isMust(lang)} title={t('filters.chipTip')} onClick={() => toggle(lang)}>
              {lang !== 'original' ? <LanguageLabel code={lang} /> : originalLanguage ? <LanguageLabel code={originalLanguage} /> : <span>{t('filters.originalUnknown')}</span>}
              {lang === 'original' && originalLanguage ? <em>{t('filters.original')}</em> : null}
              {isMust(lang) ? <em>{t('filters.must')}</em> : null}
            </button>
          ))}
        </span>
      </div>
      {atDefaults ? null : (
        <button type="button" className="link" onClick={() => refilter(defaults)}>
          {t('filters.reset')}
        </button>
      )}
    </div>
  )
}

/** "3 of 5 sites answered" and the stepped bar of it; nothing for a single site (a count of one is noise). */
function Tally({ total, done }: { total: number; done: number }) {
  const { t } = useTranslation('downloads')
  return total >= 2 ? (
    <>
      <p className="tally">{t('stage.sitesAnswered', { count: done, total })}</p>
      <SiteSteps total={total} done={done} />
    </>
  ) : null
}

/**
 * The list is on its way: the busy mark, how many sites have answered (a thin stepped bar, one segment
 * per site), and who is still out. Names appear once few enough are left to be worth naming.
 */
function Loading({ progress, waiting }: { progress: GrabProgress | null; waiting: readonly string[] }) {
  const { t } = useTranslation('interactive')
  const { t: td } = useTranslation('downloads')
  const out = progress?.searching ?? []
  const checks = [...new Set([...waiting, ...(progress?.checks ?? [])])]
  return (
    <div className="note pending" role="status">
      <BusyMark />
      <div>
        <p>{t('loading')}</p>
        {progress ? <Tally total={progress.total} done={progress.done} /> : null}
        {out.length > 0 && out.length <= 3 ? <p>{td('stage.waitingForSites', { sites: out.join(', ') })}</p> : null}
        {checks.length > 0 ? <p>{t('waiting', { count: checks.length, sites: checks.join(', ') })}</p> : null}
      </div>
    </div>
  )
}

/**
 * Plain lines above the list. While a site has not answered yet (waiting for its human check, or being
 * searched again after it) one persistent line says so and names it, with the busy mark and the count of
 * sites that have answered; when every site has answered it goes, and the last site that joined is named.
 */
function Notes({ waiting, searching, joined, total, done }: { waiting: readonly string[]; searching: readonly string[]; joined: { site: string; added: number } | null; total: number; done: number }) {
  const { t } = useTranslation('interactive')
  return (
    <>
      {waiting.length > 0 || searching.length > 0 ? (
        <div className="note pending" role="status">
          <BusyMark />
          <div>
            <Tally total={total} done={done} />
            {searching.length > 0 ? <p>{t('searchingMore', { sites: searching.join(', ') })}</p> : null}
            {waiting.length > 0 ? <p>{t('waiting', { count: waiting.length, sites: waiting.join(', ') })}</p> : null}
          </div>
        </div>
      ) : null}
      {joined ? (
        <p className="note tip" role="status">
          {t(joined.added > 0 ? 'joined' : 'joinedNothing', { site: joined.site })}
        </p>
      ) : null}
    </>
  )
}

/**
 * What a video copy speaks: its stated languages (and the must-haves it lacks, when those are shown), or, when it
 * says nothing, "Not stated" with what it most likely speaks and why.
 */
function Spoken({ row, target, originalLanguage }: { row: ReleaseRow; target: GrabTarget; originalLanguage: string | null }) {
  const { t } = useTranslation('interactive')
  if (row.languages && row.languages.length > 0) {
    const stated = orderLanguages(row.languages)
    return (
      <div className="l">
        {stated.map((code, i) => (
          <span key={code} className="langlist">
            {i > 0 ? '+ ' : null}
            <LanguageLabel code={code} />
          </span>
        ))}
        {orderLanguages(row.missingMust).map((code) => (
          <span key={code} className="miss">
            {t('lang.lacks', { language: endonym(code) })}
          </span>
        ))}
      </div>
    )
  }
  const guess = row.languageGuess?.[0]
  const why = (reason: LanguageGuessReason): string =>
    reason === 'original'
      ? t(target.kind === 'movie' ? 'lang.why.originalFilm' : 'lang.why.originalShow')
      : reason === 'site'
        ? t('lang.why.site', { site: row.site, language: endonym(guess?.lang ?? '') })
        : t(reason === 'dual' ? 'lang.why.dual' : 'lang.why.multi', { original: originalLanguage ? endonym(originalLanguage) : t('lang.theOriginal') })
  return (
    <div className="l">
      <span className="ns">{t('lang.notStated')}</span>
      {guess ? (
        <span className="likely">
          {t('lang.probably', { language: endonym(guess.lang) })}
          {guess.reasons.map((r) => (
            <small key={r}>{why(r)}</small>
          ))}
        </span>
      ) : null}
    </div>
  )
}

/** `settled`: every site has answered, so the app's best pick can be marked; before that it could still change. */
function Copies({ list, sort, setSort, settled }: { list: ReleaseList; sort: Sort | null; setSort: (sort: Sort | null) => void; settled: boolean }) {
  const { t, i18n } = useTranslation('interactive')
  const { t: td } = useTranslation('downloads')
  const grab = useGrab()
  const activity = useTargetActivity(list.target)
  /** The copy the person pressed: it shows the busy mark and then the live status; the others wait. */
  const [chosen, setChosen] = useState<string | null>(null)
  const working = activity.kind === 'pending' || activity.kind === 'live'
  const workingText = activity.kind === 'live' ? statusText(td, activity.row) : activity.kind === 'pending' ? t('common:actions.busy') : null
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const [got, setGot] = useState<ReadonlySet<string>>(new Set())
  const media = list.rows[0]?.media
  const music = media === 'music'
  /** Room for a cover in every row, so the words line up. */
  const covers = list.rows.some((row) => row.printing?.coverUrl)
  /** An episode list: every button says which episode it gets, packs included. */
  const episode = list.target.kind === 'episode' ? list.target.episode : null
  const downloadName = episode === null ? t('download') : t('getEpisodeTip', { episode })
  // Video copies and books get a column of their own for the site; music keeps its Source column, which says where each copy came from.
  const cols = `${music ? '' : ' site'}${episode === null ? '' : ' ep'}`
  const rows = useMemo(() => sortRows(list.rows, sort, i18n.language), [list.rows, sort, i18n.language])

  const toggle = (id: string) =>
    setOpened((s) => {
      const next = new Set(s)
      if (!next.delete(id)) next.add(id)
      return next
    })
  const download = async (row: ReleaseRow) => {
    setChosen(row.id)
    const outcome = await grab.pick(list.target, row.id)
    if (outcome && (outcome.status === 'queued' || outcome.status === 'alreadyQueued')) setGot((s) => new Set(s).add(row.id))
  }
  /** A heading you can press to sort by that column; the arrow shows the direction while it is the active one. */
  const heading = (key: SortKey) => {
    const label = columnName(t, key, media)
    const active = sort?.key === key ? sort : null
    return (
      <button className={`shl${active ? ' on' : ''}`} aria-pressed={active !== null} aria-label={t('sortBy', { column: label })} title={t('sortBy', { column: label })} onClick={() => setSort(nextSort(sort, key))}>
        {label}
        {active ? <PixelIcon name={isAscending(active) ? 'sortUp' : 'sortDown'} size={9} /> : null}
      </button>
    )
  }

  return (
    <>
      <div className={`shop-h${cols}`}>
        {heading('quality')}
        {heading('size')}
        {music ? null : <span>{t('language')}</span>}
        {heading('site')}
        {heading('trust')}
        <span />
        <span />
      </div>
      <div className="list">
        {rows.map((row) => {
          const open = opened.has(row.id)
          const best = settled && row.id === list.bestId
          const tag = fitTag(t, list.target, row)
          const share = row.fit?.episodeBytes ?? null
          const musicGuess = row.guessedMusic ? t(`common:grab.musicUnsure.formats.${row.guessedMusic}`) : null
          return (
            <div key={row.id} className={`shop-r${best ? ' best' : ''}${(row.guessedCodec && !row.codec) || musicGuess ? ' guess' : ''}${cols}`}>
              <span className="cur" />
              <div className={covers ? 'q covers' : 'q'}>
                {row.printing?.coverUrl ? (
                  <div className="cov">
                    <Cover src={row.printing.coverUrl} fallback={null} />
                  </div>
                ) : null}
                {best ? (
                  <span className="chip best">
                    <PixelIcon name="star" size={11} />
                    {t('bestMatch')}
                  </span>
                ) : null}
                <b>
                  {row.codec ? `${row.qualityLabel} (${CODEC_NAME[row.codec]})` : row.qualityLabel || t('formatNotStated')}
                  {!row.codec && row.guessedCodec ? (
                    <>
                      {' '}
                      <span className="guess-codec" title={t(`guessTip.${row.guessedCodec.confidence}`, { codec: CODEC_NAME[row.guessedCodec.codec] })}>
                        ({CODEC_NAME[row.guessedCodec.codec]}?)
                      </span>
                    </>
                  ) : null}
                  {musicGuess ? (
                    <>
                      {' '}
                      <span className="guess-codec" title={t('guessTip.music', { format: musicGuess })}>
                        ({musicGuess}?)
                      </span>
                    </>
                  ) : null}
                </b>
                {row.media === 'book' ? <span className="mute printing">{printingText(row)}</span> : null}
                {row.smallerFile ? <span className="mute">{t('smallerFile')}</span> : null}
                {row.version && row.version !== 'standard' ? <span className="chip kind">{t(`common:grab.versions.names.${row.version}`)}</span> : null}
                {tag?.from ? <span className="chip kind">{tag.from}</span> : null}
                {tag ? <span className="mute">{tag.note}</span> : null}
                {row.becomesMp3 ? <span className="mute">{t('becomesMp3')}</span> : null}
                {row.media === 'book' ? null : <Pips filled={row.qualityPips} max={5} />}
                {row.downloaded || (got.has(row.id) && activity.kind === 'idle') ? <MarkBadge mark="downloaded" /> : null}
                {working && chosen === row.id ? (
                  <span className="live-text" role="status">
                    {workingText}
                  </span>
                ) : null}
              </div>
              {share !== null ? (
                <div className="size2">
                  <span>{t('aboutSize', { size: formatSize(share, i18n.language) })}</span>
                  {row.sizeBytes === null ? null : <small>{t('packSize', { size: formatSize(row.sizeBytes, i18n.language) })}</small>}
                </div>
              ) : (
                <div>{row.sizeBytes === null ? '' : tag?.from ? t('packSize', { size: formatSize(row.sizeBytes, i18n.language) }) : formatSize(row.sizeBytes, i18n.language)}</div>
              )}
              {music ? null : <Spoken row={row} target={list.target} originalLanguage={list.filters?.originalLanguage ?? null} />}
              {music ? <div className="l">{t(`sources.${row.source}`)}</div> : <div className="s">{row.source === 'zlibrary' ? t('sources.zlibrary') : row.site}</div>}
              <div className={`t${row.trust === 'veryPopular' ? ' v3' : row.trust === 'risky' ? ' v0' : ''}`}>
                {row.trust === null ? null : row.trust === 'risky' ? (
                  <span className="chip warn">
                    <PixelIcon name="warn" size={12} />
                    {t('trust.risky')}
                  </span>
                ) : (
                  <>
                    <Pips filled={row.trustPips} max={3} />
                    <span>{t(`trust.${row.trust}`)}</span>
                  </>
                )}
              </div>
              <button className="btn sm tgl" aria-expanded={open} onClick={() => toggle(row.id)}>
                <PixelIcon name="chev" size={9} />
                {t('details')}
              </button>
              {working ? (
                // Not `disabled`: it keeps keyboard focus. The pressed copy shows the busy mark; the rest simply wait.
                <button
                  className={`btn sm pri dl${episode === null ? ' ib' : ''}${chosen === row.id ? ' busy' : ' wait'}`}
                  aria-disabled="true"
                  aria-busy={chosen === row.id}
                  aria-label={chosen === row.id ? (workingText ?? downloadName) : episode === null ? downloadName : undefined}
                  title={chosen === row.id ? (workingText ?? downloadName) : downloadName}
                >
                  {chosen === row.id ? <BusyMark /> : episode === null ? <PixelIcon name="down" size={18} /> : t('getEpisode', { episode })}
                </button>
              ) : episode === null ? (
                <button className="btn ib sm pri dl" aria-label={downloadName} title={downloadName} onClick={() => void download(row)}>
                  <PixelIcon name="down" size={18} />
                </button>
              ) : (
                <button className="btn sm pri dl" title={downloadName} onClick={() => void download(row)}>
                  {t('getEpisode', { episode })}
                </button>
              )}
              {open ? (
                <div className="det">
                  {t('fileName')} <b>{row.rawName}</b>
                  {row.printing?.pages ? (
                    <>
                      <br />
                      {t('books:editions.pages', { count: row.printing.pages })}
                    </>
                  ) : null}
                  {music ? (
                    <>
                      <br />
                      {t('foundOn')} <b>{row.site}</b>
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
    </>
  )
}
