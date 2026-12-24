// Running a helper program (yt-dlp, ffmpeg) behind one small seam, so tests script the program's
// output instead of starting anything.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

export interface ProcessSpec {
  command: string
  args: string[]
  env?: Record<string, string>
  onStdoutLine?: (line: string) => void
  onStderrLine?: (line: string) => void
  /** Aborting stops the program (graceful first, forced after a few seconds) and rejects. */
  signal?: AbortSignal
}

/** Resolves with the exit code once the program ended. Rejects when it cannot start (ENOENT) or was aborted. */
export type RunProcess = (spec: ProcessSpec) => Promise<number>

export function abortError(): Error {
  const error = new Error('Aborted')
  error.name = 'AbortError'
  return error
}

export const isAbortError = (error: unknown): boolean => error instanceof Error && error.name === 'AbortError'

const FORCE_KILL_AFTER_MS = 5000

export const runProcess: RunProcess = (spec) => {
  const { promise, resolve, reject } = Promise.withResolvers<number>()
  if (spec.signal?.aborted) {
    reject(abortError())
    return promise
  }
  const child = spawn(spec.command, spec.args, {
    env: { ...process.env, ...spec.env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  })
  if (spec.onStdoutLine) createInterface({ input: child.stdout }).on('line', spec.onStdoutLine)
  else child.stdout.resume()
  if (spec.onStderrLine) createInterface({ input: child.stderr }).on('line', spec.onStderrLine)
  else child.stderr.resume()

  let aborted = false
  let forceTimer: NodeJS.Timeout | undefined
  const onAbort = (): void => {
    aborted = true
    child.kill('SIGTERM')
    forceTimer = setTimeout(() => child.kill('SIGKILL'), FORCE_KILL_AFTER_MS)
  }
  spec.signal?.addEventListener('abort', onAbort, { once: true })
  const cleanup = (): void => {
    spec.signal?.removeEventListener('abort', onAbort)
    clearTimeout(forceTimer)
  }
  child.once('error', (error) => {
    cleanup()
    reject(error)
  })
  child.once('close', (code) => {
    cleanup()
    if (aborted) reject(abortError())
    else resolve(code ?? -1)
  })
  return promise
}
