// SPDX-License-Identifier: AGPL-3.0-only
// Small hooks the Audit log and the Backtest page share with Activity's page behaviour: a debounced value, the list's arrow keys, and the sticky toolbar's measured height.
// The detail card is a sheet over the list's right side at every width: the list never leaves the Settings column (R101 QA).
import { useEffect, useLayoutEffect, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms)
    return () => window.clearTimeout(t)
  }, [value, ms])
  return v
}

/** Arrow keys walk the rows (`[data-lib-stop]`), "/" focuses the search, ArrowUp from the first row returns to it. */
export function useListKeys(root: RefObject<HTMLElement | null>, search: RefObject<HTMLInputElement | null>) {
  return (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key === '/' && document.activeElement !== search.current && !/^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName)) {
      e.preventDefault()
      search.current?.focus({ preventScroll: true })
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const t = e.target as HTMLElement
    if (t.tagName === 'INPUT') {
      if (e.key === 'ArrowDown') {
        const first = root.current?.querySelector<HTMLElement>('[data-lib-stop]')
        if (first) { e.preventDefault(); first.focus() }
      }
      return
    }
    const stops = [...(root.current?.querySelectorAll<HTMLElement>('[data-lib-stop]') ?? [])]
    const at = stops.indexOf(t)
    if (at < 0) return
    e.preventDefault()
    const next = stops[at + (e.key === 'ArrowDown' ? 1 : -1)]
    if (next) next.focus()
    else if (e.key === 'ArrowUp') search.current?.focus({ preventScroll: true })
  }
}

/** The day headings stick under the toolbar: its real height is the offset (`--ap-act-bar`). */
export function useBarHeight(host: RefObject<HTMLElement | null>, bar: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const el = bar.current
    const root = host.current
    if (!el || !root) return
    const set = () => root.style.setProperty('--ap-act-bar', `${el.offsetHeight}px`)
    set()
    const ro = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(set)
    ro?.observe(el)
    return () => ro?.disconnect()
  })
}
