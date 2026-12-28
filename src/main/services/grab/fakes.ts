// Batches of made-up copies, told from what the site lists alone (SPEC: Real sharers).
import type { RawRelease } from '../indexers'

const LANGUAGE = /\b(?:arabic|chinese|danish|dutch|english|finnish|french|german|greek|hindi|hungarian|italian|japanese|korean|norwegian|polish|portuguese|russian|spanish|swedish|turkish)\b/g
/** Real copies of the same rounded size do exist in two languages (Lupin, French and English): it takes three. */
const LANGUAGES_FROM = 3
/** A made-up copy is announced as widely shared; one that is not is never picked first anyway. */
const ANNOUNCED_FROM = 100

/**
 * The releases without the copies one site lists at exactly the same size under three or more
 * languages, all widely shared: a real dub never weighs the same to the byte (seen on LimeTorrents:
 * one film in French, Italian, Spanish, German and Japanese, 792,230,625 bytes each, shared by nobody).
 */
export function dropFakeBatches(releases: RawRelease[]): RawRelease[] {
  const groups = new Map<string, RawRelease[]>()
  for (const r of releases) {
    if (r.private || !r.sizeBytes || (r.seeders ?? 0) < ANNOUNCED_FROM) continue
    const key = `${r.site}|${r.sizeBytes}`
    const group = groups.get(key)
    if (group) group.push(r)
    else groups.set(key, [r])
  }
  const fake = new Set<RawRelease>()
  for (const group of groups.values()) {
    if (group.length < LANGUAGES_FROM) continue
    const spoken = group.map((r) => new Set(r.title.toLowerCase().match(LANGUAGE)))
    // A word in every name is the title's own (The Italian Job).
    const languages = new Set(spoken.flatMap((words) => [...words]).filter((word) => !spoken.every((words) => words.has(word))))
    if (languages.size < LANGUAGES_FROM) continue
    for (const r of group) fake.add(r)
    console.log(`[grab] made-up batch from ${group[0]!.site} left out: ${group.length} copies of ${group[0]!.sizeBytes} bytes, "${group[0]!.title}" and others`)
  }
  return fake.size > 0 ? releases.filter((r) => !fake.has(r)) : releases
}
