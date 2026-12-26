// SPDX-License-Identifier: AGPL-3.0-only
// Long lists (work log, transcript, activity) render only their tail once they pass 200 items: the DOM stays small and
// a streaming update never re-renders thousands of rows. "Show earlier" reveals older items a page at a time.
import { useCallback, useState } from 'react'

export const TAIL_THRESHOLD = 200
export const TAIL_PAGE = 100

export interface Tail<T> { visible: T[]; hidden: number; showEarlier: () => void; showAll: () => void }

export function useTail<T>(items: T[], threshold = TAIL_THRESHOLD, page = TAIL_PAGE): Tail<T> {
  const [limit, setLimit] = useState(page)
  const showEarlier = useCallback(() => setLimit(l => l + page), [page])
  const showAll = useCallback(() => setLimit(Number.MAX_SAFE_INTEGER), [])
  if (items.length <= threshold) return { visible: items, hidden: 0, showEarlier, showAll }
  const visible = items.slice(-Math.min(limit, items.length))
  return { visible, hidden: items.length - visible.length, showEarlier, showAll }
}
