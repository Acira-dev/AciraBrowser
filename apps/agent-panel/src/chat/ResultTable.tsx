// SPDX-License-Identifier: AGPL-3.0-only
// A table in an answer: sortable columns, copy as CSV or Markdown, Save as CSV. Cells are text (links are the same inert
// buttons as everywhere); exports follow the order on screen.
import { ArrowDown, ArrowUp, ChevronDown, ClipboardCopy, Download } from '@/ui/icons'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Popover } from '../ui/Popover'
import { autoDir, firstStrongDir } from '../ui/bidi'
import { saveFileViaShell, saveMessage } from '../ipc/saveFile'
import { showToast } from '../state/app'
import { toCsv, toMarkdown, sortRows, numberColumns, type TableData, MAX_TABLE_ROWS } from './table'


import { tr, trRich } from '../ui/tr'
type Dir = 'asc' | 'desc'

/** Save through the shell's save dialog (files.saveAs). Reports what really happened: the panel's session blocks browser downloads, so there is no silent fallback that pretends. */
export async function saveText(suggestedName: string, mediaType: string, content: string): Promise<boolean> {
  const outcome = await saveFileViaShell(suggestedName, mediaType, content)
  const message = saveMessage(outcome, suggestedName)
  if (message) showToast(message)
  return outcome.kind === 'saved'
}

export function ResultTable({ table, renderCell }: { table: TableData; renderCell: (src: string, key: string, plain: boolean) => ReactNode }) {
  const [sort, setSort] = useState<{ col: number; dir: Dir } | undefined>()
  const rows = useMemo(() => (sort ? sortRows(table.rows, sort.col, sort.dir) : table.rows), [table.rows, sort])
  const figures = useMemo(() => numberColumns(table.header, table.rows, table.align), [table]) // DSNB8 B4: figure columns line up on the right
  const copy = async (what: 'csv' | 'markdown') => {
    try {
      await navigator.clipboard.writeText(what === 'csv' ? toCsv(table.header, rows) : toMarkdown(table.header, table.align, rows))
      showToast(what === 'csv' ? tr("pn.chat.ResultTable.copiedTheTableAsCsv") : tr("pn.chat.ResultTable.copiedTheTableAsMarkdown"))
    } catch {
      showToast(tr("pn.chat.ResultTable.couldnTCopyTheTable"))
    }
  }
  // OUT-5: a table wider than its column fades where it is clipped (and says so by that fade); its first column stays in view
  const scroller = useRef<HTMLDivElement>(null)
  const [more, setMore] = useState(false)
  const measure = useCallback(() => {
    const el = scroller.current
    if (!el) return
    setMore(el.scrollWidth - el.clientWidth - el.scrollLeft > 4)
    // RULED 12 Dec 2026 by the founder (wide tables in real use): a column the box cuts shows only a faint edge (design.css), so the cut
    // reads as "more to the right", never as a broken word; the box shows its scrollbar while it is wider than its column (presentation only)
    el.toggleAttribute('data-wide', el.scrollWidth - el.clientWidth > 4)
    const table = el.querySelector('table')
    if (!table) return
    const box = el.getBoundingClientRect()
    const cut = getComputedStyle(table).direction === 'ltr' ? [...table.querySelectorAll<HTMLElement>('thead th')].find(th => { const r = th.getBoundingClientRect(); return r.right > box.right + 1 && r.left < box.right - 1 }) : undefined
    if (!cut) { table.removeAttribute('data-cut'); return }
    const at = cut.getBoundingClientRect().left - table.getBoundingClientRect().left
    table.setAttribute('data-cut', '')
    table.style.setProperty('--cut-at', `${Math.round(at)}px`)
    table.style.setProperty('--cut-w', `${Math.max(16, Math.round(box.right - cut.getBoundingClientRect().left))}px`)
  }, [])
  useEffect(() => {
    measure()
    const el = scroller.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [measure, rows])
  // one quiet "Copy / Save as..." menu instead of three buttons
  const [menu, setMenu] = useState(false)
  const menuBtn = useRef<HTMLButtonElement>(null)
  const toggle = (col: number) => setSort(s => (!s || s.col !== col ? { col, dir: 'asc' } : s.dir === 'asc' ? { col, dir: 'desc' } : undefined))
  return (
    <figure className="ap-table" data-testid="result-table" data-more={more || undefined}>
      <div className="ap-table__scroll" ref={scroller} onScroll={measure}>
        {/* the table reads in the direction of its first text (dir="auto" skips descendants that carry a dir of their own, so the cells' would hide it) */}
        <table dir={firstStrongDir([...table.header, ...(table.rows[0] ?? [])].join(' '))}>
          <thead>
            <tr>
              {table.header.map((h, c) => (
                <th key={c} scope="col" data-num={figures[c] || undefined} dir={autoDir(h)} aria-sort={sort?.col === c ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} style={{ textAlign: table.align[c] }}>
                  <button type="button" className="ap-table__sort" onClick={() => toggle(c)} title={tr("pn.chat.ResultTable.sortByThisColumn")}>
                    {renderCell(h, `h${c}`, true)}
                    {sort?.col === c && (sort.dir === 'asc' ? <ArrowUp size={11} aria-hidden="true" /> : <ArrowDown size={11} aria-hidden="true" />)}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, ri) => (
              <tr key={ri}>{r.map((cell, c) => <td key={c} data-num={figures[c] || undefined} dir={autoDir(cell)} style={{ textAlign: table.align[c] }}>{renderCell(cell, `r${ri}c${c}`, false)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
      {table.rows.length >= MAX_TABLE_ROWS && <p className="ap-muted">{trRich("pn.chat.ResultTable.showingTheFirstRows", { MAX_TABLE_ROWS: MAX_TABLE_ROWS })}</p>}
      <figcaption className="ap-table__bar">
        <button ref={menuBtn} type="button" className="at-msg-action ap-table__menu-btn" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(m => !m)}><ClipboardCopy size={14} /> {tr("pn.chat.ResultTable.copySaveAs")} <ChevronDown size={12} aria-hidden="true" /></button>
        <Popover open={menu} onClose={() => setMenu(false)} triggerRef={menuBtn} label={tr("pn.chat.ResultTable.copyOrSaveTheTable")} align="start" side="bottom" className="ap-pop--table">
          <button type="button" className="ap-menu-item" role="menuitem" onClick={() => { setMenu(false); void copy('csv') }}><ClipboardCopy size={14} /> {tr("pn.chat.ResultTable.copyCsv")}</button>
          <button type="button" className="ap-menu-item" role="menuitem" onClick={() => { setMenu(false); void copy('markdown') }}><ClipboardCopy size={14} /> {tr("pn.chat.ResultTable.copyMarkdown")}</button>
          <button type="button" className="ap-menu-item" role="menuitem" onClick={() => { setMenu(false); void saveText('table.csv', 'text/csv', toCsv(table.header, rows)) }}><Download size={14} /> {tr("pn.chat.ResultTable.saveCsv")}</button>
        </Popover>
      </figcaption>
    </figure>
  )
}
