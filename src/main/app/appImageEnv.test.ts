import { describe, expect, it } from 'vitest'
import { appImageEnvRepairs, repairAppImageEnv } from './appImageEnv'

const APPDIR = '/tmp/.mount_babidiXYZ'
/** The environment electron-builder's AppRun hands the app, built from the session's `session` values. */
function appRunEnv(session: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const has = (name: string) => (session[name] ? `:${session[name]}` : '')
  return {
    ...session,
    APPIMAGE: '/home/user/Applications/babidiboo-0.1.2-x64.AppImage',
    APPDIR,
    PATH: `${APPDIR}:${APPDIR}/usr/sbin${has('PATH')}`,
    XDG_DATA_DIRS: `${APPDIR}/usr/share/${has('XDG_DATA_DIRS')}:/usr/share/gnome:/usr/local/share/:/usr/share/`,
    LD_LIBRARY_PATH: `${APPDIR}/usr/lib${has('LD_LIBRARY_PATH')}`,
    GSETTINGS_SCHEMA_DIR: `${APPDIR}/usr/share/glib-2.0/schemas${has('GSETTINGS_SCHEMA_DIR')}`
  }
}

describe('appImageEnvRepairs', () => {
  it("gives every program the app starts the KDE session's values back", () => {
    const session = { PATH: '/usr/local/bin:/usr/bin', XDG_DATA_DIRS: '/home/user/.local/share/flatpak/exports/share:/usr/local/share:/usr/share', HOME: '/home/user' }
    const env = appRunEnv(session)
    repairAppImageEnv(env)
    expect(env).toEqual({ ...session, APPIMAGE: env.APPIMAGE, APPDIR })
  })

  it('unsets what the session did not set', () => {
    const env = appRunEnv({ PATH: '/usr/bin' })
    expect(appImageEnvRepairs(env)).toEqual({ PATH: '/usr/bin', XDG_DATA_DIRS: undefined, LD_LIBRARY_PATH: undefined, GSETTINGS_SCHEMA_DIR: undefined })
    repairAppImageEnv(env)
    expect(Object.keys(env).sort()).toEqual(['APPDIR', 'APPIMAGE', 'PATH'])
  })

  it('changes nothing outside an AppImage (deb, rpm, dev run)', () => {
    const env = { PATH: '/usr/bin', LD_LIBRARY_PATH: '/opt/lib', APPDIR: '/opt/x' }
    expect(appImageEnvRepairs(env)).toEqual({})
  })
})
