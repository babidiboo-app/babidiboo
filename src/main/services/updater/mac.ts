// babidiboo's own macOS updater helpers. The standard Electron updater refuses unsigned apps, so the
// app downloads the new build itself (download.ts), unzips it, and after quitting a small shell
// script swaps the bundle in place and reopens it (SPEC › Platforms, packages and hosting).
import { basename, join } from 'node:path'

/** "/Applications/babidiboo.app/Contents/MacOS/babidiboo" → "/Applications/babidiboo.app"; null when not inside a .app. */
export function appBundleOf(execPath: string): string | null {
  const marker = '.app/Contents/'
  const at = execPath.indexOf(marker)
  return at === -1 ? null : execPath.slice(0, at + '.app'.length)
}

/**
 * Runs after the app has quit. The new bundle is first copied next to the old one (same folder, so the
 * two renames below are atomic), then old → .old, new → place. If anything fails the old app is put
 * back, and the app is reopened either way. Arguments arrive as positional parameters, never spliced
 * into the script, so odd characters in paths are harmless.
 *   $1 pid of the running app   $2 installed bundle   $3 downloaded bundle   $4 folder to delete after
 */
export const SWAP_SCRIPT = `
pid="$1"; app="$2"; new="$3"; leftovers="$4"
stage="$app.update"; old="$app.old"
rm -rf "$stage" "$old"
copied=0
ditto "$new" "$stage" && copied=1
tries=0
while kill -0 "$pid" 2>/dev/null && [ "$tries" -lt 200 ]; do sleep 0.3; tries=$((tries + 1)); done
if [ "$copied" = 1 ] && mv "$app" "$old"; then
  if mv "$stage" "$app"; then rm -rf "$old"; else mv "$old" "$app"; fi
fi
rm -rf "$stage" "$leftovers"
xattr -dr com.apple.quarantine "$app" 2>/dev/null
open "$app"
`

export interface SwapCommand {
  file: string
  args: string[]
}

/** The detached command that replaces `bundle` with `downloaded` once process `pid` has exited, then deletes `leftovers`. */
export function buildSwapCommand(pid: number, bundle: string, downloaded: string, leftovers: string): SwapCommand {
  return { file: '/bin/sh', args: ['-c', SWAP_SCRIPT, 'sh', String(pid), bundle, downloaded, leftovers] }
}

/** The extracted .app inside a folder listing, or null when the zip held none. */
export function findAppBundle(folder: string, entries: string[]): string | null {
  const name = entries.find((entry) => entry.endsWith('.app') && basename(entry) === entry)
  return name ? join(folder, name) : null
}
