import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { parse } from 'yaml'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DESKTOP_ID, ensureDesktopEntry, execArg, parseDataDirs, renderDesktopEntry, type DesktopEntryOptions } from './desktopEntry'

const ROOT = join(import.meta.dirname, '../../..')

describe('execArg', () => {
  it('quotes and escapes what the Desktop Entry spec reserves', () => {
    expect(execArg('/usr/bin/electron')).toBe('"/usr/bin/electron"')
    expect(execArg('/my dir/app "x"')).toBe('"/my dir/app \\"x\\""')
    expect(execArg('$HOME`id`\\')).toBe('"\\$HOME\\`id\\`\\\\"')
    expect(execArg('100%')).toBe('"100%%"')
  })
})

describe('renderDesktopEntry', () => {
  const base = { command: ['/opt/babidiboo/babidiboo'], hidden: false, name: 'babidiboo', comment: 'Find things' }

  it('links window, entry and icon through one id', () => {
    const entry = renderDesktopEntry(base)
    expect(entry).toContain('Exec="/opt/babidiboo/babidiboo" %U\n')
    expect(entry).toContain(`Icon=${DESKTOP_ID}\n`)
    expect(entry).toContain(`StartupWMClass=${DESKTOP_ID}\n`)
    expect(entry).not.toContain('NoDisplay')
  })

  it('hides a dev entry from the menu but keeps it findable', () => {
    const entry = renderDesktopEntry({ ...base, hidden: true, command: ['/e/electron', '/work tree'] })
    expect(entry).toContain('Exec="/e/electron" "/work tree" %U\n')
    expect(entry).toContain('NoDisplay=true\n')
  })
})

describe('parseDataDirs', () => {
  it('uses XDG_DATA_DIRS, else the spec default', () => {
    // The list separator is the platform's: ":" on Linux, ";" on Windows.
    expect(parseDataDirs(['/a', '/b', '', '/c'].join(delimiter))).toEqual(['/a', '/b', '/c'])
    expect(parseDataDirs(undefined)).toEqual(['/usr/local/share', '/usr/share'])
    expect(parseDataDirs('')).toEqual(['/usr/local/share', '/usr/share'])
  })
})

describe('ensureDesktopEntry', () => {
  let dir: string
  let options: DesktopEntryOptions
  const entryPath = () => join(dir, 'home', 'applications', 'babidiboo.desktop')
  const icon = (size: number) => join(dir, 'home', 'icons', 'hicolor', `${size}x${size}`, 'apps', 'babidiboo.png')

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'babi-desktop-'))
    await mkdir(join(dir, 'icons'))
    await writeFile(join(dir, 'icons', '16x16.png'), 'png16')
    await writeFile(join(dir, 'icons', '512x512.png'), 'png512')
    await writeFile(join(dir, 'icons', 'notes.txt'), 'not an icon')
    await mkdir(join(dir, 'system', 'applications'), { recursive: true })
    options = {
      dataHome: join(dir, 'home'),
      dataDirs: [join(dir, 'system')],
      command: ['/app/AppImage'],
      iconsDir: join(dir, 'icons'),
      hidden: false,
      name: 'babidiboo',
      comment: 'Find things'
    }
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('writes the entry and the sized icons, nothing else', async () => {
    expect(await ensureDesktopEntry(options)).toBe('installed')
    expect(await readFile(entryPath(), 'utf8')).toBe(renderDesktopEntry(options))
    expect(await readFile(icon(16), 'utf8')).toBe('png16')
    expect(await readFile(icon(512), 'utf8')).toBe('png512')
    expect(await readdir(join(dir, 'home', 'icons', 'hicolor'))).toEqual(['16x16', '512x512'])
  })

  it('does nothing the second time', async () => {
    await ensureDesktopEntry(options)
    expect(await ensureDesktopEntry(options)).toBe('unchanged')
  })

  it('follows the app when it moves', async () => {
    await ensureDesktopEntry(options)
    expect(await ensureDesktopEntry({ ...options, command: ['/elsewhere/AppImage'] })).toBe('installed')
    expect(await readFile(entryPath(), 'utf8')).toContain('Exec="/elsewhere/AppImage" %U')
  })

  it('restores a deleted icon', async () => {
    await ensureDesktopEntry(options)
    await rm(icon(16))
    expect(await ensureDesktopEntry(options)).toBe('installed')
    expect(await readFile(icon(16), 'utf8')).toBe('png16')
  })

  it('leaves everything alone when a package already installed the entry', async () => {
    await writeFile(join(dir, 'system', 'applications', 'babidiboo.desktop'), '[Desktop Entry]\n')
    expect(await ensureDesktopEntry(options)).toBe('system')
    await expect(readdir(join(dir, 'home'))).rejects.toThrow()
  })

  it('removes its earlier per-user entry and icons once a package installs the entry', async () => {
    await ensureDesktopEntry({ ...options, hidden: true })
    await writeFile(join(dir, 'system', 'applications', 'babidiboo.desktop'), '[Desktop Entry]\n')
    expect(await ensureDesktopEntry(options)).toBe('system')
    await expect(readFile(entryPath())).rejects.toThrow()
    await expect(readFile(icon(16))).rejects.toThrow()
    await expect(readFile(icon(512))).rejects.toThrow()
  })

  it('keeps a per-user entry the user wrote by hand', async () => {
    await mkdir(join(dir, 'home', 'applications'), { recursive: true })
    await writeFile(entryPath(), '[Desktop Entry]\nName=mine\n')
    await writeFile(join(dir, 'system', 'applications', 'babidiboo.desktop'), '[Desktop Entry]\n')
    expect(await ensureDesktopEntry(options)).toBe('system')
    expect(await readFile(entryPath(), 'utf8')).toBe('[Desktop Entry]\nName=mine\n')
  })

  it('does not mistake its own per-user entry for a package', async () => {
    await ensureDesktopEntry(options)
    const result = await ensureDesktopEntry({ ...options, dataDirs: [options.dataHome, ...options.dataDirs] })
    expect(result).toBe('unchanged')
  })
})

describe('window, desktop entry and package stay on one id', () => {
  it('desktopName, StartupWMClass, executable and Icon all come from DESKTOP_ID', async () => {
    const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')) as { desktopName: string }
    const builder = parse(await readFile(join(ROOT, 'electron-builder.yml'), 'utf8')) as {
      linux: { executableName: string; syncDesktopName: boolean; icon: string }
    }
    expect(pkg.desktopName).toBe(`${DESKTOP_ID}.desktop`)
    expect(builder.linux.executableName).toBe(DESKTOP_ID)
    expect(builder.linux.syncDesktopName).toBe(true)
    expect(builder.linux.icon).toBe('resources/icons')
  })
})
