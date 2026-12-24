// Talks to one helper process: request/answer correlation by id, events, and its lifetime.
import type { HelperProcess, LaunchHelper } from './process'
import { HelperError, PROTOCOL_VERSION, type HelperErrorCode, type HelperEvent, type Hello } from './protocol'

export interface HelperClientOptions {
  launch: LaunchHelper
  /** The helper's command-line arguments, the same at every start. */
  args: string[]
  onEvent(event: HelperEvent): void
  /** The process ended without stop() being asked for. */
  onCrash(reason: string): void
}

interface Pending {
  resolve(value: unknown): void
  reject(error: Error): void
}

export function abortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) return signal.reason
  const error = new Error('Aborted')
  error.name = 'AbortError'
  return error
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

export class HelperClient {
  private process: HelperProcess | null = null
  private pending = new Map<number, Pending>()
  private nextId = 1
  private stopping = false
  private starting = false
  private hello: Hello | null = null

  constructor(private readonly options: HelperClientOptions) {}

  get running(): boolean {
    return this.process !== null && this.hello !== null
  }

  get info(): Hello | null {
    return this.hello
  }

  /** Starts the process and checks that it speaks our protocol. Throws HelperError. */
  async start(): Promise<Hello> {
    if (this.process || this.starting) throw new HelperError('internal', 'The torrent helper is already started')
    this.stopping = false
    this.starting = true
    this.hello = null
    try {
      const process = this.options.launch(this.options.args)
      this.process = process
      process.onLine((line) => this.onLine(line))
      process.onExit((reason) => this.onExit(process, reason))
      try {
        const hello = await this.send<Hello>('hello', {}, undefined, process)
        if (hello.protocol !== PROTOCOL_VERSION)
          throw new HelperError('protocol', `The torrent helper speaks protocol ${hello.protocol}, this app needs ${PROTOCOL_VERSION}`)
        this.hello = hello
        return hello
      } catch (error) {
        this.process = null
        process.kill()
        throw error
      }
    } finally {
      this.starting = false
    }
  }

  /** One request. Aborting the signal rejects at once and tells the helper to drop a pending add. */
  call<T>(cmd: string, args: object = {}, signal?: AbortSignal): Promise<T> {
    if (!this.process || !this.hello) return Promise.reject(new HelperError('exited', 'The torrent helper is not running'))
    return this.send<T>(cmd, args, signal, this.process)
  }

  /**
   * Answers something the helper asked (a `resolved` name), also while it is still starting: the
   * helper may need a name before it says hello. Dropped when the helper is gone.
   */
  answer(cmd: string, args: object): void {
    if (!this.process) return
    this.send(cmd, args, undefined, this.process).catch(() => {})
  }

  /** Orderly end: ask the helper to shut down, kill it when it does not within `graceMs`. */
  async stop(graceMs: number): Promise<void> {
    const process = this.process
    if (!process) return
    this.stopping = true
    const gone = new Promise<void>((resolve) => process.onExit(() => resolve()))
    try {
      this.send('shutdown', {}, undefined, process).catch(() => {})
      process.closeInput()
    } catch {
      // Already gone.
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        process.kill()
        resolve()
      }, graceMs)
    })
    await Promise.race([gone, timedOut])
    clearTimeout(timer)
  }

  private send<T>(cmd: string, args: object, signal: AbortSignal | undefined, process: HelperProcess): Promise<T> {
    if (signal?.aborted) return Promise.reject(abortError(signal))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        if (!this.pending.delete(id)) return
        reject(abortError(signal))
        try {
          process.write(JSON.stringify({ id: this.nextId++, cmd: 'cancel', target: id }))
        } catch {
          // The helper is gone: nothing left to cancel.
        }
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const settle = <V>(fn: (value: V) => void) => (value: V) => {
        signal?.removeEventListener('abort', onAbort)
        fn(value)
      }
      this.pending.set(id, { resolve: settle(resolve as (v: unknown) => void), reject: settle(reject) })
      try {
        process.write(JSON.stringify({ id, cmd, ...args }))
      } catch (error) {
        this.pending.delete(id)
        signal?.removeEventListener('abort', onAbort)
        reject(error instanceof Error ? error : new HelperError('exited', String(error)))
      }
    })
  }

  private onLine(line: string): void {
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (typeof message !== 'object' || message === null) return
    const record = message as Record<string, unknown>
    if (typeof record.event === 'string') {
      this.options.onEvent(record as unknown as HelperEvent)
      return
    }
    if (typeof record.id !== 'number') return
    const pending = this.pending.get(record.id)
    if (!pending) return
    this.pending.delete(record.id)
    if (record.ok === true) pending.resolve(record.result)
    else {
      const error = (record.error ?? {}) as { code?: HelperErrorCode; message?: string }
      pending.reject(new HelperError(error.code ?? 'internal', error.message ?? 'The torrent helper refused the request'))
    }
  }

  private onExit(process: HelperProcess, reason: string): void {
    if (this.process !== process && this.process !== null) return
    const wasRunning = this.process === process
    this.process = null
    this.hello = null
    const error = new HelperError('exited', `The torrent helper stopped (${reason})`)
    const waiting = [...this.pending.values()]
    this.pending.clear()
    for (const pending of waiting) pending.reject(error)
    if (wasRunning && !this.stopping && !this.starting) this.options.onCrash(reason)
  }
}
