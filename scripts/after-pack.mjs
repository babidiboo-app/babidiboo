// electron-builder hook (afterPack): runs on the unpacked app of every target before it is packed
// into an installer. Everything in there carries the time it was copied or generated; zip and the
// Windows installer record file times, so set them all to the date of the commit (SOURCE_DATE_EPOCH,
// set by scripts/dist.mjs). A build then says nothing about when it was made.
import { lutimesSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

function stamp(dir, time) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) stamp(path, time)
    lutimesSync(path, time, time)
  }
  lutimesSync(dir, time, time)
}

export default function afterPack(context) {
  const epoch = process.env.SOURCE_DATE_EPOCH
  if (!/^\d+$/.test(epoch ?? '')) throw new Error('SOURCE_DATE_EPOCH is not set: build with scripts/dist.mjs (pnpm dist:*).')
  stamp(context.appOutDir, new Date(Number(epoch) * 1000))
}
