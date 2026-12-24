import type { IpcResult } from '../shared/ipc/channels'
import type { Method, Req, Res } from '../shared/ipc/contract'
import type { EventMap, EventName } from '../shared/ipc/events'

/** What the preload exposes as window.babi. Use src/renderer/src/lib/babi.ts, not this, in screens. */
export interface BabiBridge {
  call<M extends Method>(method: M, payload: Req<M>): Promise<IpcResult<Res<M>>>
  /** Returns the unsubscribe function. */
  on<E extends EventName>(event: E, listener: (payload: EventMap[E]) => void): () => void
}

declare global {
  interface Window {
    babi: BabiBridge
  }
}
