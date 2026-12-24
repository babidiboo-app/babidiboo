// How updates are published: one plain folder (src/shared/builds.ts holds its two
// addresses), electron-builder's "generic" layout, no API. The folder holds the newest release:
//   <base>/latest.yml          Windows installer
//   <base>/latest-linux.yml    AppImage, .deb, .rpm, Arch package (x64)
//   <base>/latest-mac.yml      Mac zips, Intel and Apple Silicon
// and every file those feeds name, side by side. The full list is in SPEC › Platforms, packages
// and hosting.
import { parse } from 'yaml'
import { z } from 'zod'
import { AppError } from '@shared/errors'
import type { InstallFileKind } from './plan'

/** The feed electron-updater reads on this system (its Provider.getChannelFilePrefix rule, channel "latest"). */
export function feedFileName(platform: NodeJS.Platform, arch: string): string {
  if (platform === 'darwin') return 'latest-mac.yml'
  if (platform === 'linux') return arch === 'x64' ? 'latest-linux.yml' : `latest-linux-${arch}.yml`
  return 'latest.yml'
}

const fileSchema = z.object({
  url: z.string().min(1),
  sha512: z.string().min(1),
  size: z.number().int().positive().optional()
})

const feedSchema = z.object({
  version: z.string().min(1),
  files: z.array(fileSchema).min(1),
  releaseDate: z.string().optional()
})

export type FeedFile = z.infer<typeof fileSchema>
export interface Feed {
  version: string
  files: FeedFile[]
  releaseDate?: string
}

/** Parses an electron-builder latest*.yml. Throws AppError('INTERNAL') when it is not one. */
export function parseFeed(text: string): Feed {
  let raw: unknown
  try {
    raw = parse(text)
  } catch (cause) {
    throw new AppError('INTERNAL', 'The update feed is not readable', { cause })
  }
  const parsed = feedSchema.safeParse(raw)
  if (!parsed.success) throw new AppError('INTERNAL', 'The update feed is missing its version or files')
  return parsed.data
}

/** Files named in a feed sit next to it; anything with a path or odd characters is refused. */
const PLAIN_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export type MacArch = 'x64' | 'arm64'

/** The Mac build zip for this processor, or throws when the feed has none. */
export function pickMacFile(feed: Feed, arch: string): FeedFile {
  const wanted: MacArch = arch === 'arm64' ? 'arm64' : 'x64'
  const file = feed.files.find((f) => f.url.endsWith(`-${wanted}-mac.zip`))
  if (!file) throw new AppError('NOT_FOUND', `The update feed has no Mac build for ${wanted}`)
  if (!PLAIN_FILE_NAME.test(file.url)) throw new AppError('FORBIDDEN', 'The update feed names a file outside its folder')
  return file
}

/**
 * The installer electron-updater will download for this kind of install (its findFile rule: the
 * first file with that extension). Checked before electron-updater runs, so a feed without a file
 * for this install fails the check instead of half-starting an update.
 */
export function pickInstallFile(feed: Feed, kind: InstallFileKind): FeedFile {
  const file = feed.files.find((f) => f.url.endsWith(`.${kind}`))
  if (!file) throw new AppError('NOT_FOUND', `The update feed has no .${kind} file`)
  if (!PLAIN_FILE_NAME.test(file.url)) throw new AppError('FORBIDDEN', 'The update feed names a file outside its folder')
  return file
}
