// Typed main→renderer event bus. Services emit; src/main/index.ts forwards every event to the
// app's own window over IPC_EVENT. Tests subscribe directly.
import type { EventMap, EventName } from '@shared/ipc/events'

export type EventListener = <E extends EventName>(event: E, payload: EventMap[E]) => void

export interface EventBus {
  emit<E extends EventName>(event: E, payload: EventMap[E]): void
  /** Returns the unsubscribe function. */
  subscribe(listener: EventListener): () => void
}

export function createEventBus(): EventBus {
  const listeners = new Set<EventListener>()
  return {
    emit(event, payload) {
      for (const listener of listeners) listener(event, payload)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}
