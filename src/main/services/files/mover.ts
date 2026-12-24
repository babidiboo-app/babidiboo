// The mover behind FileMover (SPEC L222: a download moves to its destination only once complete,
// and a move cut short by closing the app finishes on the next start).
//
// A move is recorded in pending_moves before the first byte moves and forgotten once the file is
// whole at its destination. Copies (and cross-disk moves) go to "<dest>.babidiboo-part" first and
// are renamed into place, so the destination never holds a half-written file.
import { copyFile, mkdir, rename, rm, stat, unlink } from 'node:fs/promises'
import nodePath, { dirname, type PlatformPath } from 'node:path'
import type { Settings } from '@shared/types'
import type { Db } from '../../db/database'
import type { FileMover } from './index'

const PART_SUFFIX = '.babidiboo-part'

interface PendingRow {
  id: number
  source_path: string
  dest_path: string
  mode: 'move' | 'copy'
}

const FOLDER_OF_MEDIA = { movie: 'movies', tv: 'tv', music: 'music', book: 'books' } as const

/** The errno code (ENOENT, EXDEV, ENOSPC …) of a failed fs call, if it has one. */
export function errnoCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return false
    throw error
  }
}

async function copyIntoPlace(source: string, destination: string): Promise<void> {
  const part = destination + PART_SUFFIX
  try {
    await copyFile(source, part)
    await rename(part, destination)
  } catch (error) {
    await rm(part, { force: true })
    throw error
  }
}

/** Does one move or copy. Safe to run again after any interruption. */
async function perform(source: string, destination: string, mode: 'move' | 'copy'): Promise<void> {
  if (!(await pathExists(source))) {
    // Cut short after the last step: the file is already where it should be.
    if (await pathExists(destination)) return
    throw Object.assign(new Error(`Nothing to move: ${source} is gone`), { code: 'ENOENT' })
  }
  await mkdir(dirname(destination), { recursive: true })
  if (mode === 'copy') {
    await copyIntoPlace(source, destination)
    return
  }
  try {
    await rename(source, destination)
  } catch (error) {
    if (errnoCode(error) !== 'EXDEV') throw error
    await copyIntoPlace(source, destination)
    await unlink(source)
  }
}

export interface ItemMover extends FileMover {
  /** `downloadItemId` ties the pending_moves row to the queue item it belongs to. */
  place(source: string, destination: string, keepOriginal: boolean, downloadItemId?: number): Promise<void>
}

/** `pathApi` is the running system's path module; tests pass path.win32 to prove the Windows result on any OS. */
export function createFileMover(db: Db, pathApi: PlatformPath = nodePath): ItemMover {
  const insert = db.prepare(
    'INSERT INTO pending_moves (download_item_id, source_path, dest_path, mode, created_at) VALUES (?, ?, ?, ?, ?)'
  )
  const remove = db.prepare('DELETE FROM pending_moves WHERE id = ?')
  const removeSame = db.prepare('DELETE FROM pending_moves WHERE source_path = ? AND dest_path = ?')

  return {
    async place(source, destination, keepOriginal, downloadItemId) {
      const mode = keepOriginal ? 'copy' : 'move'
      removeSame.run(source, destination)
      const { lastInsertRowid } = insert.run(downloadItemId ?? null, source, destination, mode, new Date().toISOString())
      try {
        await perform(source, destination, mode)
      } finally {
        // Success: done. Failure: the caller reports it and decides on a retry; only a crash
        // (neither branch runs) leaves the row for resume().
        remove.run(lastInsertRowid)
      }
    },

    async resume() {
      const rows = db.prepare('SELECT id, source_path, dest_path, mode FROM pending_moves ORDER BY id').all() as unknown as PendingRow[]
      let firstError: unknown
      for (const row of rows) {
        try {
          await perform(row.source_path, row.dest_path, row.mode)
          remove.run(row.id)
        } catch (error) {
          if (errnoCode(error) === 'ENOENT') remove.run(row.id) // nothing left to finish
          else firstError ??= error
        }
      }
      if (firstError) throw firstError
    },

    destination(folders: Settings['folders'], media, relative) {
      // The name is always "/"-separated (see Naming); split it so the system's own separator joins it.
      return pathApi.join(folders[FOLDER_OF_MEDIA[media]], ...relative.split('/'))
    }
  }
}
