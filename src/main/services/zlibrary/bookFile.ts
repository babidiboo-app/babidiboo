// Is the file on disk the copy that was listed? The site can answer a web page instead of a book
// (limit used up, link expired), and such a page must never land in the user's folder as one.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'

const HEAD_BYTES = 1024

function looksRight(head: string, extension: string): boolean {
  if (/^\s*(\xef\xbb\xbf)?\s*<(!doctype\s+html|html|head|body)\b/i.test(head)) return false
  switch (extension) {
    case 'epub':
      return head.startsWith('PK')
    case 'cbz':
    case 'cbr':
      // Named one and packed as the other is common, and readers open both.
      return head.startsWith('PK') || head.startsWith('Rar!')
    case 'pdf':
      return head.includes('%PDF-')
    default:
      return true
  }
}

/** False when the file is missing, empty, a web page, or not the listed copy. */
export async function isListedCopy(path: string, copy: { extension: string; sizeBytes: number | null; md5: string | null }): Promise<boolean> {
  const size = await stat(path).then(
    (s) => s.size,
    () => 0
  )
  if (size === 0) return false
  const file = await open(path)
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0)
    if (!looksRight(buffer.toString('latin1', 0, bytesRead), copy.extension)) return false
  } finally {
    await file.close()
  }
  if (!copy.md5) return copy.sizeBytes === null || copy.sizeBytes === size
  const hash = createHash('md5')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex') === copy.md5.toLowerCase()
}
