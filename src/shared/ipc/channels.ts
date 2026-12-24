// The only two Electron IPC channels. Every method rides IPC_CALL as { method, payload };
// every main→renderer event rides IPC_EVENT as { event, payload }. Kept free of zod so the
// sandboxed preload stays tiny.

export const IPC_CALL = 'babi:call'
export const IPC_EVENT = 'babi:event'

import type { ErrorPayload } from '../errors'

export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: ErrorPayload }

export interface IpcCallMessage {
  method: string
  payload: unknown
}

export interface IpcEventMessage {
  event: string
  payload: unknown
}
