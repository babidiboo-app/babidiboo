import { describe, expect, it } from 'vitest'
import {
  decideInstall,
  decidePlan,
  pkexecOutcome,
  probeOwnInstall,
  UPDATE_HELPER_PATH,
  UPDATE_POLICY_PATH,
  type InstallFacts,
  type NativePlan,
  type OwnInstallFacts,
  type ProbeFs,
  type UpdatePlan
} from './plan'

const facts = (over: Partial<InstallFacts>): InstallFacts => ({ platform: 'linux', packaged: true, appImage: false, packageType: null, ...over })

const silent = (file: 'exe' | 'AppImage'): UpdatePlan => ({ kind: 'native', file, needsPassword: false, installOnQuit: true })
const password = (file: 'deb' | 'rpm' | 'pacman'): UpdatePlan => ({ kind: 'native', file, needsPassword: true, installOnQuit: false })

describe('decidePlan', () => {
  it.each<[string, Partial<InstallFacts>, UpdatePlan]>([
    ['Windows installer', { platform: 'win32' }, silent('exe')],
    ['macOS', { platform: 'darwin' }, { kind: 'mac' }],
    ['Linux AppImage', { appImage: true }, silent('AppImage')],
    ['Linux .deb', { packageType: 'deb' }, password('deb')],
    ['Linux .rpm', { packageType: 'rpm' }, password('rpm')],
    ['Arch package', { packageType: 'pacman' }, password('pacman')],
    ['Linux build run from an unpacked folder', {}, { kind: 'none', reason: 'unmanaged' }],
    ['Linux package kind electron-updater cannot install', { packageType: 'snap' }, { kind: 'none', reason: 'unmanaged' }],
    ['a package named like an object property', { packageType: 'constructor' }, { kind: 'none', reason: 'unmanaged' }],
    ['another operating system', { platform: 'freebsd' }, { kind: 'none', reason: 'unmanaged' }]
  ])('%s', (_name, over, expected) => {
    expect(decidePlan(facts(over))).toEqual(expected)
  })

  it.each<NodeJS.Platform>(['win32', 'darwin', 'linux'])('a source run on %s never updates itself', (platform) => {
    expect(decidePlan(facts({ platform, packaged: false, appImage: true, packageType: 'deb' }))).toEqual({ kind: 'none', reason: 'not-packaged' })
  })

  it('asks for the password only for system packages, and never installs those at quit', () => {
    const plans = [
      decidePlan(facts({ platform: 'win32' })),
      decidePlan(facts({ appImage: true })),
      decidePlan(facts({ packageType: 'deb' })),
      decidePlan(facts({ packageType: 'rpm' })),
      decidePlan(facts({ packageType: 'pacman' }))
    ]
    for (const plan of plans) {
      if (plan.kind !== 'native') throw new Error('expected native')
      expect(plan.installOnQuit).toBe(!plan.needsPassword)
    }
  })
})

describe('decideInstall', () => {
  const ready: OwnInstallFacts = { helper: true, policy: true, pkexec: '/usr/bin/pkexec' }
  const plan = (file: 'deb' | 'rpm' | 'pacman'): NativePlan => ({ kind: 'native', file, needsPassword: true, installOnQuit: false })

  it.each(['deb', 'rpm', 'pacman'] as const)('%s: pkexec runs the helper with the kind and the downloaded file', (file) => {
    expect(decideInstall(plan(file), ready, `/cache/pending/babidiboo-0.2.0-x64.${file}`)).toEqual({
      kind: 'pkexec',
      command: '/usr/bin/pkexec',
      args: ['--disable-internal-agent', UPDATE_HELPER_PATH, file, `/cache/pending/babidiboo-0.2.0-x64.${file}`]
    })
  })

  it.each<[string, Partial<OwnInstallFacts>]>([
    ['no trusted helper', { helper: false }],
    ['no polkit action', { policy: false }],
    ['no pkexec', { pkexec: null }]
  ])('falls back to electron-updater with %s', (_name, over) => {
    expect(decideInstall(plan('deb'), { ...ready, ...over }, '/cache/pending/a.deb')).toEqual({ kind: 'electron-updater' })
  })

  it('leaves Windows and AppImage to electron-updater', () => {
    for (const file of ['exe', 'AppImage'] as const)
      expect(decideInstall({ kind: 'native', file, needsPassword: false, installOnQuit: true }, ready, '/x')).toEqual({ kind: 'electron-updater' })
  })
})

