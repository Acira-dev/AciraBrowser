// SPDX-License-Identifier: AGPL-3.0-only
// Keyboard shortcuts, as a small dialog over the panel. Esc closes it (it is help, not a task) and focus goes back to where it was.
// KBD-4: the dialog is mounted only while it is open, so focus moves INTO it and Tab cycles inside it (useSheetFocus).
import { Keyboard, X } from '@/ui/icons'
import { useEffect, useRef } from 'react'
import { appStore, useApp } from '../state/app'
import { useSheetFocus } from '../ui/useSheetFocus'
import { useHeadMenu } from '../ui/stepBack'
import { useComeAndGo } from '../ui/useComeAndGo'
import { usePresence } from '../ui/usePresence'
import { LEAVE_MS } from '../ui/topMenu'
import { shortcutGroups } from './shortcuts'


import { tr } from '../ui/tr'
export const openShortcuts = (): void => appStore.set(s => ({ ...s, shortcutsOpen: true }))
export const closeShortcuts = (): void => appStore.set(s => ({ ...s, shortcutsOpen: false }))

export function ShortcutsButton() {
  return <button type="button" className="ap-icon-btn" aria-label={tr("nativeCore.keyboardShortcuts")} title={tr("pn.shortcutsSheet.keyboardShortcutsCtrl")} onClick={openShortcuts}><Keyboard size={16} /></button>
}

export function ShortcutsSheet() {
  const open = useApp(s => s.shortcutsOpen)
  const shown = usePresence(!!open, LEAVE_MS) // review A6: it stays while it goes back into its key
  useHeadMenu('menu', !!open) // A2-22: under the open sheet the chat and its box go to nothing and are not live (the greeting and the starters showed through it), as under a menu of the top line
  return shown.mounted ? <ShortcutsDialog closing={shown.closing} /> : null
}

function ShortcutsDialog({ closing = false }: { closing?: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  useComeAndGo(root, closing) // out of the key that opened it (the keyboard button, or where the focus was for its shortcut), and back into it
  useSheetFocus(root)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      e.preventDefault()
      closeShortcuts()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  return (
    <div ref={root} className="ap-sheet ap-shortcuts" role="dialog" aria-label={tr("nativeCore.keyboardShortcuts")} tabIndex={-1} inert={closing || undefined}>
      <header className="ap-sheet__head">
        <h2>{tr("nativeCore.keyboardShortcuts")}</h2>
        <button type="button" className="ap-icon-btn" aria-label={tr("pn.shortcutsSheet.closeShortcuts")} onClick={closeShortcuts}><X size={15} /></button>
      </header>
      <div className="ap-sheet__body rs-body">{/* rs-body: the house's thin thumb, shown only while the list scrolls (ui/scrollers.ts), as in the Rules sheet */}
        {shortcutGroups().map(g => (
          <section key={g.title} aria-label={g.title} className="ap-section">
            <h3>{g.title}</h3>
            <dl className="ap-keys">
              {g.items.map(it => (
                <div key={`${it.keys}-${it.does}`}>
                  <dt><kbd>{it.keys}</kbd></dt>
                  <dd>{it.does}{it.note && <span className="ap-muted"> {it.note}</span>}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <p className="ap-muted">{tr("pn.shortcutsSheet.escClosesThisListTo")}</p>
      </div>
    </div>
  )
}
