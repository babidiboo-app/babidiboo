// resources/linux/install-update.sh (run as root by pkexec) and the polkit action naming it. The script
// runs with a copy whose PATH line points at a folder of stand-in package managers that write down
// how they were called: no real package manager ever runs.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { UPDATE_ACTION_ID, UPDATE_HELPER_PATH, UPDATE_POLICY_PATH } from './plan'

const LINUX = resolve(import.meta.dirname, '../../../../resources/linux')
const SCRIPT = join(LINUX, 'install-update.sh')
const POLICY = join(LINUX, `${UPDATE_ACTION_ID}.policy`)
const SYSTEM_PATH = 'PATH=/usr/sbin:/usr/bin:/sbin:/bin'

let dir: string
let bin: string
let calls: string
let script: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'babidiboo-helper-'))
  bin = join(dir, 'bin')
  calls = join(dir, 'calls')
  mkdirSync(bin)
  const source = readFileSync(SCRIPT, 'utf8')
  expect(source.split('\n').filter((line) => line === SYSTEM_PATH)).toHaveLength(1)
  script = join(dir, 'install-update.sh')
  writeFileSync(script, source.replace(SYSTEM_PATH, `PATH=${bin}`))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/**
 * A stand-in for `name` that appends "<name> <args>" to the calls file and exits with `code`.
 * pacman's stand-in fails `-U` until `-Sy` ran when `code` is 'stale'. Only shell built-ins inside.
 */
function stub(name: string, code: number | 'stale' = 0): void {
  const exit =
    code === 'stale'
      ? `if [ "$1" = -Sy ]; then : > '${dir}/synced'; exit 0; fi\nif [ -e '${dir}/synced' ]; then exit 0; fi\nexit 1`
      : `exit ${code}`
  const path = join(bin, name)
  writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' "\${0##*/} $*" >> '${calls}'\n${exit}\n`)
  chmodSync(path, 0o755)
}

function pkg(name: string): string {
  const path = join(dir, name)
  writeFileSync(path, 'package')
  return path
}

function run(...args: string[]): { code: number | null; calls: string[] } {
  // From the temp folder, so a relative path would name an existing package.
  const result = spawnSync('/bin/sh', [script, ...args], { cwd: dir, env: {}, encoding: 'utf8' })
  return { code: result.status, calls: existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [] }
}