describe('pkexecOutcome', () => {
  it.each<[number | null, string]>([
    [0, 'installed'],
    [126, 'cancelled'],
    [127, 'failed'],
    [1, 'failed'],
    [2, 'failed'],
    [null, 'failed']
  ])('exit %s → %s', (code, outcome) => {
    expect(pkexecOutcome(code)).toBe(outcome)
  })
})

describe('probeOwnInstall', () => {
  type Entry = { kind: 'file' | 'dir' | 'link'; uid?: number; mode?: number }
  const root = (kind: Entry['kind'], mode: number): Entry => ({ kind, uid: 0, mode })
  const machine = (): Map<string, Entry> =>
    new Map<string, Entry>([
      ['/', root('dir', 0o755)],
      ['/opt', root('dir', 0o755)],
      ['/opt/babidiboo', root('dir', 0o755)],
      ['/opt/babidiboo/resources', root('dir', 0o755)],
      [UPDATE_HELPER_PATH, root('file', 0o755)],
      [UPDATE_POLICY_PATH, root('file', 0o644)],
      ['/usr/bin/pkexec', root('file', 0o4755)]
    ])
  const fs = (entries: Map<string, Entry>, executable = new Set(['/usr/bin/pkexec'])): ProbeFs => ({
    async lstat(path) {
      const entry = entries.get(path)
      if (!entry) throw Object.assign(new Error(`ENOENT ${path}`), { code: 'ENOENT' })
      return { isFile: () => entry.kind === 'file', isDirectory: () => entry.kind === 'dir', uid: entry.uid ?? 0, mode: entry.mode ?? 0o755 }
    },
    async executable(path) {
      if (!executable.has(path)) throw new Error(`EACCES ${path}`)
    }
  })
  const PATH = 'relative/bin:/usr/local/bin:/usr/bin/'

  it('finds the helper, the action and pkexec on PATH', async () => {
    expect(await probeOwnInstall(fs(machine()), PATH)).toEqual({ helper: true, policy: true, pkexec: '/usr/bin/pkexec' })
  })

  it('finds no pkexec without PATH, or in a relative folder only', async () => {
    expect((await probeOwnInstall(fs(machine()), undefined)).pkexec).toBeNull()
    expect((await probeOwnInstall(fs(machine(), new Set(['relative/bin/pkexec'])), 'relative/bin')).pkexec).toBeNull()
  })

  it('finds no action when its file is missing', async () => {
    const entries = machine()
    entries.delete(UPDATE_POLICY_PATH)
    expect((await probeOwnInstall(fs(entries), PATH)).policy).toBe(false)
  })

  it.each<[string, (entries: Map<string, Entry>) => void]>([
    ['missing', (e) => void e.delete(UPDATE_HELPER_PATH)],
    ['a symlink', (e) => void e.set(UPDATE_HELPER_PATH, root('link', 0o777))],
    ['a folder', (e) => void e.set(UPDATE_HELPER_PATH, root('dir', 0o755))],
    ['owned by the user', (e) => void e.set(UPDATE_HELPER_PATH, { kind: 'file', uid: 1000, mode: 0o755 })],
    ['writable by its group', (e) => void e.set(UPDATE_HELPER_PATH, root('file', 0o775))],
    ['writable by anyone', (e) => void e.set(UPDATE_HELPER_PATH, root('file', 0o757))],
    ['not executable', (e) => void e.set(UPDATE_HELPER_PATH, root('file', 0o644))],
    ['in a folder the user owns', (e) => void e.set('/opt/babidiboo', { kind: 'dir', uid: 1000, mode: 0o755 })],
    ['in a folder anyone may write', (e) => void e.set('/opt', root('dir', 0o777))],
    ['under a symlinked folder', (e) => void e.set('/opt/babidiboo/resources', root('link', 0o777))]
  ])('does not trust a helper that is %s', async (_name, change) => {
    const entries = machine()
    change(entries)
    expect((await probeOwnInstall(fs(entries), PATH)).helper).toBe(false)
  })
})
