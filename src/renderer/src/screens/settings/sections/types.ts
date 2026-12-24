import type { Settings, SettingsPatch } from '@shared/types'

/** What every section needs: the current choices and a way to change some of them. */
export interface SectionProps {
  settings: Settings
  onPatch(patch: SettingsPatch): void
  /** Wizard page: no box and no heading, the page supplies them. */
  bare?: boolean
}
