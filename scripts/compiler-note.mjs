// GCC, LLD and rustc each write their exact version into the .comment section of a Linux binary
// ("GCC: (GNU) 16.2.1 20260810"): a dated distribution snapshot that says which system built it.
// Nothing reads that section at run time, so it is dropped from the binaries the app ships.
// Needs objcopy (binutils). Windows and macOS binaries have no .comment section.
import { spawnSync } from 'node:child_process'

export function dropCompilerNote(file, platform) {
  if (platform !== 'linux') return
  const result = spawnSync('objcopy', ['--remove-section=.comment', file], { stdio: 'inherit' })
  if (result.error || result.status !== 0) {
    console.error(`Could not drop the compiler note from ${file} (${result.error?.message ?? `objcopy exited with ${result.status}`}). Install binutils and try again.`)
    process.exit(1)
  }
}
