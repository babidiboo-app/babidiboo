// Music lists as main sends them, for the screen tests: lists.start and lists.get answer with one of these,
// and lists.lines events change its lines.
import { canTick } from '@shared/musicLists'
import type { ImportItem, ListCheck, ListLine, MusicList } from '@shared/types'

/** A line where the catalog left it; a found line starts ticked, as main ticks it. */
export const listLine = (check: ListCheck, over: Partial<ListLine> = {}): ListLine => ({
  check,
  busySince: null,
  againAt: null,
  ticked: canTick(check),
  outcome: null,
  ask: null,
  reply: null,
  downloads: [],
  ...over
})

/** A list of these items, each key's line checked by `check`. */
export function musicList(
  head: Pick<MusicList, 'kind' | 'source' | 'name'> & Partial<Pick<MusicList, 'id' | 'unread'>>,
  items: ImportItem[],
  check: (item: ImportItem) => ListCheck
): MusicList {
  const lines: Record<string, ListLine> = {}
  for (const item of items) lines[item.key] ??= listLine(check(item))
  return { id: 1, createdAt: 0, ...head, items, lines }
}
