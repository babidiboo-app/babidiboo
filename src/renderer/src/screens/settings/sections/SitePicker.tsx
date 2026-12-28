// The one way to choose sites, in Settings only: the whole catalogue, searchable and
// filterable. Ticking an open site adds it; ticking a site that needs an account asks for the
// details first and only a successful check adds it. Unticking removes. The recommended set is
// ticked by default; unticking one of them turns the set into the person's own list.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { isAppError } from '@shared/errors'
import type { CatalogEntry, IndexerAccount, SiteMedia } from '@shared/types'
import { call, on } from '../../../lib/babi'
import { useErrorText, useReport } from '../report'
import { FieldInputs } from './FieldInputs'
import { SignupChoices } from '../../signup/SignupChoices'
import { HowToButton, type HowToId } from './HowToWindow'
import type { SitesData } from './useSites'

const MEDIA: SiteMedia[] = ['movie', 'tv', 'music', 'book']

const baseLanguage = (code: string): string => code.split('-')[0]!.toLowerCase()

export function languageName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(code) ?? code
  } catch {
    return code
  }
}

/** Every site of the recommended set, each once: the general ones, the ones asked for one kind of thing only (Nyaa for anime), the backups. */
export const recommendedSiteIds = (sites: SitesData): string[] => [
  ...new Set([
    ...(sites.recommended?.sites ?? []).map((s) => s.id),
    ...(sites.recommended?.contents ?? []).flatMap((c) => c.sites.map((s) => s.id)),
    ...(sites.recommended?.backups ?? []).map((s) => s.id)
  ])
]

/** Ids of the sites that are on: the recommended set while it is on, plus every enabled account. */
export function chosenSiteIds(sites: SitesData, useRecommended: boolean): Set<string> {
  const ids = new Set(useRecommended ? recommendedSiteIds(sites) : [])
  for (const a of sites.accounts) if (a.enabled) ids.add(a.definitionId)
  return ids
}

interface Props {
  sites: SitesData
  /** Whether the recommended set is on as a whole. */
  useRecommended: boolean
  onUseRecommended(on: boolean): void
}

type Access = 'all' | 'open' | 'account'

