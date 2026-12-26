// SPDX-License-Identifier: AGPL-3.0-only
// ACCT-ID PHASE 1: the account chip in the header (side panel and full page). Signed in: the person's picture (or their initial on a browser-token colour) and first name; one click opens a small
// frosted menu on the top line's glass: name, e-mail (as shown today), the plan and credits line, what is left with See plans, Plan and usage, and Sign out. Signed out: the chip is the "Sign in" entry. Per browser profile, as the account itself.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { profileColorFor } from '@browser/runtime/profileColors'
import { useMenuKeys } from '../../ui/useMenuKeys'
import { LEAVE_MS, growFrom, placeTop, shrinkInto } from '../../ui/topMenu'
import { useHeadMenu } from '../../ui/stepBack'
import { usePresence } from '../../ui/usePresence'
import { useOutsideDismiss } from '../../ui/dismiss'
import { tr } from '../../ui/tr'
import { LogOut, KeyRound, Settings } from '@/ui/icons'
import { useCurrentAiLimit } from '../model/useCurrentAiLimit'
import { signOutEverywhere } from './actions'
import { isFreeLike, planCardView, planStateOf } from './billing'
import { AccountRing, accountRing } from './AccountRing'
import { tasksLeft } from './PlansPage'
import { openSettings } from '../../state/app'
import { Key } from '../../../../../src/features/agent-ui/Parts'
import { creditsView, formatCount, formatDayLocal, shownEmail } from './model'
import { accountGateStore, useGateSnapshot, useSignInFirst } from './gate'
import { useStore } from '../../state/store'
import { Tip } from '../../tips/Tip'
import { dismissTip } from '../../tips/tips'
import './account.css'

const IMAGE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/

/** The first word of a name, or the e-mail's visible start; never more than 18 characters (the chip never grows past its row). */
export function chipLabel(name: string | undefined, emailMasked: string | undefined): string {
  const first = (name ?? '').trim().split(/\s+/)[0] ?? ''
  const text = first || (emailMasked ?? '').split('@')[0].replace(/\*+/g, '') || ''
  const chars = [...text]
  return chars.length > 18 ? `${chars.slice(0, 17).join('')}…` : text
}
export const chipInitial = (name: string | undefined, emailMasked: string | undefined): string => ([...(name ?? '').trim()][0] ?? [...(emailMasked ?? '')][0] ?? '?').toLocaleUpperCase()

export function Avatar({ name, emailMasked, picture, size = 20 }: { name?: string; emailMasked?: string; picture?: string; size?: number }) {
  const fill = profileColorFor(name || emailMasked || 'Acira')
  const style = { width: size, height: size, fontSize: Math.round(size * 0.55) }
  if (picture && IMAGE.test(picture)) return <img className="ap-acc-avatar" src={picture} alt="" draggable={false} style={style} />
  return <span className="ap-acc-avatar" aria-hidden="true" style={{ ...style, background: fill }}>{chipInitial(name, emailMasked)}</span>
}

