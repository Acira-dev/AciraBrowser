// SPDX-License-Identifier: AGPL-3.0-only
// What stands where a SEALED picture would be (R101 W-REC, founder Y): a recording of a sensitive page (banking, health, a site the person listed) opens only after they prove it is them, so until then
// there is no picture, never a blurred copy of one: a calm tile (the browser's well, not black) with a lock and the word "Sensitive". The same tile everywhere a sealed frame would show:
//   thumb  64 x 40, the Recordings list (the thumbnail's own size and radius), the lock over a short word, the whole sentence in the tooltip and the accessible name
//   full   the replay's picture box before the unlock: the lock, "Sensitive", the sentence, and the Unlock button (children)
//   line   Activity / Audit detail, the approval card's history: one line, "Sensitive: unlock in Acira to view"
import type { ReactNode } from 'react'
import { Lock } from '@/ui/icons'
import { tr, useTr } from './tr'
import './sensitive.css'

export function SensitiveTile({ kind, label, children }: { kind: 'thumb' | 'full' | 'line'; label?: string; children?: ReactNode }) {
  useTr()
  if (kind === 'thumb') {
    return (
      <span className="ap-sens ap-sens--thumb" role="img" aria-label={tr('rec.locked')} title={tr('rec.locked')} data-testid="sensitive-tile">
        <Lock size={14} aria-hidden="true" />
        <span className="ap-sens__word">{tr('rec.sensitive')}</span>
      </span>
    )
  }
  if (kind === 'line') {
    return (
      <span className="ap-sens ap-sens--line" data-testid="sensitive-tile">
        <Lock size={14} aria-hidden="true" />
        <span>{tr('rec.sensitiveView')}</span>
      </span>
    )
  }
  return (
    <div className="ap-sens ap-sens--full" data-testid="sensitive-tile">
      <Lock size={20} aria-hidden="true" />
      <p className="ap-sens__title">{tr('rec.sensitive')}</p>
      <p className="ap-sens__line">{tr('rec.locked')}</p>
      {label && <p className="ap-sens__label">{label}</p>}
      {children}
    </div>
  )
}
