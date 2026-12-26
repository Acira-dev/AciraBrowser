// SPDX-License-Identifier: AGPL-3.0-only
// The house date and time fields, never the system's own date or time box (90 §7: like MenuSelect, never a native control that looks like another app). One quiet field that shows the
// value the way the person's language writes it; typing is forgiving and is read when the field is left or Enter is pressed (what cannot be read goes back to the value); the arrow keys
// move it (a date: a day, Shift a week, Page Up/Down a month; a time: `step` minutes, Shift an hour). Values stay the machine's ('YYYY-MM-DD', 'HH:MM').
import { useCallback, useEffect, useId, useState, type InputHTMLAttributes, type KeyboardEvent } from 'react'
import { currentLocale } from './tr'
import { addDays, addMinutes, addMonths, readDate, readMinute, readTime, showDate, showMinute, showTime, turnMinute } from './dateTimeWords'
import './dateTimeField.css'

type Base = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type' | 'step'> & { label: string; className?: string; /** An emptied field is an answer too ('': no limit); its placeholder says what that means. */ clearable?: boolean
  /** RULED 25 Dec 2026 (F6): the plain sentence for what cannot be read. With it the typed text stays, the sentence shows under the field and `onBad` tells the form (Save off); without it the field goes back to its value. */
  unreadable?: string; onBad?: (bad: boolean) => void }

/** Whether any of a form's date and time fields holds something that cannot be read, and what tells it so (each field's `onBad`). */
export function useUnread(): [boolean, (bad: boolean) => void] {
  const [n, setN] = useState(0)
  return [n > 0, useCallback((bad: boolean) => setN((x) => Math.max(0, x + (bad ? 1 : -1))), [])]
}

function Field({ value, show, read, move, onChange, label, className = '', clearable = false, unreadable, onBad, ...rest }: Base & { value: string; show: (v: string) => string; read: (t: string) => string | null; move: (v: string, e: KeyboardEvent) => string | null; onChange: (v: string) => void }) {
  const [text, setText] = useState<string | null>(null) // what is being typed; null shows the value
  const [bad, setBad] = useState(false), why = useId()
  useEffect(() => { if (!bad) return; onBad?.(true); return () => onBad?.(false) }, [bad]) // eslint-disable-line react-hooks/exhaustive-deps
  const back = () => { setText(null); setBad(false) }
  const commit = () => { if (text === null) return; const v = clearable && !text.trim() ? '' : read(text); if (v === null && unreadable) { setBad(true); return } back(); if (v !== null && v !== value) onChange(v) }
  // data-own-keys: in a menu the arrows are this field's, not the menu's (useMenuKeys.ts); data-escape-back: Escape takes back what is being typed before it closes the menu (Popover.tsx)
  // RULED 25 Dec 2026 (review round, N1): the note stands here; inside the fragment below a `//` line is text of the page
  return (<>
    <input {...rest} type="text" inputMode="text" autoComplete="off" spellCheck={false} className={`ap-field ${className}`.trim()} aria-label={label} data-own-keys="" data-typing={text !== null || undefined} data-escape-back={text !== null ? '' : undefined} value={text ?? show(value)}
      {...(bad ? { 'aria-invalid': true, 'aria-describedby': why } : {})} onChange={(e) => { setText(e.target.value); setBad(false) }} onBlur={commit}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return // a date being written in Japanese or Chinese: Enter and Escape are the writing's own
        if (e.key === 'Enter') { e.preventDefault(); commit(); return }
        if (e.key === 'Escape' && text !== null) { e.preventDefault(); e.stopPropagation(); back(); return }
        const next = move(text !== null ? read(text) ?? value : value, e)
        if (next) { e.preventDefault(); back(); onChange(next) }
      }} />
    {bad && <p id={why} className="ap-schedsheet__problem" role="alert">{unreadable}</p>}
  </>)
}

/** A date ('YYYY-MM-DD'): "Thu, Dec 31, 2026"; the arrows move it a day (Shift: a week; Page Up/Down: a month), an empty one to today. `past`: a date typed without a year is the last one, not the next (an export). */
export function DateField({ value, onChange, past = false, ...rest }: Base & { value: string; onChange: (iso: string) => void; past?: boolean }) {
  const locale = currentLocale()
  return <Field {...rest} value={value} onChange={onChange} show={(v) => showDate(v, locale)} read={(t) => readDate(t, locale, undefined, past)}
    move={(v, e) => !v && /^(Arrow(Up|Down)|Page(Up|Down))$/.test(e.key) ? addDays('', 0) : e.key === 'ArrowUp' || e.key === 'ArrowDown' ? addDays(v, (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 7 : 1)) : e.key === 'PageUp' || e.key === 'PageDown' ? addMonths(v, e.key === 'PageUp' ? 1 : -1) : null} />
}

/** A time ('HH:MM'): "8:00 AM" or "08:00", as the language writes it; the arrows move it `step` minutes (Shift: an hour). */
export function TimeField({ value, onChange, step = 5, ...rest }: Base & { value: string; onChange: (hhmm: string) => void; step?: number }) {
  const locale = currentLocale()
  return <Field {...rest} value={value} onChange={onChange} show={(v) => showTime(v, locale)} read={(t) => readTime(t, locale)}
    move={(v, e) => e.key === 'ArrowUp' || e.key === 'ArrowDown' ? addMinutes(v, (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 60 : step)) : null} />
}

/** The minute of a time that comes back every few hours ("5"): the value stays 'HH:MM' and keeps its hour, only the minute is shown and changed; the arrows move it `step` minutes, around the hour. */
export function MinuteField({ value, onChange, step = 5, ...rest }: Base & { value: string; onChange: (hhmm: string) => void; step?: number }) {
  const locale = currentLocale()
  return <Field {...rest} value={value} onChange={onChange} show={(v) => showMinute(v, locale)} read={(t) => readMinute(t, value)}
    move={(v, e) => e.key === 'ArrowUp' || e.key === 'ArrowDown' ? turnMinute(v, (e.key === 'ArrowUp' ? 1 : -1) * step) : null} />
}
