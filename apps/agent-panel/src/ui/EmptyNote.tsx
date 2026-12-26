// SPDX-License-Identifier: AGPL-3.0-only
// R101 H3 / G-9 (spec 1, board 10): ONE empty-state pattern for every empty list. An icon (20, quiet), a short title, one line, optionally one quiet button;
// centred as a unit in the list's own box (never under a fade, never one muted line 11px under a filter). A page of Settings gives its own mark from the sidebar (`glyph`); one whose mark is
// another thing's (Memory's speech bubble) gives none.
import type { ReactNode } from 'react'
import type { LucideIcon } from './icons'
import './motion/a-motion.css'

export function EmptyNote({ icon: Icon, glyph, title, line, children, className = '' }: { icon?: LucideIcon; glyph?: ReactNode; title: string; line?: string; children?: ReactNode; className?: string }) {
  return (
    <div className={`ap-emptynote ${className}`.trim()} role="status" data-testid="empty-note">
      {glyph ? <span className="ap-emptynote__ico" aria-hidden="true">{glyph}</span> : Icon && <Icon size={16} className="ap-emptynote__ico" aria-hidden="true" />}
      <b className="ap-emptynote__title">{title}</b>
      {line && <small className="ap-emptynote__line">{line}</small>}
      {children}
    </div>
  )
}