describe.skipIf(process.platform === 'win32')('install-update.sh', () => {
  it('ships executable', () => {
    expect(statSync(SCRIPT).mode & 0o111).toBe(0o111)
  })

  describe('refuses bad arguments with exit 2 and runs nothing', () => {
    beforeEach(() => {
      for (const name of ['dpkg', 'apt-get', 'apt', 'zypper', 'dnf', 'yum', 'rpm', 'pacman']) stub(name)
    })

    it.each<[string, () => string[]]>([
      ['no arguments', () => []],
      ['one argument', () => ['deb']],
      ['three arguments', () => ['deb', pkg('a.deb'), 'extra']],
      ['an unknown kind', () => ['snap', pkg('a.snap')]],
      ['an empty kind', () => ['', pkg('a.deb')]],
      ['a relative path', () => (pkg('a.deb'), ['deb', 'a.deb'])],
      ['a missing file', () => ['deb', join(dir, 'missing.deb')]],
      ['a folder', () => (mkdirSync(join(dir, 'folder.deb')), ['deb', join(dir, 'folder.deb')])],
      ['another kind of package', () => ['deb', pkg('a.rpm')]],
      ['a pacman package under its usual Arch name', () => ['pacman', pkg('a.pkg.tar.zst')]],
      ['no extension', () => ['rpm', pkg('rpm')]],
      ['a symlink to a package', () => (symlinkSync(pkg('real.deb'), join(dir, 'link.deb')), ['deb', join(dir, 'link.deb')])]
    ])('%s', (_name, args) => {
      expect(run(...args())).toEqual({ code: 2, calls: [] })
    })
  })

  describe('deb', () => {
    it('installs with dpkg -i', () => {
      stub('dpkg')
      stub('apt-get')
      const file = pkg('babidiboo-0.2.0-amd64.deb')
      expect(run('deb', file)).toEqual({ code: 0, calls: [`dpkg -i ${file}`] })
    })

    it('when dpkg fails, lets apt-get bring in missing dependencies', () => {
      stub('dpkg', 1)
      stub('apt-get')
      const file = pkg('a.deb')
      expect(run('deb', file)).toEqual({ code: 0, calls: [`dpkg -i ${file}`, 'apt-get install -f -y'] })
    })

    it('fails with exit 1 when apt-get cannot fix it either', () => {
      stub('dpkg', 1)
      stub('apt-get', 100)
      expect(run('deb', pkg('a.deb')).code).toBe(1)
    })

    it('uses apt when there is no dpkg', () => {
      stub('apt')
      const file = pkg('a.deb')
      expect(run('deb', file)).toEqual({
        code: 0,
        calls: [`apt install -y --allow-unauthenticated --allow-downgrades --allow-change-held-packages ${file}`]
      })
    })

    it('exits 3 when neither is there', () => {
      expect(run('deb', pkg('a.deb'))).toEqual({ code: 3, calls: [] })
    })
  })

  describe('rpm', () => {
    const order = [
      ['zypper', '--non-interactive --no-refresh install --allow-unsigned-rpm -f'],
      ['dnf', 'install --nogpgcheck -y'],
      ['yum', 'install --nogpgcheck -y'],
      ['rpm', '-Uvh --replacepkgs --replacefiles --nodeps']
    ] as const

    it.each(order.map(([name, args], index) => [name, args, order.slice(index).map(([n]) => n)] as const))(
      'uses %s when it is the first one there',
      (name, args, present) => {
        for (const other of present) stub(other)
        const file = pkg('babidiboo-0.2.0-x86_64.rpm')
        expect(run('rpm', file)).toEqual({ code: 0, calls: [`${name} ${args} ${file}`] })
      }
    )

    it('fails with exit 1 when the package manager fails, without trying another', () => {
      stub('dnf', 1)
      stub('rpm')
      const file = pkg('a.rpm')
      expect(run('rpm', file)).toEqual({ code: 1, calls: [`dnf install --nogpgcheck -y ${file}`] })
    })

    it('never exits 126 or 127, which pkexec uses for itself', () => {
      stub('zypper', 127)
      expect(run('rpm', pkg('a.rpm')).code).toBe(1)
    })

    it('exits 3 when none is there', () => {
      expect(run('rpm', pkg('a.rpm'))).toEqual({ code: 3, calls: [] })
    })
  })

  describe('pacman', () => {
    it('installs with pacman -U', () => {
      stub('pacman')
      const file = pkg('babidiboo-0.2.0-x64.pacman')
      expect(run('pacman', file)).toEqual({ code: 0, calls: [`pacman -U --noconfirm ${file}`] })
    })

    it('when -U fails, refreshes the package list and tries again', () => {
      stub('pacman', 'stale')
      const file = pkg('a.pacman')
      expect(run('pacman', file)).toEqual({ code: 0, calls: [`pacman -U --noconfirm ${file}`, 'pacman -Sy --noconfirm', `pacman -U --noconfirm ${file}`] })
    })

    it('fails with exit 1 when the retry fails too', () => {
      stub('pacman', 1)
      const file = pkg('a.pacman')
      expect(run('pacman', file)).toEqual({ code: 1, calls: [`pacman -U --noconfirm ${file}`, 'pacman -Sy --noconfirm'] })
    })

    it('exits 3 without pacman', () => {
      expect(run('pacman', pkg('a.pacman'))).toEqual({ code: 3, calls: [] })
    })
  })
})

describe('the polkit action', () => {
  const policy = readFileSync(POLICY, 'utf8')

  it('names the helper where the packages install it', () => {
    expect(policy).toContain(`<action id="${UPDATE_ACTION_ID}">`)
    expect(policy).toContain(`<annotate key="org.freedesktop.policykit.exec.path">${UPDATE_HELPER_PATH}</annotate>`)
  })

  it('asks for the administrator password every time', () => {
    for (const key of ['allow_any', 'allow_inactive', 'allow_active']) expect(policy).toContain(`<${key}>auth_admin</${key}>`)
    expect(policy).not.toContain('auth_admin_keep')
  })

  it('says what it does in English, French, German and Dutch', () => {
    expect(policy).toContain('<message>babidiboo wants to install its update</message>')
    for (const lang of ['fr', 'de', 'nl']) {
      expect(policy).toMatch(new RegExp(`<message xml:lang="${lang}">[^<]+</message>`))
      expect(policy).toMatch(new RegExp(`<description xml:lang="${lang}">[^<]+</description>`))
    }
  })

  it('ships in every system package, and the helper with the app', () => {
    const builder = readFileSync(resolve(LINUX, '../../electron-builder.yml'), 'utf8')
    const input = `resources/linux/${UPDATE_ACTION_ID}.policy=${UPDATE_POLICY_PATH}`
    expect(builder.split('\n').filter((line) => line.trim() === `- ${input}`)).toHaveLength(3)
    expect(builder).toMatch(/- from: resources\/linux\/install-update\.sh\n\s+to: install-update\.sh\n/)
    expect(UPDATE_HELPER_PATH).toBe('/opt/babidiboo/resources/install-update.sh')
  })
})
