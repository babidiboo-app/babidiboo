// The single entry point for renderer calls: checks the method exists, validates the payload
// with the contract's zod schema, runs the handler, and always answers an IpcResult (never
// throws across the bridge). Every failed call goes to `log`, so the log shows what a screen
// was told (and why) even when the screen only says "Something went wrong".
import { AppError, isAppError } from '@shared/errors'
import type { IpcCallMessage, IpcResult } from '@shared/ipc/channels'
import { contract, type Method, type ParsedReq, type Res } from '@shared/ipc/contract'

export type Handlers = { [M in Method]: (req: ParsedReq<M>) => Promise<Res<M>> | Res<M> }

export type Dispatch = (message: unknown) => Promise<IpcResult<unknown>>

const isMethod = (name: unknown): name is Method => typeof name === 'string' && Object.hasOwn(contract, name)

/** `log` gets every failure: an AppError the renderer is answered with, or the unexpected error behind an INTERNAL answer. */
export function createDispatch(handlers: Handlers, log: (error: unknown, method: string) => void = () => {}): Dispatch {
  const refuse = (method: string, error: AppError): IpcResult<unknown> => {
    log(error, method)
    return { ok: false, error: error.toPayload() }
  }
  return async (message) => {
    const { method, payload } = (message ?? {}) as Partial<IpcCallMessage>
    if (!isMethod(method)) return refuse(String(method), new AppError('UNKNOWN_METHOD', `Unknown method: ${String(method)}`))
    const parsed = contract[method].req.safeParse(payload ?? {})
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      const where = issue?.path.length ? `${issue.path.join('.')}: ` : ''
      return refuse(method, new AppError('INVALID_REQUEST', `${method}: ${where}${issue?.message ?? 'invalid'}`))
    }
    try {
      const handler = handlers[method] as (req: unknown) => unknown
      return { ok: true, value: await handler(parsed.data) }
    } catch (error) {
      log(error, method)
      if (isAppError(error)) return { ok: false, error: error.toPayload() }
      return { ok: false, error: new AppError('INTERNAL', 'Something went wrong').toPayload() }
    }
  }
}
