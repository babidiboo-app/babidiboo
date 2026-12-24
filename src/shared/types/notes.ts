// Notices sent from main to the screen: shown in the message bar, or as corner notes when the bar
// is hidden. Only real events (started, finished, failed, subscription ending, YouTube busy), never
// screen tips. Text is an i18n key so the renderer translates it in the current language.

export type NoteLevel = 'info' | 'done' | 'failed' | 'warn'

export interface Note {
  id: string
  level: NoteLevel
  /** Namespaced i18n key, e.g. "downloads:note.finished". */
  key: string
  params?: Record<string, string | number>
  /**
   * Optional button; 'downloads' = "See Downloads", 'settings' = "Open Settings", 'update' = "Restart to update",
   * 'list' = "Open the list" (params `list`: its id, `screen`: 'music' or 'import').
   */
  action?: 'downloads' | 'settings' | 'update' | 'list'
}
