// The one place that starts the helper program. Everything else talks to a HelperProcess, so
// tests plug in a fake that speaks the same lines.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { HelperError } from './protocol'

export interface HelperProcess {
  /** Sends one line (no trailing newline needed). */
  write(line: string): void
  /** Called for every line the helper prints on stdout. */
  onLine(listener: (line: string) => void): void
  /** Called once when the process is gone, with a short description. */
  onExit(listener: (reason: string) => void): void
  /** Closes stdin: the helper's way to learn the app is done. */
  closeInput(): void
  kill(): void
}

export type LaunchHelper = (args: string[]) => HelperProcess

/** Runs `binary args…` (with `env` added to the app's environment), forwarding the helper's stderr to the app log. */
export function spawnHelper(binary: string, args: string[], env?: Record<string, string>): HelperProcess {
  const child = spawn(binary, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: env && { ...process.env, ...env } })
  const exitListeners: ((reason: string) => void)[] = []
  let exited = false
  const finish = (reason: string) => {
    if (exited) return
    exited = true
    for (const listener of exitListeners) listener(reason)
  }
  child.once('error', (error) => finish(`could not run the torrent helper: ${error.message}`))
  child.once('exit', (code, signal) => finish(signal ? `killed by ${signal}` : `exit code ${code}`))
  child.stdin.on('error', () => {
    // The helper is gone; the exit event reports it.
  })
  child.stderr.on('data', (chunk: Buffer) => process.stderr.write(`[torrent-helper] ${chunk.toString('utf8')}`))
  return {
    write: (line) => {
      if (!exited && child.stdin.writable) child.stdin.write(`${line}\n`)
      else throw new HelperError('exited', 'The torrent helper is not running')
    },
    onLine: (listener) => createInterface({ input: child.stdout }).on('line', listener),
    onExit: (listener) => {
      if (exited) queueMicrotask(() => listener('already exited'))
      else exitListeners.push(listener)
    },
    closeInput: () => child.stdin.end(),
    kill: () => {
      child.kill()
    }
  }
}
