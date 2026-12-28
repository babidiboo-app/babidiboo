import type { BrowserWindow, Rectangle } from 'electron'
import type { PageArea } from '@shared/types'

/** The app page measures in its CSS pixels; a page laid over it is placed in window units. */
export function windowBounds(owner: BrowserWindow, area: PageArea): Rectangle {
  const zoom = owner.webContents.getZoomFactor()
  return { x: Math.round(area.x * zoom), y: Math.round(area.y * zoom), width: Math.round(area.width * zoom), height: Math.round(area.height * zoom) }
}
