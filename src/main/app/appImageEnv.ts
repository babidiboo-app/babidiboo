// An AppImage starts through electron-builder's AppRun script, which puts the image's own folders
// in front of PATH, XDG_DATA_DIRS, LD_LIBRARY_PATH and GSETTINGS_SCHEMA_DIR (and appends GNOME's
// data folders to XDG_DATA_DIRS). Every program the app starts inherits them: the file manager or
// browser xdg-open launches would load the libraries bundled in the image (libnotify, libXtst, …)
// and look up default apps among the image's files. The app itself no longer needs them once it
// runs (the dynamic loader read LD_LIBRARY_PATH at start), so they go back to the session's values.

/** What AppRun appends to XDG_DATA_DIRS after the session's own value. */
const APPRUN_DATA_DIRS_TAIL = ['/usr/share/gnome', '/usr/local/share/', '/usr/share/']
const LISTS = ['PATH', 'XDG_DATA_DIRS', 'LD_LIBRARY_PATH', 'GSETTINGS_SCHEMA_DIR'] as const

/**
 * The changes that give `env` back the session's values: each list without the entries inside
 * APPDIR (and without AppRun's XDG_DATA_DIRS tail); undefined means unset it. Empty when `env`
 * is not an AppImage run.
 */
export function appImageEnvRepairs(env: NodeJS.ProcessEnv): Record<string, string | undefined> {
  const appDir = env.APPIMAGE && env.APPDIR ? env.APPDIR.replace(/\/+$/, '') : ''
  if (!appDir) return {}
  const inImage = (entry: string) => entry === appDir || entry.startsWith(`${appDir}/`)
  const repairs: Record<string, string | undefined> = {}
  for (const name of LISTS) {
    const value = env[name]
    if (value === undefined) continue
    let entries = value.split(':').filter((entry) => entry !== '' && !inImage(entry))
    const tail = entries.slice(-APPRUN_DATA_DIRS_TAIL.length)
    if (name === 'XDG_DATA_DIRS' && tail.join(':') === APPRUN_DATA_DIRS_TAIL.join(':')) entries = entries.slice(0, -tail.length)
    const repaired = entries.length > 0 ? entries.join(':') : undefined
    if (repaired !== value) repairs[name] = repaired
  }
  return repairs
}

/** Applies appImageEnvRepairs to this process, so every program it starts from now on gets the session's values. */
export function repairAppImageEnv(env: NodeJS.ProcessEnv = process.env): void {
  for (const [name, value] of Object.entries(appImageEnvRepairs(env))) {
    if (value === undefined) delete env[name]
    else env[name] = value
  }
}
