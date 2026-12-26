// SPDX-License-Identifier: AGPL-3.0-only
// A choice that is a menu button, never a native <select> (90 §7, DS §12.3): the value with a 12px chevron; the menu is the
// browser's panel material with menu rows and a trailing check on the current one. The button's name says the label and the
// value ("How long: 30 minutes"); `data-value` carries the raw value. MenuField below is the same menu under a text field, filtered by what is typed.
import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type KeyboardEvent } from 'react'
import { Check, ChevronDown } from './icons'
import { Popover } from './Popover'

export interface MenuSelectOption<T extends string | number> { value: T; label: string }

export function MenuSelect<T extends string | number>({ value, options, onChange, label, disabled = false, className = '', align = 'end', fit = false }: {
  value: T
  options: ReadonlyArray<MenuSelectOption<T>>
  onChange: (value: T) => void
  label: string
  disabled?: boolean
  className?: string
  /** which edge of the button the menu starts at (a field in a form: its left edge) */
  align?: 'start' | 'end'
  /** the menu as wide as its button (a field in a form) */
  fit?: boolean
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const current = options.find(o => o.value === value)
  return (
    <span className={`ap-chip-wrap ap-menusel ${className}`.trim()}>
      <button ref={trigger} type="button" className="ap-menusel__btn" aria-haspopup="listbox" aria-expanded={open} aria-label={`${label}: ${current?.label ?? ''}`} data-value={String(value)} disabled={disabled} onClick={() => setOpen(o => !o)}>
        <span className="ap-menusel__value">{current?.label ?? ''}</span>
        <ChevronDown size={12} />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} triggerRef={trigger} anchorRef={fit ? trigger : undefined} fitAnchor={fit} label={label} side="bottom" align={align} className="ap-menusel__pop">
        <div role="listbox" aria-label={label}>
          {options.map(o => (
            <button key={String(o.value)} type="button" role="option" aria-selected={o.value === value} className="ap-menu-item" onClick={() => { onChange(o.value); setOpen(false) }}>
              <span>{o.label}</span>{o.value === value && <Check size={14} />}
            </button>
          ))}
        </div>
      </Popover>
    </span>
  )
}

/** What of `options` goes with the typed text: those that begin with it, then those that hold it; a web address counts by its site ("https://www.shop.example/x" finds shop.example). */
export function typedMatches(options: readonly string[], text: string, most = 8): string[] {
  const t = text.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/?#].*$/, '')
  const at = (o: string): number => o.toLowerCase().indexOf(t)
  return [...options.filter((o) => at(o) === 0), ...options.filter((o) => at(o) > 0)].slice(0, most)
}

/**
 * The typed filter: a text field with the same menu under it, never the system's <datalist>. Anything may be typed; the menu only offers. It opens with a press in the field, with typing or
 * with the arrows; Up and Down walk it while the text stays in the field, Enter takes the row that is on (with none on, Enter is the form's), Escape and Tab close it and keep the text.
 */
export function MenuField({ value, options, onChange, label, className = '', ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & {
  value: string
  options: readonly string[]
  onChange: (value: string) => void
  label: string
}) {
  const id = useId()
  const [asked, setAsked] = useState(false)
  const [on, setOn] = useState(-1)
  const field = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const rows = typedMatches(options, value)
  const open = asked && rows.length > 0 && !(rows.length === 1 && rows[0] === value.trim().toLowerCase()) // nothing left to offer: the field says it already
  const close = () => { setAsked(false); setOn(-1) }
  const take = (v: string) => { onChange(v); close() }
  useEffect(() => { if (open && on >= 0) list.current?.children[on]?.scrollIntoView?.({ block: 'nearest' }) }, [open, on])
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (rows.length === 0) return
      e.preventDefault()
      const step = e.key === 'ArrowDown' ? 1 : -1
      if (!open) { setAsked(true); setOn(step > 0 ? 0 : rows.length - 1) } else setOn(on < 0 ? (step > 0 ? 0 : rows.length - 1) : (on + step + rows.length) % rows.length)
    } else if (e.key === 'Enter' && open && rows[on] !== undefined) { e.preventDefault(); take(rows[on]) } else if (e.key === 'Enter') close()
  }
  return (
    <>
      <input {...rest} ref={field} type="text" role="combobox" autoComplete="off" autoCapitalize="none" spellCheck={false} className={className} aria-label={label} aria-autocomplete="list" aria-expanded={open} aria-controls={open ? id : undefined}
        aria-activedescendant={open && on >= 0 ? `${id}-${on}` : undefined} value={value} onChange={(e) => { onChange(e.target.value); setAsked(true); setOn(-1) }} onClick={() => setAsked(true)} onBlur={close} onKeyDown={onKey} />
      <Popover open={open} onClose={close} triggerRef={field} anchorRef={field} fitAnchor keepFocus label={label} side="bottom" align="start" className="ap-menusel__pop">
        <div ref={list} id={id} role="listbox" aria-label={label} onMouseDown={(e) => e.preventDefault() /* the field keeps the focus and what is typed */}>
          {rows.map((o, i) => (
            <button key={o} id={`${id}-${i}`} type="button" role="option" tabIndex={-1} aria-selected={i === on} className="ap-menu-item" onClick={() => take(o)}><span>{o}</span></button>
          ))}
        </div>
      </Popover>
    </>
  )
}
