// "Import from another service": the dropped export file is read here, on this computer, into
// lines (artist, title, album, where it sat). Matching them to the catalog is the music catalog's job.
import type { ImportFile, ImportSource } from '@shared/types'
import { readAmazon } from './amazon'
import { readCsv } from './csv'
import { readDeezer } from './deezer'
import { readSpotify } from './spotify'

export { importKey } from './items'

export function readExport(source: ImportSource, name: string, bytes: Uint8Array): ImportFile {
  const items =
    source === 'spotify'
      ? readSpotify(bytes)
      : source === 'deezer'
        ? readDeezer(bytes)
        : source === 'amazon'
          ? readAmazon(bytes)
          : readCsv(name, bytes)
  return { source, items }
}
