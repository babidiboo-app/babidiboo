// Linux window association. On Wayland a window has no icon of its own: the compositor takes the
// window's app_id (Electron sets it from `desktopName` in package.json, "babidiboo.desktop") and
// looks for a desktop entry of that name, then shows that entry's Icon. A deb, rpm or pacman
// package installs that entry; an AppImage or a `pnpm dev` run does not, so the taskbar shows a
// generic logo. ensureDesktopEntry() fills that gap with a per-user entry and icons.
import { access, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'

/** Must equal `desktopName` in package.json and `StartupWMClass`/`Icon` in electron-builder.yml. */
export const DESKTOP_ID = 'babidiboo'
const SIZED_ICON = /^(\d+)x\1\.png$/

export interface DesktopEntryOptions {
  /** XDG_DATA_HOME, normally ~/.local/share. The entry and icons go below it. */
  dataHome: string
  /** XDG_DATA_DIRS: when one of them already holds the entry (a system package), nothing is written. */
  dataDirs: string[]
  /** Command line that starts this build: program first, then its arguments. */
  command: string[]
  /** Folder with <n>x<n>.png files (resources/icons). */
  iconsDir: string
  /** NoDisplay: matches running windows but stays out of the launcher menu (dev runs, whose command is a checkout). */
  hidden: boolean
  name: string
  comment: string
}

export type DesktopEntryResult = 'system' | 'unchanged' | 'installed'

/** One Exec argument, quoted as the Desktop Entry spec asks (reserved characters escaped inside double quotes). */
export function execArg(arg: string): string {
  return `"${arg.replace(/(["`$\\])/g, '\\$1').replace(/%/g, '%%')}"`
}

export function renderDesktopEntry(options: Pick<DesktopEntryOptions, 'command' | 'hidden' | 'name' | 'comment'>): string {
  const lines = [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${options.name}`,
    `Comment=${options.comment}`,
    `Exec=${[...options.command.map(execArg), '%U'].join(' ')}`,
    `Icon=${DESKTOP_ID}`,
    'Terminal=false',
    'Categories=Network;FileTransfer;AudioVideo;',
    `StartupWMClass=${DESKTOP_ID}`
  ]
  if (options.hidden) lines.push('NoDisplay=true')
  return `${lines.join('\n')}\n`
}

/** XDG_DATA_DIRS value, or the spec's default when unset. */
export function parseDataDirs(value: string | undefined): string[] {
  const dirs = (value ?? '').split(delimiter).filter(Boolean)
  return dirs.length > 0 ? dirs : ['/usr/local/share', '/usr/share']
}

/** Writes `bytes` unless the file already holds exactly that. Returns whether it wrote. */
async function writeIfChanged(path: string, bytes: string | Buffer): Promise<boolean> {
  const current = await readFile(path).catch(() => null)
  if (current !== null && Buffer.compare(Buffer.from(current), Buffer.from(bytes)) === 0) return false
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, bytes)
  return true
}

/** The per-user icons ensureDesktopEntry writes: each <n>x<n>.png in iconsDir and where it goes. */
async function userIcons(options: DesktopEntryOptions): Promise<{ source: string; target: string }[]> {
  const icons: { source: string; target: string }[] = []
  for (const icon of await readdir(options.iconsDir)) {
    const size = SIZED_ICON.exec(icon)?.[1]
    if (!size) continue
    const target = join(options.dataHome, 'icons', 'hicolor', `${size}x${size}`, 'apps', `${DESKTOP_ID}.png`)
    icons.push({ source: join(options.iconsDir, icon), target })
  }
  return icons
}

/**
 * Makes sure the desktop can find `babidiboo.desktop` and its icon. When a system package already
 * installed the entry, removes the per-user entry and icons an earlier AppImage or dev run wrote:
 * a per-user entry with the same name hides the package's one, so the launcher would show the old
 * command, or nothing at all when that entry was a hidden dev one. Otherwise writes
 * ~/.local/share/applications/babidiboo.desktop and the hicolor icons, rewriting them only when
 * they differ (so a moved AppImage or checkout updates).
 */
export async function ensureDesktopEntry(options: DesktopEntryOptions): Promise<DesktopEntryResult> {
  const file = `${DESKTOP_ID}.desktop`
  const userEntry = join(options.dataHome, 'applications', file)
  for (const dir of options.dataDirs.filter((d) => d !== options.dataHome)) {
    if (!(await access(join(dir, 'applications', file)).then(() => true, () => false))) continue
    // Only an entry this code wrote is removed; one the user wrote by hand stays.
    const current = await readFile(userEntry, 'utf8').catch(() => null)
    if (current?.split('\n').includes(`StartupWMClass=${DESKTOP_ID}`)) {
      await rm(userEntry)
      for (const { target } of await userIcons(options)) await rm(target, { force: true })
    }
    return 'system'
  }

  let changed = await writeIfChanged(userEntry, renderDesktopEntry(options))
  for (const { source, target } of await userIcons(options)) {
    if (await writeIfChanged(target, await readFile(source))) changed = true
  }
  return changed ? 'installed' : 'unchanged'
}
