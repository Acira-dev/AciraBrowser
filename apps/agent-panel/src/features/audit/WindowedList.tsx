// SPDX-License-Identifier: AGPL-3.0-only
// A windowed list of rows (the browser's `.lib-row` is 40 tall; a row that needs a second line says so with `heightOf`). Only the rows near the viewport are rendered; the list's own box has the
// full height, so the page keeps one scrollbar (the browser's) and a long run never costs hundreds of nodes. `lib-list` supplies the History list's own 6 px top padding.
import { useMemo, useRef, type ReactNode } from 'react'
import { offsetsOf, useWindowed } from './useWindowed'

export const ROW_H = 40

interface Props<T> {
  items: readonly T[]
  keyOf: (item: T) => string
  row: (item: T, index: number) => ReactNode
  rowH?: number
  /** A row's own height when rows differ (a row with a second line). */
  heightOf?: (item: T, index: number) => number
  label: string
  testId?: string
}

export function WindowedList<T>({ items, keyOf, row, rowH = ROW_H, heightOf, label, testId }: Props<T>) {
  const ref = useRef<HTMLDivElement>(null)
  const offsets = useMemo(() => (heightOf ? offsetsOf(items.map((item, i) => heightOf(item, i))) : undefined), [items, heightOf])
  const { start, end } = useWindowed(ref, items.length, offsets ?? rowH)
  const topOf = (i: number): number => (offsets ? offsets[i]! : i * rowH)
  const heightAt = (i: number): number => (offsets ? offsets[i + 1]! - offsets[i]! : rowH)
  return (
    <div className="lib-list ap-audit__list" role="rowgroup" aria-label={label} aria-rowcount={items.length} data-testid={testId}>
      <div ref={ref} className="ap-audit__window" style={{ height: topOf(items.length) }}>
        {items.slice(start, end).map((item, i) => (
          <div key={keyOf(item)} className="ap-audit__slot" role="row" aria-rowindex={start + i + 1} style={{ top: topOf(start + i), height: heightAt(start + i) }}>
            {row(item, start + i)}
          </div>
        ))}
      </div>
    </div>
  )
}
