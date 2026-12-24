import { spawnSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { appBundleOf, buildSwapCommand, findAppBundle } from './mac'

describe('appBundleOf', () => {
  it('finds the .app around the running executable', () => {
    expect(appBundleOf('/Applications/babidiboo.app/Contents/MacOS/babidiboo')).toBe('/Applications/babidiboo.app')
    expect(appBundleOf('/Users/me/My Apps/babidiboo.app/Contents/Frameworks/x')).toBe('/Users/me/My Apps/babidiboo.app')
  })

  it('is null when not running from an app bundle', () => {
    expect(appBundleOf('/usr/bin/electron')).toBeNull()
    expect(appBundleOf('/tmp/babidiboo.app')).toBeNull()
  })
})

describe('findAppBundle', () => {
  it('returns the .app in the unzipped folder', () => {
    expect(findAppBundle('/u/app', ['__MACOSX', 'babidiboo.app'])).toBe(join('/u/app', 'babidiboo.app'))
  })
  it('is null when the zip held no app', () => {
    expect(findAppBundle('/u/app', ['__MACOSX', 'readme.txt'])).toBeNull()
  })
})

// The swap script is plain POSIX sh around three macOS tools (ditto, xattr, open). Here those are
// replaced by stand-ins on PATH so the real script runs end to end on any system.
describe.skipIf(process.platform === 'win32')('swap script', () => {
  let root: string
  let stubs: string
  let log: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'babidiboo-swap-'))
    stubs = join(root, 'stubs')
    log = join(root, 'open.log')
    await mkdir(stubs)
    const tool = async (name: string, body: string) => {
      await writeFile(join(stubs, name), `#!/bin/sh\n${body}\n`)
      await chmod(join(stubs, name), 0o755)
    }
    await tool('ditto', 'cp -R "$1" "$2"')
    await tool('xattr', 'exit 0')
    await tool('open', `echo "$1" >> "${log}"`)
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  async function bundle(path: string, version: string) {
    await mkdir(join(path, 'Contents'), { recursive: true })
    await writeFile(join(path, 'Contents', 'version'), version)
  }

  function swap(app: string, downloaded: string, leftovers: string) {
    // A pid that is certainly gone: the script must not wait for it.
    const exited = spawnSync('true').pid
    const { file, args } = buildSwapCommand(exited, app, downloaded, leftovers)
    return spawnSync(file, args, { env: { ...process.env, PATH: `${stubs}:${process.env.PATH}` }, encoding: 'utf8' })
  }

  it('replaces the installed app, deletes the download folder and reopens the app', async () => {
    const app = join(root, 'Applications dir', 'babidiboo.app')
    const updates = join(root, 'updates')
    const next = join(updates, 'app', 'babidiboo.app')
    await bundle(app, 'old')
    await bundle(next, 'new')

    expect(swap(app, next, updates).status).toBe(0)

    expect(await readFile(join(app, 'Contents', 'version'), 'utf8')).toBe('new')
    expect(existsSync(`${app}.old`)).toBe(false)
    expect(existsSync(`${app}.update`)).toBe(false)
    expect(existsSync(updates)).toBe(false)
    expect((await readFile(log, 'utf8')).trim()).toBe(app)
  })

  it('keeps the old app and still reopens it when the copy of the new one fails', async () => {
    const app = join(root, 'babidiboo.app')
    await bundle(app, 'old')
    await writeFile(join(stubs, 'ditto'), '#!/bin/sh\nexit 1\n')

    swap(app, join(root, 'missing', 'babidiboo.app'), join(root, 'missing'))

    expect(await readFile(join(app, 'Contents', 'version'), 'utf8')).toBe('old')
    expect(existsSync(`${app}.update`)).toBe(false)
    expect((await readFile(log, 'utf8')).trim()).toBe(app)
  })

  it('handles quotes and spaces in paths without running them as shell', async () => {
    const app = join(root, `it's $(touch pwned) here`, 'babidiboo.app')
    const updates = join(root, 'updates')
    const next = join(updates, 'babidiboo.app')
    await bundle(app, 'old')
    await bundle(next, 'new')

    swap(app, next, updates)

    expect(await readFile(join(app, 'Contents', 'version'), 'utf8')).toBe('new')
    expect(existsSync(join(process.cwd(), 'pwned'))).toBe(false)
  })
})
