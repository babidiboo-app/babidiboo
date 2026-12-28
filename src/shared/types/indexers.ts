// Torrent sites as Settings and setup show them (SPEC L155-170). Owned by src/main/services/indexers.

export interface SiteInfo {
  /** Prowlarr definition id ("1337x", "limetorrents", "c411") or our own ("knaben", "ext"). */
  id: string
  name: string
  /** Covers music too. */
  music: boolean
  video: boolean
  /** Covers books, comics and manga. Absent from files published before the Books tab: the site's own categories decide. */
  books?: boolean
}

/** Private tracker suggested for one app language (French: C411). */
export interface TrackerInfo {
  id: string
  name: string
  /** Fields the user must fill, in order. */
  fields: CredentialField[]
  /** How-to window for this site's account (renderer HOW_TO id); an unknown id gets the general one. */
  help?: string
}

/** What a title is, for the sites that specialise in one kind of thing (SPEC: Indexers › Content sites). */
export type ContentKind = 'anime'

/** A public site suggested for one kind of thing; asked only when the search is for that kind. */
export interface ContentSite {
  id: string
  name: string
}

/**
 * A site asked only when the others found too little for these kinds of media: a slower site, or one whose
 * sharer counts are less reliable (SPEC: Indexers › Which sites a search asks).
 */
export interface BackupSite {
  id: string
  name: string
  media: (SiteMedia | 'audiobook')[]
}

export interface RecommendedSites {
  sites: SiteInfo[]
  /** Keyed by ISO 639-1 language code; only languages with suggestions appear. */
  languages: { language: string; trackers: TrackerInfo[] }[]
  /** Sites per kind of thing. Absent from files published before release 0.1.12. */
  contents?: { kind: ContentKind; sites: ContentSite[] }[]
  /** May name sites that `sites` lists too. Absent from files published before release 0.1.45. */
  backups?: BackupSite[]
}

export interface CredentialField {
  /** Definition setting name ("username", "password", "apikey", …). */
  name: string
  /** Plain-language label already chosen by the indexers service ("Login", "Password", "API key"). */
  label: string
  kind: 'text' | 'password'
  /** May stay empty (a 2FA code, a browser identity). */
  optional?: true
}

export type SiteMedia = 'movie' | 'tv' | 'music' | 'book'

/** One site a person can pick (Prowlarr's catalogue, minus what babidiboo cannot use, plus Knaben and ExT). */
export interface CatalogEntry {
  id: string
  name: string
  description: string
  /** "fr-FR", "en-US", … */
  language: string
  privacy: 'public' | 'semi-private' | 'private'
  /** What the site carries, from its categories. Never empty. */
  media: SiteMedia[]
  /** What a person types to use it: empty for open sites. */
  fields: CredentialField[]
}

export interface IndexerAccount {
  id: number
  definitionId: string
  name: string
  enabled: boolean
  private: boolean
}
