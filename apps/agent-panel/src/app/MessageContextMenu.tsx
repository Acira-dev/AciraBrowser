// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState } from 'react'
import { Copy } from '@/ui/icons'
import { copierOf, copyFailed, copyPlain } from '../chat/copyMessage'
import { useMenuKeys } from '../ui/useMenuKeys'
import { usePresence } from '../ui/usePresence'
import { useOutsideDismiss } from '../ui/dismiss'
import { tr } from '../ui/tr'
import { isMac } from './shortcuts'

const modKey = (words: string, key: string): string => (isMac() ? `Cmd ${key}` : words)

/** KBD-9: a right-click on the words of a message is a small menu in the browser's menu look; a field keeps its own menu. It closes on Esc, outside click, scroll and blur, and takes focus like any menu (useMenuKeys).
 *  17 Dec (founder: none of the three rows worked, opened on his own message with nothing marked): like the browser's own page menu, "Copy" is there only when words are marked (a dead row said nothing);
 *  "Select all" marks the message; the last row copies the whole message ("Copy message" on the person's, "Copy answer" on the agent's) with the same copy as the icon under it, and a copy the clipboard refuses is said. */
export function MessageContextMenu() {
  const [at, setAt] = useState<{ x: number; y: number; node: HTMLElement; selected: string } | null>(null)
  // review A8: it grows out of the point that was pressed (its transform origin is the pointer) and shrinks back there on a way out of its own (data-closing, ui/motion/d-menu.css)
  const [open, setOpen] = useState(false)
  const shown = usePresence(open, 160)
  const ref = useRef<HTMLDivElement>(null)
  useMenuKeys(ref, open)
  useEffect(() => {
    const onCtx = (e: MouseEvent) => {
      const t = e.target
      if (!(t instanceof HTMLElement) || t.closest('textarea, input, select, [contenteditable="true"], .ap-ctxmenu')) return
      const node = t.closest<HTMLElement>('.ap-bubble')
      if (!node) return
      e.preventDefault()
      setAt({ x: e.clientX, y: e.clientY, node, selected: window.getSelection()?.toString() ?? '' })
      setOpen(true)
    }
    document.addEventListener('contextmenu', onCtx)
    return () => document.removeEventListener('contextmenu', onCtx)
  }, [])
  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close() } }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('blur', close); window.removeEventListener('resize', close) }
  }, [open])
  // B15: a mouse press outside closes it at once; a touch or a pen only when it ends as a tap; a scroll closes it only when the person made it (the thread that follows a streaming answer does not)
  useOutsideDismiss(open, ref, () => setOpen(false), { scroll: true })
  if (!shown.mounted || !at) return null
  // the copy starts inside the press (the browser lets a page write the clipboard only from one); the menu leaves, a refusal is said in a notice
  const copy = (run: () => Promise<void>) => { const done = run(); setOpen(false); done.catch(copyFailed) }
  const selectAll = () => { const r = document.createRange(); r.selectNodeContents(at.node); const sel = window.getSelection(); sel?.removeAllRanges(); sel?.addRange(r); setOpen(false) }
  const whole = copierOf(at.node)
  const mine = at.node.classList.contains('ap-bubble--user')
  const rows = 2 + (at.selected ? 1 : 0)
  const left = Math.max(8, Math.min(at.x, window.innerWidth - 208)), top = Math.max(8, Math.min(at.y, window.innerHeight - (rows * 32 + 16)))
  return (
    <div ref={ref} className="ap-ctxmenu" role="menu" aria-label={tr("error.tech.message")} data-closing={shown.closing || undefined} inert={shown.closing || undefined} style={{ left, top, transformOrigin: `${Math.round(at.x - left)}px ${Math.round(at.y - top)}px` }}>
      {at.selected && <button type="button" className="ap-menu-item" role="menuitem" onClick={() => copy(() => copyPlain(at.selected))}><span className="ap-menu-item__icon"><Copy size={16} /></span><span className="ap-menu-item__label">{tr("error.copy")}</span><kbd className="ap-menu-item__kbd">{modKey(tr("pn.app.ctrlC"), 'C')}</kbd></button>}
      <button type="button" className="ap-menu-item" role="menuitem" onClick={selectAll}><span className="ap-menu-item__icon" /><span className="ap-menu-item__label">{tr("pagemenu.selectAll")}</span><kbd className="ap-menu-item__kbd">{modKey(tr("pn.app.ctrlA"), 'A')}</kbd></button>
      <button type="button" className="ap-menu-item" role="menuitem" disabled={!whole} onClick={() => whole && copy(whole)}><span className="ap-menu-item__icon" /><span className="ap-menu-item__label">{mine ? tr("pn.app.copyMessage") : tr("pn.app.copyAnswer")}</span></button>
    </div>
  )
}
