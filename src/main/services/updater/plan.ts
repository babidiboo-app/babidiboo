// Which update mechanism a given install uses (SPEC › Platforms, packages and hosting › Updates, per-format table):
//   Windows installer, Linux AppImage → download in the background, install when the app quits.
//   Linux .deb / .rpm / Arch package   → download and install only when the person says so; install asks for the computer password.
//   macOS                              → babidiboo's own updater (the standard one refuses unsigned apps), also asking first.
//   Anything else (dev run, unpacked folder, unknown package kind) → no updates.
// deb/rpm/pacman install through babidiboo's own password window when the package set it up
// (decideInstall), else through electron-updater's.
import { dirname } from 'node:path'

export type LinuxPackageType = 'deb' | 'rpm' | 'pacman'

/** File extension of the installer electron-updater downloads for a native plan. */
export type InstallFileKind = 'exe' | 'AppImage' | LinuxPackageType

export interface InstallFacts {
  platform: NodeJS.Platform
  /** False when running from source (electron-vite dev / preview). */
  packaged: boolean
  /** The APPIMAGE environment variable is set (AppImage runtime sets it). */
  appImage: boolean
  /** Content of <resources>/package-type written by electron-builder for fpm targets, else null. */
  packageType: string | null
}

/** electron-updater does the download and the install. */
export interface NativePlan {
  kind: 'native'
  file: InstallFileKind
  needsPassword: boolean
  installOnQuit: boolean
}

export type UpdatePlan =
  | NativePlan
  /** babidiboo's own macOS updater. */
  | { kind: 'mac' }
  | { kind: 'none'; reason: 'not-packaged' | 'unmanaged' }

const PASSWORD_PACKAGES: Record<string, LinuxPackageType> = { deb: 'deb', rpm: 'rpm', pacman: 'pacman' } satisfies Record<LinuxPackageType, LinuxPackageType>

export function decidePlan(facts: InstallFacts): UpdatePlan {
  if (!facts.packaged) return { kind: 'none', reason: 'not-packaged' }
  switch (facts.platform) {
    case 'win32':
      return { kind: 'native', file: 'exe', needsPassword: false, installOnQuit: true }
    case 'darwin':
      return { kind: 'mac' }
    case 'linux':
      if (facts.packageType && Object.hasOwn(PASSWORD_PACKAGES, facts.packageType))
        return { kind: 'native', file: PASSWORD_PACKAGES[facts.packageType]!, needsPassword: true, installOnQuit: false }
      if (facts.appImage && !facts.packageType) return { kind: 'native', file: 'AppImage', needsPassword: false, installOnQuit: true }
      return { kind: 'none', reason: 'unmanaged' }
    default:
      return { kind: 'none', reason: 'unmanaged' }
  }
}

/** The polkit action of the password window (resources/linux/app.babidiboo.update.policy). */
export const UPDATE_ACTION_ID = 'app.babidiboo.update'
/** Where the deb, rpm and pacman packages put that action (fpm in electron-builder.yml). */
export const UPDATE_POLICY_PATH = `/usr/share/polkit-1/actions/${UPDATE_ACTION_ID}.policy`
/**
 * resources/linux/install-update.sh as the packages install it (/opt/<productName>/resources,
 * extraResources in electron-builder.yml). The action's exec.path names this exact path: pkexec shows
 * the action's message only for it.
 */
export const UPDATE_HELPER_PATH = '/opt/babidiboo/resources/install-update.sh'

/** What babidiboo's own password window needs on this computer. */
export interface OwnInstallFacts {
  /** The helper is in place and only root can change it (see probeOwnInstall). */
  helper: boolean
  /** The polkit action is installed. */
  policy: boolean
  /** pkexec's path, found on PATH, or null. */
  pkexec: string | null
}

/**
 * How a downloaded deb/rpm/pacman update installs: pkexec runs the helper, so the password window
 * says "babidiboo wants to install its update", or electron-updater runs the package manager through
 * its own pkexec call, whose window shows the raw command. Every other plan uses electron-updater.
 */
export type InstallRoute = { kind: 'pkexec'; command: string; args: string[] } | { kind: 'electron-updater' }

/** `file`: the downloaded package (absolute path). */
export function decideInstall(plan: NativePlan, facts: OwnInstallFacts, file: string): InstallRoute {
  if (!plan.needsPassword || !Object.hasOwn(PASSWORD_PACKAGES, plan.file)) return { kind: 'electron-updater' }
  if (!facts.helper || !facts.policy || !facts.pkexec) return { kind: 'electron-updater' }
  // --disable-internal-agent, as electron-updater: no text prompt on a terminal, the desktop's window only.
  return { kind: 'pkexec', command: facts.pkexec, args: ['--disable-internal-agent', UPDATE_HELPER_PATH, plan.file, file] }
}

/**
 * What pkexec's exit code means (man pkexec): the helper's own code when it ran (0 installed), 126 when
 * the person closed the password window, 127 when not allowed. The helper never exits 126 or 127.
 * `null`: a signal ended it.
 */
export function pkexecOutcome(code: number | null): 'installed' | 'cancelled' | 'failed' {
  if (code === 0) return 'installed'
  if (code === 126) return 'cancelled'
  return 'failed'
}

/** The parts of node:fs probeOwnInstall uses (lstat does not follow a symlink). */
export interface ProbeFs {
  lstat(path: string): Promise<{ isFile(): boolean; isDirectory(): boolean; uid: number; mode: number }>
  /** Resolves when `path` exists and this user may execute it, rejects otherwise. */
  executable(path: string): Promise<void>
}

/** Owned by root and writable by no one else (no group or other write bit). */
const rootOnly = (entry: { uid: number; mode: number }): boolean => entry.uid === 0 && (entry.mode & 0o022) === 0

/**
 * Looks for what decideInstall needs. pkexec gives the helper root rights, so it must be a plain,
 * executable file that only root can change, in folders only root can change: else a program running
 * as this user could swap it before the person types the password.
 */
export async function probeOwnInstall(fs: ProbeFs, pathEnv: string | undefined): Promise<OwnInstallFacts> {
  const [helper, policy, pkexec] = await Promise.all([trustedHelper(fs), isFile(fs, UPDATE_POLICY_PATH), findOnPath(fs, 'pkexec', pathEnv)])
  return { helper, policy, pkexec }
}

async function trustedHelper(fs: ProbeFs): Promise<boolean> {
  try {
    const file = await fs.lstat(UPDATE_HELPER_PATH)
    if (!file.isFile() || !rootOnly(file) || (file.mode & 0o111) === 0) return false
    for (let dir = dirname(UPDATE_HELPER_PATH); ; dir = dirname(dir)) {
      const entry = await fs.lstat(dir)
      if (!entry.isDirectory() || !rootOnly(entry)) return false
      if (dir === '/') return true
    }
  } catch {
    return false
  }
}

async function isFile(fs: ProbeFs, path: string): Promise<boolean> {
  try {
    return (await fs.lstat(path)).isFile()
  } catch {
    return false
  }
}

/** The first executable `name` in the PATH folders, like `command -v`. Only absolute folders count. */
async function findOnPath(fs: ProbeFs, name: string, pathEnv: string | undefined): Promise<string | null> {
  for (const dir of (pathEnv ?? '').split(':')) {
    if (!dir.startsWith('/')) continue
    const candidate = `${dir.replace(/\/+$/, '')}/${name}`
    try {
      await fs.executable(candidate)
      return candidate
    } catch {
      // not here
    }
  }
  return null
}
