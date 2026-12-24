import type { DebridServiceId, MusicSource } from '@shared/types'

export const DEBRID_SERVICES: readonly DebridServiceId[] = ['alldebrid', 'realdebrid']

/** Music kinds the ranking list can hold; FLAC only appears when lossless is allowed. */
export const MUSIC_SOURCES: readonly MusicSource[] = ['youtubeMusic', 'mp3_320', 'flac']
