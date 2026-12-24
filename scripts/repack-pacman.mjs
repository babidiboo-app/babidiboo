// fpm stamps a pacman package with the moment it ran (`builddate` in .PKGINFO, the times of the files
// it writes and of .MTREE) and ignores SOURCE_DATE_EPOCH for them. Unpack the package, put the commit
// date everywhere, rebuild .MTREE and pack it again, in the same entry order and compression.
// Needs bsdtar (libarchive-tools / libarchive) on PATH.
import { spawnSync } from 'node:child_process'
import { lutimesSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function bsdtar(args, cwd, input) {
  const result = spawnSync('bsdtar', args, { cwd, input, maxBuffer: 1 << 30 })
  if (result.error) throw new Error(`Could not run bsdtar (${result.error.message}). Install libarchive's bsdtar to build pacman packages.`)
  if (result.status !== 0) throw new Error(`bsdtar ${args.join(' ')} failed: ${result.stderr.toString()}`)
  return result.stdout
}

function stamp(dir, time) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) stamp(path, time)
    lutimesSync(path, time, time)
  }
  lutimesSync(dir, time, time)
}

export function repackPacman(file, epoch) {
  const work = mkdtempSync(join(tmpdir(), 'babidiboo-pacman-'))
  try {
    const entries = bsdtar(['-tf', file]).toString().split('\n').filter(Boolean)
    bsdtar(['-xpf', file, '-C', work])

    const info = join(work, '.PKGINFO')
    const text = readFileSync(info, 'utf8')
    if (!/^builddate = \d+$/m.test(text)) throw new Error('.PKGINFO has no builddate line')
    writeFileSync(info, text.replace(/^builddate = \d+$/m, `builddate = ${epoch}`))
    stamp(work, new Date(Number(epoch) * 1000))

    const others = entries.filter((entry) => entry !== '.MTREE')
    const mtree = bsdtar(
      ['--format=mtree', '--options', '!all,use-set,type,mode,time,size,md5,sha256,link', '--gzip', '-cf', '-', '--no-recursion', '-T', '-'],
      work,
      others.join('\n') + '\n'
    )
    mtree.fill(0, 4, 8) // the gzip header would carry the time it was written
    writeFileSync(join(work, '.MTREE'), mtree)
    lutimesSync(join(work, '.MTREE'), new Date(Number(epoch) * 1000), new Date(Number(epoch) * 1000))

    const packed = bsdtar(
      ['--format=gnutar', '--uid', '0', '--gid', '0', '--uname', 'root', '--gname', 'root', '--xz', '--options', 'xz:threads=0', '-cf', '-', '--no-recursion', '-T', '-'],
      work,
      entries.join('\n') + '\n'
    )
    writeFileSync(file, packed)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
