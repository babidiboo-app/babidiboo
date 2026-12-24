// Typed calls into main. Screens use call() and on(); never window.babi directly.
import { AppError } from '@shared/errors'
import type { Method, Req, Res } from '@shared/ipc/contract'
import type { EventMap, EventName } from '@shared/ipc/events'

/** Methods with an empty request may omit the payload. Rejects with AppError on failure. */
export async function call<M extends Method>(
  method: M,
  ...args: Record<string, never> extends Req<M> ? [payload?: Req<M>] : [payload: Req<M>]
): Promise<Res<M>> {
  const result = await window.babi.call(method, (args[0] ?? {}) as Req<M>)
  if (!result.ok) throw new AppError(result.error.code, result.error.message)
  return result.value
}

export function on<E extends EventName>(event: E, listener: (payload: EventMap[E]) => void): () => void {
  return window.babi.on(event, listener)
}