export function AccountChip({ onSignIn, onSettings }: { /** open the sign-in step (Settings > Plan today) */ onSignIn: () => void; /** open Settings at the plan ("Plan and usage") */ onSettings: () => void }) {
  const snapshot = useGateSnapshot()
  const returned = useStore(accountGateStore, s => s.returned ?? 0) // LIM1 E: a real refund is told beside the number
  const signedOut = useSignInFirst()
  const aiLimit = useCurrentAiLimit() // LIMUI1
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLSpanElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  // ACCT-ID6 row 35: opened with the pointer, the menu itself takes focus (no ring on a row nobody chose); opened with the keyboard, the first row does (useMenuKeys)
  // DSNB8 P6: how the person pressed the chip is read from what they did just before (a press, or a key), not from the click's detail, which is 0 for a touch, a screen reader or a script: those never get a ring on a row nobody chose
  const pointerOpen = useRef(false)
  const how = useRef<'pointer' | 'key' | ''>('')
  useEffect(() => { if (open && pointerOpen.current) menu.current?.focus({ preventScroll: true }) }, [open])
  const account = snapshot?.account
  const signedIn = account?.signedIn === true
  useMenuKeys(menu, open, trigger)
  useHeadMenu('menu', open)
  // review D27: since 21 Dec the menu had no plate and no place (86c8bcd2ad moved the header's More menu to the top line's glass, not this one). It is one of the top line's menus again:
  // under its chip, on their glass, growing out of the chip and going back into it (ui/topMenu.ts), as the header's More menu and the Chats list do.
  const shown = usePresence(open, LEAVE_MS)
  useLayoutEffect(() => { if (open) { placeTop(menu.current, trigger.current); growFrom(menu.current, trigger.current) } else if (shown.closing) shrinkInto(menu.current, trigger.current) }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); setOpen(false) } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])
  useOutsideDismiss(open, root, () => setOpen(false)) // as the other menus: a mouse at its press, a finger or a pen at its tap
  useEffect(() => { if (!signedIn) setOpen(false) }, [signedIn])
  if (!snapshot) return null
  if (!signedIn) {
    if (!signedOut) return null // an account service that is not configured on this build: no account, no chip
    return <button type="button" className="ap-hbtn ap-acc-chip-btn" data-testid="account-chip-signin" onClick={onSignIn}><KeyRound size={14} /><span>{tr('websiteauthdialog.signIn')}</span></button>
  }
  const mail = shownEmail(account) // MAIL1: the person's own full address when the device has it
  const label = chipLabel(account?.name, mail)
  const credits = creditsView(snapshot)
  const plan = planCardView(snapshot)
  const left = tasksLeft(snapshot)
  const ring = left ? accountRing(snapshot) : null
  // one line on hover (the panel's own tooltip); a click opens the pop-up, which says it itself
  const tip = !ring || !left || open ? undefined : left.end ? tr('pn.plans.ring.tip', { n: left.left, limit: formatCount(left.limit), date: formatDayLocal(left.end) }) : tr('pn.plans.ring.left', { n: left.left })
  const signOut = () => { setOpen(false); void signOutEverywhere() }
  return (
    <span ref={root} className="ap-chip-wrap ap-hmore ap-acc-chip">
      <button ref={trigger} type="button" className="ap-hbtn ap-acc-chip-btn" data-testid="account-chip" data-tip="" title={tip} aria-haspopup="menu" aria-expanded={open} aria-label={account?.name || mail ? `${tr('pn.account.chip.menu')}: ${account?.name || mail}` : tr('pn.account.chip.menu')} onPointerDown={() => { how.current = 'pointer' }} onKeyDown={() => { how.current = 'key' }} onClick={() => { dismissTip('credits'); pointerOpen.current = how.current !== 'key'; how.current = ''; setOpen(o => !o) }}>
        <AccountRing ring={ring}><Avatar name={account?.name} emailMasked={mail} picture={account?.picture} /></AccountRing>
      </button>
      {/* TIPS1: the first time the credits are not empty, the chip (and the menu with the credits line) is pointed out once */}
      <Tip id="credits" relevant={(snapshot.guardCredits?.used ?? 0) > 0 && !open} align="end" placement="bottom">{tr('pn.tips.credits')}</Tip>
      <div ref={menu} tabIndex={-1} className="au-top ap-hmore__menu ap-acc-chip__menu" data-open={shown.mounted || undefined} inert={shown.closing || undefined} role="menu" aria-label={tr('pn.account.chip.menu')} data-testid="account-chip-menu"><div className="au-top__in">
        {ring && left ? <>
          {/* the usage ring's own words: one count of tasks only (a second one, rounded from credits by itself, could differ by one) */}
          <div className="ap-acc-chip__who ap-acc-chip__month">
            <AccountRing ring={ring} pop leaving={shown.closing}><Avatar name={account?.name} emailMasked={mail} picture={account?.picture} size={42} /></AccountRing>
            <span className="ap-acc-chip__lines">
              <strong data-testid="chip-left">{tr('pn.plans.ring.left', { n: left.left })}</strong>
              <span>{tr('pn.plans.ring.of', { limit: formatCount(left.limit) })}</span>
              {left.end && <span>{tr('pn.plans.top.back', { limit: formatCount(left.limit), date: formatDayLocal(left.end) }).replace(/[.。।]$/, '')}</span>}
            </span>
          </div>
          <div className="ap-acc-chip__credits">
            {credits && credits.held > 0 && <span className="ap-muted" data-testid="chip-held">{tr('pn.plans.ring.held', { n: Math.max(1, Math.round(credits.held / (snapshot.guardCredits?.factor || credits.held))) })}</span>}
            {credits && credits.owed > 0 && <span className="ap-muted" data-testid="chip-credits-owed">{tr('pn.credits.owed', { n: formatCount(credits.owed) })}</span>}
            {returned > 0 && <span className="ap-muted" data-testid="chip-credits-returned">{tr('pn.credits.returned', { n: formatCount(returned) })}</span>}
            {account?.name && <span data-testid="chip-name">{account.name}</span>}
            <span className="ap-muted" data-testid="chip-email" title={mail}>{[plan.name, mail].filter(Boolean).join(' · ')}</span>
          </div>
        </> : <>
          <div className="ap-acc-chip__who">
            <Avatar name={account?.name} emailMasked={mail} picture={account?.picture} size={32} />
            <span className="ap-acc-chip__lines">
              {account?.name && <strong>{account.name}</strong>}
              {mail && <span className="ap-muted" data-testid="chip-email" title={mail}>{mail}</span>}
            </span>
          </div>
          {plan.tone !== 'bad' && credits && <div className="ap-acc-chip__credits"><span className="ap-muted" data-testid="chip-credits">{tr('pn.pay.menu.credits', { plan: plan.name, used: formatCount(credits.used), limit: formatCount(credits.limit) })}</span></div>}
        </>}
        {plan.tone === 'bad' && <div className="ap-acc-chip__credits"><span className="ap-acc-state" data-tone="bad" data-testid="chip-payment-failed">{tr('pn.pay.menu.failed', { plan: plan.name })}</span>{plan.sentence && <span className="ap-muted" data-testid="chip-payment-sentence">{plan.sentence}</span>}</div>}
        {plan.tone !== 'bad' && <div className="ap-acc-chip__plans"><Key className="ap-acc-key" role="menuitem" kind={isFreeLike(planStateOf(snapshot)) ? 'main' : 'quiet'} data-testid="chip-see-plans" onClick={() => { setOpen(false); openSettings('plans') }}>{tr('pn.gate.seePlans')}</Key></div>}
        {/* LIMUI1: the AI's own limit, one muted line under the credits line (nothing when this AI reports none) */}
        {aiLimit.text && <div className="ap-acc-chip__credits"><span className="ap-muted" data-testid="chip-ai-limit">{tr('ulim.note.ai', { name: aiLimit.name, text: aiLimit.text })}</span></div>}
        <div className="ap-menu-sep" role="separator" />
        <button type="button" className="ap-menu-item" role="menuitem" aria-label={tr('pn.pay.menu.row')} data-testid="chip-plan" onClick={() => { setOpen(false); onSettings() }}><span className="ap-menu-item__icon"><Settings size={16} /></span><span className="ap-menu-item__label">{tr('pn.pay.menu.row')}</span></button>
        <button type="button" className="ap-menu-item" role="menuitem" aria-label={tr('pn.account.PlanSection.signOut')} data-testid="chip-signout" onClick={signOut}><span className="ap-menu-item__icon"><LogOut size={16} /></span><span className="ap-menu-item__label">{tr('pn.account.PlanSection.signOut')}</span></button>
      </div></div>
    </span>
  )
}
