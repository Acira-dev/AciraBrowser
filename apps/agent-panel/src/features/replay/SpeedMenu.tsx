// SPDX-License-Identifier: AGPL-3.0-only
// The replay's playback speed as ONE compact drop-down in the transport row (R101 W-REC, founder W4: "slowed down versions ... as a drop-down rather than next to each other"). The button shows the
// current speed ("1x") with the 12px chevron; the menu is the browser's panel material with its menu rows and a trailing check on the current speed, then "Slower" and "Faster" with their keys
// (< and >), which Player's key handler also listens to. The choice is remembered per profile (speedPref.ts). Choosing a speed never runs anything: it only changes how fast the recording is shown.
import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown } from '@/ui/icons'
import { Popover } from '../../ui/Popover'
import { currentLocale, tr, useTr } from '../../ui/tr'
import { PLAYBACK_SPEEDS } from './plan'
import { stepSpeed } from './speedPref'

/** "0.25x", "1.5x", "1x": the number in the language's own digits and decimal mark, then the multiplication sign. */
export function speedLabel(speed: number): string {
  let n: string
  try { n = new Intl.NumberFormat(currentLocale() || undefined, { maximumFractionDigits: 2 }).format(speed) } catch { n = String(speed) }
  return `${n}×`
}

export function SpeedMenu({ speed, onChange, disabled = false }: { speed: number; onChange: (next: number) => void; disabled?: boolean }) {
  useTr()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  // the menu opens with the current speed focused (the Popover's own first-row focus runs first, this takes it over): the arrows walk from where the person is
  useEffect(() => {
    if (!open) return
    const id = requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(id)
  }, [open])
  const pick =(next: number | undefined) => { if (next !== undefined) onChange(next); setOpen(false) }
  const slower = stepSpeed(speed, false), faster = stepSpeed(speed, true)
  return (
    <span className="rp-speed">
      <button ref={trigger} type="button" className="rp-speed__btn" aria-haspopup="menu" aria-expanded={open} disabled={disabled} data-value={String(speed)}
        aria-label={tr('rp.speed.aria', { speed: speedLabel(speed) })} title={tr('rp.speed')} onClick={() => setOpen((v) => !v)}>
        <span className="rp-speed__value">{speedLabel(speed)}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} triggerRef={trigger} label={tr('rp.speed')} side="top" align="end" className="rp-speed__pop">
        <div ref={list} role="menu" aria-label={tr('rp.speed')}>
          {PLAYBACK_SPEEDS.map((value) => (
            <button key={value} type="button" role="menuitemradio" aria-checked={value === speed} className="ap-menu-item" onClick={() => pick(value)}>
              <span>{speedLabel(value)}</span>{value === speed && <Check size={14} aria-hidden="true" />}
            </button>
          ))}
          <div className="ap-menu-sep" role="separator" />
          <button type="button" role="menuitem" className="ap-menu-item" disabled={slower === undefined} onClick={() => pick(slower)}>
            <span>{tr('rp.speed.slower')}</span><kbd className="ap-menu-item__kbd">&lt;</kbd>
          </button>
          <button type="button" role="menuitem" className="ap-menu-item" disabled={faster === undefined} onClick={() => pick(faster)}>
            <span>{tr('rp.speed.faster')}</span><kbd className="ap-menu-item__kbd">&gt;</kbd>
          </button>
        </div>
      </Popover>
    </span>
  )
}
