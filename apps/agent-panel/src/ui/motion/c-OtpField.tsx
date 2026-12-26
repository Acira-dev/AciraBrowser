// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-C row 8: the sign-in code as six drawn cells over ONE real input (paste, autofill, backspace, the keyboard and screen readers all talk to that input; the cells are only a drawing).
// What the form submits is the input's own value, exactly as before: nothing here stores, logs or copies the code anywhere else. A code that does not fit the cells (more than six digits, other
// characters) is never cut: the plain field is shown instead.
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { tr } from '../tr'
import { cMotionAllowed, cSpring } from './c-motion'
import './c-otp.css'

export const OTP_CELLS = 6 // what the accounts side mails today (mailer_otp_length = 6, services/acira-cloud/scripts/lib/auth-config.mjs)

export function OtpField({ id, value, onChange, disabled, shake }: { id: string; value: string; onChange: (v: string) => void; disabled?: boolean; /** raised by one for each wrong answer: one small shake */ shake: number }) {
  const [focused, setFocused] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const digits = value.replace(/[\s-]/g, '')
  const fits = /^\d{0,6}$/.test(digits) && value.length <= 7 // six digits, at most one separator the person typed
  const motion = cMotionAllowed()
  const rise = motion ? cSpring('press.up') : null
  const move = motion ? cSpring('reorder.move') : null
  const style = {
    ...(rise ? { '--c-otp-rise-ms': `${rise.ms}ms`, '--c-otp-rise': rise.easing } : {}),
    ...(move ? { '--c-otp-move-ms': `${move.ms}ms`, '--c-otp-move': move.easing } : {}),
  } as CSSProperties
  const at = Math.min(OTP_CELLS - 1, fits ? digits.length : 0)
  // one shake per wrong answer, restarted from rest each time (never queued)
  const row = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (shake <= 0 || !motion || !row.current) return
    const el = row.current
    el.removeAttribute('data-shake')
    void el.offsetWidth
    el.setAttribute('data-shake', '')
    const t = setTimeout(() => el.removeAttribute('data-shake'), 420)
    return () => clearTimeout(t)
  }, [shake]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <span className="ap-otp" data-plain={fits ? undefined : ''} data-still={motion ? undefined : ''} data-focus={focused ? '' : undefined} style={style} ref={row}>
      <input ref={input} id={id} className="ap-otp__input" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 \-]*" maxLength={12} placeholder="123456" value={value} disabled={disabled} autoFocus
        aria-description={tr('pn.account.SignInForm.codeDigits', { n: OTP_CELLS })}
        onChange={e => onChange(e.target.value)}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} />
      <span className="ap-otp__cells" aria-hidden="true">
        {Array.from({ length: OTP_CELLS }, (_, i) => {
          const d = fits ? digits[i] : undefined
          return <span key={i} className="ap-otp__cell" data-filled={d ? '' : undefined} data-active={focused && i === at && !d ? '' : undefined}>{d ? <span key={d} className="ap-otp__d">{d}</span> : null}</span>
        })}
        <span className="ap-otp__caret" style={{ '--c-otp-i': at } as CSSProperties} data-hidden={!focused || !fits || digits.length >= OTP_CELLS ? '' : undefined} />
      </span>
    </span>
  )
}
