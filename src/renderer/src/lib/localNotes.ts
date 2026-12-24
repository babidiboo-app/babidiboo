// Notes the renderer itself hands to the message bar, beside the ones main pushes (notes.push).
// Used when the screen that should have said something is gone: an Auto answer that lands after
// the person moved on to another tab is said here (GrabScope's background scope), with its buttons.
import type { Note, NoteLevel } from '@shared/types'

export interface LocalAction {
  label: string
  primary?: boolean
  run(): void
}

/** A sentence already worded on screen, with its own buttons. `stay`: a question; it never leaves the corner by itself. */
export interface WordedNote {
  id: string
  level: NoteLevel
  text: string
  actions: LocalAction[]
  stay: boolean
}

export type LocalNote = Note | WordedNote

type Listener = (note: LocalNote) => void

const listeners = new Set<Listener>()
let seq = 0

export function onLocalNote(listener: Listener): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function sayLocally(note: Omit<Note, 'id'> | Omit<WordedNote, 'id'>): void {
  const full = { id: `local-${++seq}`, ...note } as LocalNote
  for (const listener of listeners) listener(full)
}
