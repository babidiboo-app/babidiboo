// Release names → facts → ranked rows (slice: releases). parseTitle reads names with the
// TypeScript port of parse-torrent-title 3.0.1 (MIT, ./ptt); rank applies SPEC › Quality for Auto,
// Interactive list and TV Shows: size per minute, seeders, languages, H.264 preference, lossless
// rules, the Downloaded mark.
export { parseTitle } from './parse'
export { rank, trustOf, SIZE_LIMITS, MIN_SEEDERS, TRUST_PIPS } from './rank'
export type { AudioFormat, FilmYears, ParsedTitle, RankInput, RankResult, Ranked } from './types'
