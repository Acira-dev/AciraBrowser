// SPDX-License-Identifier: AGPL-3.0-only
// TIPS1: the tip itself: a small frosted card (the panel's own floating material) anchored to the control it explains: it sits in that control's relatively positioned wrapper, above or below it.
// One short sentence and "Got it". It never takes focus (Tab reaches "Got it" after the control it explains); Esc closes it WITHOUT stopping the event, so Esc still does what it did (it is the task's Stop).
import { useEffect, type ReactNode } from 'react'
import { tr } from '../ui/tr'
import { useTip, type TipId } from './tips'
import './tips.css'

export function Tip({ id, relevant, task, align = 'start', placement = 'top', children }: { id: TipId; relevant: boolean; task?: string; align?: 'start' | 'end'; placement?: 'top' | 'bottom'; children: ReactNode }) {
  const { open, dismiss } = useTip(id, relevant, task)
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') dismiss() } // observed only: never stopped, never prevented
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, dismiss])
  if (!open) return null
  return (
    <aside className="ap-tipcard ap-frost" role="note" aria-label={tr('pn.tips.label')} data-tip={id} data-align={align} data-placement={placement}>
      <p>{children}</p>
      <button type="button" className="ap-link-btn ap-tipcard__ok" onClick={dismiss}>{tr('pn.tips.gotIt')}</button>
    </aside>
  )
}
