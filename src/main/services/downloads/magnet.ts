// A magnet link built from a release's infohash, for when the site gave none and its .torrent link
// cannot be fetched (YTS mirrors answer 403 to anything that is not a browser). Public torrents get
// the big open trackers, so peers are found without waiting on the DHT alone; a private torrent's
// own tracker needs the person's passkey, so its magnet carries the hash only (a debrid service
// can still have it, and a public tracker must never be told about a private torrent).

/** Large open trackers, HTTP first: through a SOCKS proxy only TCP trackers reach anyone. */
export const OPEN_TRACKERS = [
  'http://tracker.opentrackr.org:1337/announce',
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce'
] as const

export function magnetFromHash(infohash: string, opts: { name?: string | null; private: boolean }): string {
  const parts = [`xt=urn:btih:${infohash.toLowerCase()}`]
  if (opts.name) parts.push(`dn=${encodeURIComponent(opts.name)}`)
  if (!opts.private) for (const tracker of OPEN_TRACKERS) parts.push(`tr=${encodeURIComponent(tracker)}`)
  return `magnet:?${parts.join('&')}`
}
