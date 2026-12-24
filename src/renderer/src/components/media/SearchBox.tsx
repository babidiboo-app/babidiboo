// The search box of Movies, TV Shows and Music. It remembers what was searched on its tab (in main's
// database, never sent anywhere) and suggests it as the user types, like an autocomplete: past
// searches close to the typed text, forgiving a typo or two, best first; an empty box shows nothing.
// A click or Enter on a suggestion searches it; its trash can (or Delete on the highlighted row)
// forgets it and leaves the list open. Escape closes the list and keeps the text.
import { useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { SearchKind } from '@shared/types'
import { call } from '../../lib/babi'
import { PixelIcon } from '../PixelIcon'

/** How many suggestions show at once. */
export const SUGGESTIONS_SHOWN = 8

/** Lowercase, accents and punctuation dropped, single spaces: "Amélie!" and "amelie" read the same. */
function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/**
 * The fewest typos (a letter wrong, missing, extra, or two swapped) that turn `typed` into some
 * stretch of `past`. 0 means `past` contains it as is.
 */
function typos(typed: string, past: string): number {
  // Row i, column j: typos to match the first i typed letters against a stretch of past ending at
  // letter j; the stretch may start anywhere, so row 0 is all zeros.
  let before = new Array<number>(past.length + 1).fill(0)
  let prev = new Array<number>(past.length + 1).fill(0)
  for (let i = 1; i <= typed.length; i++) {
    const row = new Array<number>(past.length + 1)
    row[0] = i
    for (let j = 1; j <= past.length; j++) {
      const same = typed[i - 1] === past[j - 1] ? 0 : 1
      row[j] = Math.min(prev[j - 1]! + same, prev[j]! + 1, row[j - 1]! + 1)
      if (i > 1 && j > 1 && typed[i - 1] === past[j - 2] && typed[i - 2] === past[j - 1]) {
        row[j] = Math.min(row[j]!, before[j - 2]! + 1)
      }
    }
    before = prev
    prev = row
  }
  return Math.min(...prev)
}

/**
 * Past searches matching the typed text, best first: starting with it, then containing it, then
 * close to it with a typo or two (one allowed per four letters typed), newest first on a tie. Capitals
 * and accents never matter. An empty box gives none.
 */
export function suggest(history: readonly string[], typed: string): string[] {
  const t = fold(typed)
  if (!t) return []
  const allowed = Math.floor(t.length / 4)
  const scored: { past: string; score: number }[] = []
  for (const past of history) {
    const folded = fold(past)
    const score = folded.startsWith(t) ? -1 : typos(t, folded)
    if (score <= allowed) scored.push({ past, score })
  }
  // Array sort is stable, so newest first stays within the same score.
  return scored
    .sort((a, b) => a.score - b.score)
    .slice(0, SUGGESTIONS_SHOWN)
    .map((s) => s.past)
}

interface Props {
  id: string
  label: string
  /** Which tab's search history to remember into and suggest from. */
  kind: SearchKind
  /** Text the box starts with (the last search, when coming back to the screen). */
  initial?: string
  /** Greys the Search button while a search runs. */
  busy?: boolean
  /** Told of every change to the text. */
  onType?(text: string): void
  /** Runs when the user presses Enter or Search with something typed, or picks a suggestion. Receives the trimmed text. */
  onSearch(query: string): void
  /** Whether a search goes into the history; a pasted link, say, is not worth suggesting again. Default: all. */
  remember?(query: string): boolean
  /** Longest text the box takes (a pasted share link is long). */
  maxLength?: number
}

export function SearchBox({ id, label, kind, initial = '', busy = false, onType, onSearch, remember, maxLength = 200 }: Props) {
  const { t } = useTranslation()
  const [text, setText] = useState(initial)
  const [history, setHistory] = useState<string[] | null>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const asked = useRef(false)

  const shown = open && history ? suggest(history, text) : []
  const expanded = shown.length > 0
  const listId = `${id}-past`
  const optionId = (i: number) => `${id}-past-${i}`

  const load = () => {
    if (asked.current) return
    asked.current = true
    call('searchHistory.list', { kind }).then(setHistory, () => {
      asked.current = false
    })
  }

  const close = () => {
    setOpen(false)
    setActive(-1)
  }

  const type = (value: string) => {
    setText(value)
    onType?.(value)
    setOpen(true)
    setActive(-1)
  }

  const run = (query: string) => {
    close()
    onSearch(query)
    if (remember && !remember(query)) return
    // History is a help, not part of the search: a failure to save it changes nothing on screen.
    call('searchHistory.add', { kind, query }).then(setHistory, () => {})
  }

  const pick = (query: string) => {
    setText(query)
    onType?.(query)
    run(query)
  }

  const forget = (query: string) => {
    const left = shown.length - 1
    setActive((a) => (a >= left ? left - 1 : a))
    setHistory((h) => (h ? h.filter((past) => past !== query) : h))
    call('searchHistory.remove', { kind, query }).then(setHistory, () => {
      asked.current = false
      setHistory(null)
      load()
    })
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const query = text.trim()
    if (query) run(query)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!expanded) return
    const last = shown.length - 1
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((a) => (a >= last ? 0 : a + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => (a < 0 ? last : a - 1))
    } else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault()
      pick(shown[active]!)
    } else if (e.key === 'Escape') {
      // Closes the list only: the text stays, and nothing behind the box hears this Escape.
      e.preventDefault()
      e.stopPropagation()
      close()
    } else if (e.key === 'Delete' && active >= 0) {
      e.preventDefault()
      forget(shown[active]!)
    }
  }

  return (
    <form className="search" role="search" autoComplete="off" onSubmit={submit}>
      <div className="combo">
        <label className="sr" htmlFor={id}>
          {label}
        </label>
        <input
          id={id}
          className="field"
          type="search"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-activedescendant={expanded && active >= 0 ? optionId(active) : undefined}
          aria-describedby={`${id}-past-hint`}
          maxLength={maxLength}
          value={text}
          placeholder={label}
          onChange={(e) => type(e.target.value)}
          onFocus={() => {
            load()
            setOpen(true)
          }}
          onClick={() => setOpen(true)}
          onBlur={close}
          onKeyDown={onKeyDown}
        />
        <span id={`${id}-past-hint`} className="sr">
          {t('searchHistory.hint')}
        </span>
        <div className="sugg" hidden={!expanded}>
          <p className="sugg-h" aria-hidden="true">
            {t('searchHistory.title')}
          </p>
          <ul id={listId} role="listbox" aria-label={t('searchHistory.title')}>
            {shown.map((past, i) => (
              <li
                key={past}
                id={optionId(i)}
                role="option"
                aria-selected={i === active}
                className={i === active ? 'on' : undefined}
                // Keep the focus in the box: a click here must not close the list before it lands.
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(past)}
              >
                <span className="q">{past}</span>
                {/* Mouse only: Delete on the highlighted row does the same from the keyboard (said in the hint). */}
                <button
                  type="button"
                  className="sugg-del"
                  tabIndex={-1}
                  aria-hidden="true"
                  title={t('searchHistory.remove', { query: past })}
                  onClick={(e) => {
                    e.stopPropagation()
                    forget(past)
                  }}
                >
                  <PixelIcon name="trash" size={14} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <button className="btn pri" type="submit" disabled={busy}>
        {t('actions.search')}
      </button>
    </form>
  )
}
