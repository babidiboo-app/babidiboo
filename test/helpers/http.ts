// Replay transport: answers requests from a script of recorded replies, in order, and fails the
// test on any request it was not told about. Recorded bodies live in test/fixtures/<slice>/
// (real answers captured once by hand, trimmed, with secrets removed).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { HttpRequest, HttpResponse, Transport } from '../../src/main/http/polite'

export interface ReplayStep {
  /** Exact URL, or a RegExp tested against the full URL. */
  url: string | RegExp
  method?: HttpRequest['method']
  status?: number
  headers?: Record<string, string>
  /** string = raw body; object = JSON-encoded; Uint8Array = bytes. */
  body?: string | object | Uint8Array
  /** Throw instead of answering (simulates a network failure). */
  fail?: Error
}

export interface Replay {
  transport: Transport
  /** Requests received so far, in order. */
  requests: HttpRequest[]
  /** Throws when some scripted step was never requested. */
  assertDone(): void
}

const encode = (body: ReplayStep['body']): Uint8Array =>
  body === undefined
    ? new Uint8Array()
    : body instanceof Uint8Array
      ? body
      : new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body))

/** Steps are consumed in order; a request that does not match the next step fails the test. */
export function replay(steps: ReplayStep[]): Replay {
  const queue = [...steps]
  const requests: HttpRequest[] = []
  const transport: Transport = async (request) => {
    requests.push(request)
    const step = queue.shift()
    const method = request.method ?? 'GET'
    if (!step) throw new Error(`Unexpected request (script exhausted): ${method} ${request.url}`)
    const urlOk = typeof step.url === 'string' ? step.url === request.url : step.url.test(request.url)
    if (!urlOk || (step.method ?? 'GET') !== method)
      throw new Error(`Unexpected request: ${method} ${request.url}; next scripted: ${step.method ?? 'GET'} ${String(step.url)}`)
    if (step.fail) throw step.fail
    return { status: step.status ?? 200, headers: step.headers ?? {}, body: encode(step.body) } satisfies HttpResponse
  }
  return {
    transport,
    requests,
    assertDone() {
      if (queue.length) throw new Error(`${queue.length} scripted request(s) never made, next: ${String(queue[0]!.url)}`)
    }
  }
}

/** Reads test/fixtures/<slice>/<name> as text. */
export function fixture(slice: string, name: string): string {
  return readFileSync(join(import.meta.dirname, '..', 'fixtures', slice, name), 'utf8')
}