/** The whole catalogue, loaded once per mount; null until it arrives. */
export function useCatalog(): CatalogEntry[] | null {
  const report = useReport()
  const [catalog, setCatalog] = useState<CatalogEntry[] | null>(null)
  useEffect(() => {
    let live = true
    call('indexers.catalog').then((list) => live && setCatalog(list), report)
    return () => {
      live = false
    }
    // report only changes identity with the owner's render; one load per mount is the point
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return catalog
}

/** Turns sites on and off, one change at a time; a failure is reported in plain words. */
export function useSiteSwitch(sites: SitesData) {
  const report = useReport()
  const [busy, setBusy] = useState<string | null>(null)
  return {
    busy,
    async run(id: string, work: () => Promise<void>) {
      setBusy(id)
      try {
        await work()
      } catch (error) {
        report(error)
      } finally {
        setBusy(null)
      }
    },
    async addOpen(id: string) {
      sites.accountSaved(await call('indexers.saveAccount', { definitionId: id, credentials: {}, enabled: true }))
    },
    async remove(id: string) {
      const account = sites.accounts.find((a) => a.definitionId === id)
      if (!account) return
      await call('indexers.removeAccount', { id: account.id })
      sites.accountRemoved(account.id)
    },
    /** Take the recommended set apart into the person's own list, minus `except`. */
    async leaveRecommended(except: string, catalog: CatalogEntry[]) {
      const known = new Set(catalog.map((e) => e.id))
      for (const id of recommendedSiteIds(sites)) {
        if (id === except || !known.has(id) || sites.accounts.some((a) => a.definitionId === id && a.enabled)) continue
        sites.accountSaved(await call('indexers.saveAccount', { definitionId: id, credentials: {}, enabled: true }))
      }
    }
  }
}

interface FormProps {
  entry: CatalogEntry
  /** Keeps field ids unique when the same site shows in two lists. */
  idPrefix: string
  onSaved(account: IndexerAccount): void
  /** Absent on a page that explains the account itself: no introduction, no Cancel, no how-to button. */
  onCancel?(): void
  /** The how-to window for this site's account; the general one when unset. */
  howTo?: HowToId
}

/** The site whose own pages babidiboo can open to sign up or in. */
export const SIGNUP_SITE = 'c411'

/** The ways into that site's own pages, where babidiboo picks up the new key; the box for it is there too. */
export function SiteSignup({ entry, onSaved }: Pick<FormProps, 'entry' | 'onSaved'>) {
  // Also when the window was closed before the key was checked.
  useEffect(() => on('indexers.accountSaved', (account) => (account.definitionId === SIGNUP_SITE ? onSaved(account) : undefined)), [onSaved])
  return <SignupChoices site={SIGNUP_SITE} keyForm={<AccountForm entry={entry} idPrefix="signup" onSaved={onSaved} />} />
}

/** The boxes to fill, then Check and save. */
export function AccountForm({ entry, idPrefix, onSaved, onCancel, howTo = 'site' }: FormProps) {
  const { t } = useTranslation('settings')
  const errorText = useErrorText()
  const [values, setValues] = useState<Record<string, string>>({})
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    const missing = entry.fields.some((f) => !f.optional && (values[f.name] ?? '').trim() === '')
    if (missing) {
      setProblem(t('sites.fillAll', { name: entry.name }))
      return
    }
    setBusy(true)
    setProblem(null)
    try {
      const credentials = Object.fromEntries(entry.fields.map((f) => [f.name, (values[f.name] ?? '').trim()]))
      onSaved(await call('indexers.saveAccount', { definitionId: entry.id, credentials, enabled: true }))
    } catch (error) {
      const code = isAppError(error) ? error.code : null
      setProblem(
        code === 'FORBIDDEN'
          ? t('sites.checkRefused', { name: entry.name })
          : code === 'SERVICE_BUSY'
            ? t('sites.checkPending', { name: entry.name })
            : code === 'NOT_IMPLEMENTED'
              ? t('sites.unsupported', { name: entry.name })
              : errorText(error)
      )
      setBusy(false)
    }
  }

  return (
    <form
      className="siteform"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      {onCancel ? <p className="help">{t('sites.accountIntro', { name: entry.name })}</p> : null}
      <FieldInputs
        idPrefix={`${idPrefix}-${entry.id}`}
        fields={entry.fields}
        values={values}
        saved={false}
        onChange={(field, value) => {
          setProblem(null)
          setValues((v) => ({ ...v, [field]: value }))
        }}
      />
      {problem ? (
        <div className="okline bad" role="alert">
          {problem}
        </div>
      ) : null}
      <div className="btns">
        <button type="submit" className="btn pri sm" disabled={busy}>
          {busy ? t('sites.checking') : t('sites.checkSave')}
        </button>
        {onCancel ? (
          <>
            <button type="button" className="btn sm" disabled={busy} onClick={onCancel}>
              {t('cancel')}
            </button>
            <HowToButton id={howTo} name={entry.name} />
          </>
        ) : null}
      </div>
    </form>
  )
}

interface RowProps {
  entry: CatalogEntry
  /** "site" in the picker, "tracker" in the language lists: keeps ids unique when both show. */
  idPrefix: string
  isOn: boolean
  recommended: boolean
  disabled: boolean
  /** The account form is open under the row. */
  asking: boolean
  onToggle(): void
  onCancel(): void
  onSaved(account: IndexerAccount): void
  /** Shown under the row whether it is ticked or not (when a content site is asked). */
  extra?: ReactNode
  /** The how-to window for this site's account (see AccountForm). */
  howTo?: HowToId
}

/**
 * One tickable site: name, tags, one-line description (our own plain words for the sites we suggest,
 * the catalogue's otherwise). A tick on a site that needs an account shows the box ticked with its
 * form open; only a passing check adds it, Cancel or an untick closes it.
 */
export function SiteRow({ entry, idPrefix, isOn, recommended, disabled, asking, onToggle, onCancel, onSaved, extra, howTo }: RowProps) {
  const { t, i18n } = useTranslation('settings')
  const nameId = `${idPrefix}-name-${entry.id}`
  const descId = `${idPrefix}-desc-${entry.id}`
  const aboutKey = `sites.trackerAbout.${entry.id}`
  const description = i18n.exists(aboutKey, { ns: 'settings' }) ? t(aboutKey) : entry.description
  return (
    <li className={isOn ? 'site on' : 'site'}>
      <label className="srow">
        <input
          type="checkbox"
          checked={isOn || asking}
          disabled={disabled}
          aria-labelledby={nameId}
          aria-describedby={descId}
          aria-expanded={entry.privacy !== 'public' && !isOn ? asking : undefined}
          onChange={onToggle}
        />
        <span className="sbody">
          <span className="stop">
            <b id={nameId}>{entry.name}</b>
            {recommended ? <span className="chip rec">{t('sites.recommendedTag')}</span> : null}
            {entry.privacy !== 'public' ? <span className="chip kind">{t('sites.accountTag')}</span> : null}
          </span>
          <span id={descId} className="sdesc mute" title={description}>
            {description}
          </span>
        </span>
        <span className="smeta mute">
          <span>{entry.media.map((m) => t(`sites.media.${m}`)).join(' · ')}</span>
          <span>{languageName(baseLanguage(entry.language), i18n.language)}</span>
        </span>
      </label>
      {extra ? <div className="sextra">{extra}</div> : null}
      {asking && !isOn ? (
        <>
          {entry.id === SIGNUP_SITE ? <SiteSignup entry={entry} onSaved={onSaved} /> : null}
          <AccountForm entry={entry} idPrefix={idPrefix} onCancel={onCancel} onSaved={onSaved} howTo={howTo} />
        </>
      ) : null}
    </li>
  )
}

export function SitePicker({ sites, useRecommended, onUseRecommended }: Props) {
  const { t, i18n } = useTranslation('settings')
  const catalog = useCatalog()
  const sw = useSiteSwitch(sites)
  const [query, setQuery] = useState('')
  const [media, setMedia] = useState<SiteMedia | 'all'>('all')
  const [language, setLanguage] = useState('all')
  const [access, setAccess] = useState<Access>('all')
  const [asking, setAsking] = useState<string | null>(null)

  const recommendedIds = useMemo(() => new Set(recommendedSiteIds(sites)), [sites])
  const chosen = chosenSiteIds(sites, useRecommended)

  const languages = useMemo(() => {
    const codes = [...new Set((catalog ?? []).map((e) => baseLanguage(e.language)))]
    return codes.map((code) => ({ code, name: languageName(code, i18n.language) })).sort((a, b) => a.name.localeCompare(b.name, i18n.language))
  }, [catalog, i18n.language])

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return (catalog ?? [])
      .filter((e) => media === 'all' || e.media.includes(media))
      .filter((e) => language === 'all' || baseLanguage(e.language) === language)
      .filter((e) => access === 'all' || (access === 'open') === (e.privacy === 'public'))
      .filter((e) => needle === '' || e.name.toLowerCase().includes(needle) || e.description.toLowerCase().includes(needle))
      .sort((a, b) => Number(recommendedIds.has(b.id)) - Number(recommendedIds.has(a.id)) || a.name.localeCompare(b.name))
  }, [catalog, query, media, language, access, recommendedIds])

  const toggle = (entry: CatalogEntry) => {
    if (sw.busy) return
    const isOn = chosen.has(entry.id)
    if (!isOn && entry.privacy !== 'public') {
      setAsking(asking === entry.id ? null : entry.id)
      return
    }
    void sw.run(entry.id, async () => {
      if (!isOn) return sw.addOpen(entry.id)
      if (useRecommended && recommendedIds.has(entry.id)) {
        await sw.leaveRecommended(entry.id, catalog ?? [])
        onUseRecommended(false)
      }
      await sw.remove(entry.id)
    })
  }

  return (
    <div className="picker">
      <div className="filters">
        <input
          className="field"
          type="search"
          aria-label={t('sites.searchLabel')}
          placeholder={t('sites.searchLabel')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select className="field" aria-label={t('sites.filterMedia')} value={media} onChange={(e) => setMedia(e.target.value as SiteMedia | 'all')}>
          <option value="all">{t('sites.mediaAll')}</option>
          {MEDIA.map((m) => (
            <option key={m} value={m}>
              {t(`sites.media.${m}`)}
            </option>
          ))}
        </select>
        <select className="field" aria-label={t('sites.filterLanguage')} value={language} onChange={(e) => setLanguage(e.target.value)}>
          <option value="all">{t('sites.languageAll')}</option>
          {languages.map((l) => (
            <option key={l.code} value={l.code}>
              {l.name}
            </option>
          ))}
        </select>
        <select className="field" aria-label={t('sites.filterAccess')} value={access} onChange={(e) => setAccess(e.target.value as Access)}>
          <option value="all">{t('sites.accessAll')}</option>
          <option value="open">{t('sites.accessOpen')}</option>
          <option value="account">{t('sites.accessAccount')}</option>
        </select>
      </div>
      <p className="help count" aria-live="polite">
        {t('sites.shown', { count: shown.length, chosen: chosen.size })}
      </p>
      <ul className="sitelist" aria-label={t('sites.listLabel')}>
        {catalog === null ? <li className="empty">{t('sites.loading')}</li> : null}
        {catalog !== null && shown.length === 0 ? <li className="empty">{t('sites.noResults')}</li> : null}
        {shown.map((entry) => {
          const isOn = chosen.has(entry.id)
          return (
            <SiteRow
              key={entry.id}
              entry={entry}
              idPrefix="site"
              isOn={isOn}
              recommended={recommendedIds.has(entry.id)}
              disabled={sw.busy !== null}
              asking={asking === entry.id}
              onToggle={() => toggle(entry)}
              onCancel={() => setAsking(null)}
              onSaved={(account) => {
                sites.accountSaved(account)
                setAsking(null)
              }}
            />
          )
        })}
      </ul>
    </div>
  )
}
