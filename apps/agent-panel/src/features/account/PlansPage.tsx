// SPDX-License-Identifier: AGPL-3.0-only
// Settings › Your AI › Plans (PLANS, 24 Dec 2026; the team's OK with eight changes): where a person sees what a plan gives and chooses one.
// The work first: each card shows the agent at work (its own dot-matrix sign, each card's own pattern, an example task under it changing now and then); the price
// with real size and its renewal beside it; one true number for the difference; one plan recommended; cancelling beside billing. Only what a plan really limits
// is said (tasks a month, schedules, computers: pinned to the server's plan settings by plansTruth.test.ts); never tasks or helpers at once. Every number is what the server said (serverFacts.ts): a fact it did not give is not drawn; prices and names are not ours to change. Nothing says or suggests that
// Acira has an AI of its own: the plan gives YOUR agent more room, with the AI the person already has.
import { Key } from '../../../../../src/features/agent-ui/Parts'
import { DotMatrix } from '../../../../../src/components/DotMatrix'
import { PLAN_SIGNS } from '../../../../../src/components/planSigns'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { moves, pace } from '@browser/features/agent-ui/motion'
import { openLink } from '../../chat/markdown'
import { closeSettings, openSettings } from '../../state/app'
import { useStore } from '../../state/store'
import { runsStore, isWaitingOnUser } from '../../state/runs'
import { ConsentBox } from './legal'
import { cardNeedsUpdate, failedPaymentText, isFreeLike, pauseShown, planNameOf, planStateOf, renewalOf, endOf, rowKeyOf, startRefusedText, priceOf, type BuyablePlan, type PlanState } from './billing'
import { accountRing } from './AccountRing'
import { cardPrice, insiderTasks, serverFacts } from './serverFacts'
import { buyerChanged, buyerWarning, useBuyer, type Buyer } from './buyer'
import { PLAN_NAME, formatCount, formatDayLocal, needsConsent, shownEmail, type AccountSnapshot } from './model'
import { useAccount, type UseAccount } from './useAccount'
import { tr, trRich } from '../../ui/tr'
import './account.css'

type CardId = 'free' | BuyablePlan
const ENTERPRISE = 'Enterprise' // a plan's name, like Free, Plus and Pro (PLAN_NAME): the same in every language
/** The plan a payment page was opened for from this page: when the account comes back on it, the page says so (the page may have been left and opened again meanwhile). */
let expecting: BuyablePlan | null = null
export const resetPlansForTests = (): void => { expecting = null }
const CARDS: CardId[] = ['free', 'plus', 'pro']
const WORK = ['pn.plans.work.flights', 'pn.plans.work.price', 'pn.plans.work.news', 'pn.plans.work.table', 'pn.plans.work.inbox', 'pn.plans.work.gift'] as const
const reduced = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** Tasks left this month and the month's tasks, from the server's own allowance (credits / credits of one ordinary task), or its task count on an older server. */
export function tasksLeft(s: AccountSnapshot): { left: number; limit: number; end?: number } | null {
  const c = s.guardCredits
  if (c && c.factor > 0) return { left: Math.max(0, Math.floor(c.left / c.factor)), limit: Math.max(1, Math.floor(c.limit / c.factor)), end: c.periodEnd || undefined }
  const t = s.tasks
  if (t && t.limit > 0) return { left: t.remaining, limit: t.limit, end: t.periodEnd || undefined }
  return null
}

/** The page's own motion rule: still under Reduce motion, and while it is not on screen (a hidden window, scrolled away). */
function useInView<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const at = useRef<T>(null)
  const [seen, setSeen] = useState(true)
  useEffect(() => {
    const el = at.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(list => setSeen(list.some(e => e.isIntersecting)), { threshold: 0.05 })
    io.observe(el)
    const vis = () => setSeen(s => (document.visibilityState === 'visible' ? s : false))
    document.addEventListener('visibilitychange', vis)
    return () => { io.disconnect(); document.removeEventListener('visibilitychange', vis) }
  }, [])
  return [at, seen]
}

/** The agent at work: its sign, each card with its own pattern and starting point, and the task it is on, changing now and then (quiet and slow: every 7 to 9 s, each card on its own beat).
 *  One sign on every card: what a plan changes is how much of this work there is in a month, how many schedules and computers (the numbers below), never how many tasks run at once. */
function Work({ index, live }: { index: number; live: boolean }) {
  const [n, setN] = useState(index * 2)
  useEffect(() => {
    if (!live) return
    const t = window.setInterval(() => setN(v => v + 1), 7000 + index * 900)
    return () => window.clearInterval(t)
  }, [live, index])
  const words = tr(WORK[n % WORK.length]!)
  return (
    <span className="ap-plan-work" aria-hidden="true">
      <span className="ap-plan-helper">
        <DotMatrix shape={PLAN_SIGNS[index % PLAN_SIGNS.length]} size={30} dot={0.86} reducedMotion={!live} label="" />
        <span className="ap-plan-helper__task" key={words}>{words}</span>
      </span>
    </span>
  )
}

/** The top of the page: where the person stands now, in the words of the state they are in. The bar fills as the month's tasks are used, with the ring's own number and colours (AccountRing.tsx); the words say what is left. */
function Standing({ account }: { account: UseAccount }) {
  const s = account.snapshot
  const state = planStateOf(s)
  const left = tasksLeft(s), ring = accountRing(s)
  const day = (ms?: number) => (ms ? formatDayLocal(ms) : '')
  const meter = left ? <span className="ap-plan-meter" data-tone={ring?.tone}><span style={{ width: `${ring?.percent ?? 0}%` }} /></span> : null
  const billing = s.billing?.canManageBilling === true && s.reachable // a key that needs our server is off while it cannot be reached (the plan card says why)
  const keys = (extra?: ReactNode) => (
    <span className="ap-plan-top__keys">
      {extra}
      {billing && <Key className="ap-acc-key" busy={account.busy === 'portal'} onClick={() => { if (account.busy !== 'portal') void account.manageBilling() }}>{tr('pn.account.PlanSection.manageBilling')}</Key>}
      {billing && state !== 'cancel' && <Key className="ap-acc-key ap-plan-quiet" onClick={() => { if (account.busy !== 'portal') void account.manageBilling() }}>{tr('pn.plans.cancel')}</Key>}
    </span>
  )
  const mail = s.account.signedIn ? shownEmail(s.account) : undefined
  const who = mail ? <span className="ap-plan-top__who" data-testid="plans-account">{mail}</span> : null // whose plan this page shows: the account a purchase here is for (buyer.ts)
  let title = '', line = '', side: ReactNode = null, tone: 'warn' | undefined
  if (!s.account.signedIn) {
    title = tr('pn.plans.top.outTitle'); line = tr('pn.plans.top.outSub')
  } else if (state === 'grace' || state === 'grace_over') {
    title = tr('pn.plans.top.failed'); line = failedPaymentText(s, 'card') ?? ''; tone = 'warn'
    side = billing ? <span className="ap-plan-top__keys"><Key className="ap-acc-key" kind="main" busy={account.busy === 'portal'} onClick={() => void account.manageBilling('update_card')}>{tr('pn.pay.updateCard')}</Key></span> : null
  } else if (state === 'cancel') {
    const plan = planNameOf(s.account.plan)
    title = endOf(s) ? tr('pn.plans.top.ends', { plan, date: day(endOf(s)) }) : tr('pn.pay.toast.endsNoDate', { plan })
    line = tr('pn.plans.top.endsSub')
    side = billing ? keys() : null // PAY9: keeping it is done in billing (our words name no button of theirs)
  } else if (isFreeLike(state)) {
    const low = left && left.left <= Math.max(2, Math.ceil(left.limit * 0.1))
    if (state === 'insider') { title = tr('pn.plans.top.insider'); line = left ? tr('pn.plans.top.insiderSub', { limit: formatCount(left.limit), left: formatCount(left.left), date: day(left.end) }) : '' }
    else if (low && left) { title = tr('pn.plans.top.low', { n: left.left }); line = tr('pn.plans.top.lowSub', { date: day(left.end) }); tone = 'warn' }
    else { title = tr('pn.plans.top.free'); line = left ? `${tr('pn.plans.top.left', { left: formatCount(left.left), limit: formatCount(left.limit) })} ${left.end ? tr('pn.plans.top.back', { limit: formatCount(left.limit), date: day(left.end) }) : ''}`.trim() : '' }
  } else {
    const price = priceOf(s)
    title = tr('pn.plans.top.plan', { plan: planNameOf(s.account.plan) })
    if (cardNeedsUpdate(s)) { line = tr('pn.pay.cardNeedsUpdate'); tone = 'warn'; side = billing ? <span className="ap-plan-top__keys"><Key className="ap-acc-key" kind="main" busy={account.busy === 'portal'} onClick={() => void account.manageBilling('update_card')}>{tr('pn.pay.updateCard')}</Key></span> : null // the one thing to do, as on the plan card
      return <section className="ap-plan-top" data-tone={tone} data-testid="plans-standing" aria-label={title}><span className="ap-plan-top__words"><strong>{title}</strong>{who}<span>{line}</span></span>{side}</section> }
    const renew = renewalOf(s)
    line = [left ? tr('pn.plans.top.left', { left: formatCount(left.left), limit: formatCount(left.limit) }) : '', renew ? (price ? tr('pn.pay.renewsFor', { date: day(renew), price }) : tr('pn.pay.renews', { date: day(renew) })) : ''].filter(Boolean).join(' ')
    side = keys()
  }
  return (
    <section className="ap-plan-top" data-tone={tone} data-testid="plans-standing" aria-label={title}>
      <span className="ap-plan-top__words"><strong>{title}</strong>{who}{line && <span>{line}</span>}</span>
      {side}
      {s.account.signedIn && state !== 'grace' && state !== 'grace_over' && meter}
    </section>
  )
}

/** Right after paying: the plan comes to the person (one soft light passes over it once, none under Reduce motion), what just opened, and back to the chat. */
function Welcome({ account, plan, onDone }: { account: UseAccount; plan: BuyablePlan; onDone: () => void }) {
  const s = account.snapshot
  const f = serverFacts(plan, s, account.info) // only what the server said: a tile without its number is not drawn
  const waiting = useStore(runsStore, r => r.order.some(id => isWaitingOnUser(r.runs[id]!)))
  const renew = renewalOf(s)
  const price = priceOf(s) // the server's own amount; it leaves it out when a discount or tax changes what is charged, and then no amount is said here
  return (
    <section className="ap-plan-welcome" data-testid="plans-welcome" aria-live="polite">
      {!reduced() && <i className="ap-plan-welcome__light" aria-hidden="true" />}
      <span className="ap-plan-welcome__head">
        <span className="ap-plan-welcome__sign"><DotMatrix preset="check" size={26} label="" /></span>
        <span><strong>{tr('pn.plans.welcome.title', { plan: PLAN_NAME[plan] })}</strong>{f.tasks !== undefined && <span>{tr('pn.plans.welcome.sub', { n: formatCount(f.tasks) })}</span>}</span>
      </span>
      <span className="ap-plan-welcome__now">
        {f.tasks !== undefined && <span><strong>{tr('pn.plans.welcome.tasks', { n: formatCount(f.tasks) })}</strong>{tr('pn.plans.welcome.tasksLine')}</span>}
        {f.schedules === null && <span><strong>{tr('pn.plans.welcome.schedules')}</strong>{tr('pn.plans.welcome.schedulesLine')}</span>}
        {f.devices !== undefined && <span><strong>{tr('pn.plans.fact.computers', { n: f.devices })}</strong>{tr('pn.plans.welcome.computersLine')}</span>}
      </span>
      <span className="ap-plan-welcome__foot">
        <span>{price ? (renew ? tr('pn.plans.welcome.renews', { date: formatDayLocal(renew), price }) : tr('pn.pay.terms', { price })) : renew ? tr('pn.pay.renews', { date: formatDayLocal(renew) }) : tr('pn.plans.card.renew')}</span>
        <Key className="ap-acc-key" kind="main" onClick={() => { onDone(); closeSettings() }}>{waiting ? tr('pn.plans.welcome.back') : tr('pn.plans.welcome.done')}</Key>
      </span>
    </section>
  )
}

/** New purchases are paused (PAY12, the server says so): the cards whose key would buy or switch. The key stays in its place and rests; one line over the cards says why. */
export const restingCards = (s: AccountSnapshot): CardId[] =>
  s.account.signedIn && pauseShown(s) && s.account.plan !== 'team' ? CARDS.filter(id => id !== 'free' && id !== s.account.plan) : []

/** The buy step, opened in place in the card that was pressed (today's flow and sentences): it folds open and folds back on Cancel, the opening played back. It opens from the height of the key that was pressed and closes to it:
 *  leaving, it lies over that key's place while the key comes back under it, so the cards are as high in the first frame as in the last one before. (The key used to stand above the step at once, and all three cards jumped by its height.) */
const STEP = { duration: 240, easing: 'cubic-bezier(.2,0,0,1)' }
function BuyStep({ open, children }: { open: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(open)
  useLayoutEffect(() => {
    const el = box.current
    if (open) setShown(true)
    // pressed again in the middle of it: it goes on from where it is, and what was running ends (a step opened again while it closed kept the closed height)
    const running = el?.getAnimations?.() ?? []
    const at = el && running.length ? { h: el.getBoundingClientRect().height, seen: Number(getComputedStyle(el).opacity) } : null
    for (const a of running) a.cancel()
    if (!el || !moves()) { if (!open) setShown(false); return }
    const time = { ...STEP, duration: STEP.duration * pace() }, whole = el.scrollHeight
    if (open) {
      const key = el.querySelector<HTMLElement>('.ap-plan-go')?.offsetHeight ?? 0
      el.animate([{ height: `${at?.h ?? key}px`, opacity: at?.seen ?? 0 }, { height: `${whole}px`, opacity: 1 }], time)
      return
    }
    const back = [...(el.parentElement?.children ?? [])]; back.length = Math.max(0, back.indexOf(el)) // what stands in the foot again: the key, and whom it is for
    const top = back[0]?.getBoundingClientRect().top ?? 0, up = back.length ? el.getBoundingClientRect().top - top : 0, rest = back.length ? back[back.length - 1]!.getBoundingClientRect().bottom - top : 0
    const over = { marginTop: `${-up}px` }
    const a = el.animate([{ ...over, height: `${at?.h ?? whole}px`, opacity: at?.seen ?? 1 }, { opacity: 0, offset: .5 }, { ...over, height: `${rest}px`, opacity: 0 }], { ...time, fill: 'forwards' })
    a.onfinish = () => setShown(false)
    for (const n of back) n.animate([{ opacity: 0 }, { opacity: 0, offset: .5 }, { opacity: 1 }], time) // its words come when the step's have gone: two texts never lie on each other
  }, [open])
  if (!open && !shown) return null
  return <div ref={box} className="ap-plan-buy" data-testid="buy-step" inert={!open}>{children}</div>
}

function PlanCards({ account, live }: { account: UseAccount; live: boolean }) {
  const s = account.snapshot
  const legal = account.info.legal
  const trial = s.billing?.trial
  const [open, setOpen] = useState<BuyablePlan | null>(null)
  const [agree, setAgree] = useState(false)
  const [pressed, setPressed] = useState<BuyablePlan | null>(null)
  const refused = account.errorFor === 'upgrade' && account.error !== null
  const consentRefused = refused && account.errorCode?.toLowerCase() === 'consent_required'
  const consentNeeded = needsConsent(legal) && (Boolean(s.legal && !s.legal.upToDate) || consentRefused)
  const off = !s.reachable
  const waiting = account.waitingForCheckout
  const resting = restingCards(s)
  const paused = resting.length > 0
  const locked = off || waiting || paused
  const why = useId()
  const opening = account.busy === 'upgrade'
  const signedIn = s.account.signedIn
  const state = planStateOf(s)
  useEffect(() => { if (waiting || paused) setOpen(null) }, [waiting, paused]) // a step that is open when the pause comes folds back: nothing in it can be pressed any more
  // the step takes the focus on its main key (or the box to tick); Cancel gives it back to the key that opened it
  const cards = useRef<HTMLDivElement>(null)
  const warned = useRef(false) // a step that says "this would be a second plan" gives the focus to Cancel: Enter held down must not go on past the sentence
  const [backTo, setBackTo] = useState<BuyablePlan | null>(null)
  useEffect(() => { if (open) { const at = cards.current?.querySelector<HTMLElement>(`[data-plan="${open}"] .ap-plan-buy`); (at?.querySelector<HTMLElement>('input[type="checkbox"]') ?? at?.querySelector<HTMLElement>(warned.current ? '.ap-plan-quiet' : '[data-main]'))?.focus() } }, [open])
  useEffect(() => { if (backTo) { cards.current?.querySelector<HTMLElement>(`[data-plan="${backTo}"] .ap-plan-go`)?.focus(); setBackTo(null) } }, [backTo])
  useEffect(() => { if (consentRefused && pressed) setOpen(pressed) }, [consentRefused, pressed])
  // whom the purchase is for, and whether this profile's other account pays already: shown on the page, and asked again at the press (buyer.ts)
  const mail = signedIn ? shownEmail(s.account) : undefined
  const [buyer, readBuyer] = useBuyer(signedIn, s.account.userId)
  const warning = buyerWarning(buyer)
  warned.current = warning !== null
  const [checking, setChecking] = useState(false)
  const [stopped, setStopped] = useState<string | null>(null)
  const here = useRef(true)
  useEffect(() => { here.current = true; return () => { here.current = false } }, [])
  const go = async (id: BuyablePlan) => {
    if (opening || checking || locked) return
    const read = open === id ? warning?.key : undefined // what stood in the open step when it was pressed
    setPressed(id); setStopped(null); setChecking(true)
    let now: Buyer | null
    try { now = await readBuyer() } catch { if (here.current) { setChecking(false); setStopped(startRefusedText(null)) } return } // main does not answer: nothing opens blindly
    if (!here.current) return // the page was left meanwhile
    setChecking(false)
    if (now && buyerChanged(now, s)) { setOpen(null); setStopped(tr('pn.plans.buyer.changed')); void account.refresh(true); return }
    const next = buyerWarning(now)
    if (next && next.key !== read) { setAgree(false); setOpen(id); return } // said first, in the step; the next press goes on
    expecting = id
    void account.upgrade(id, consentNeeded && agree)
  }
  const press = (id: BuyablePlan, kind: 'upgrade' | 'switch') => {
    if (opening || checking) return
    if (kind === 'switch' && !consentNeeded) { void go(id); return }
    setPressed(null); setStopped(null); setAgree(false); setOpen(o => (o === id ? null : id))
  }
  const free = serverFacts('free', s, account.info)
  const recommended: CardId | null = (isFreeLike(state) || !signedIn) && !warning?.paid ? 'plus' : null // nothing is recommended to somebody who pays already on the other account
  return (
    <div ref={cards} className="ap-plan-cards" data-testid="plan-cards">
      {off && <p id={why} className="ap-acc-note" data-testid="plans-offline">{tr('pn.pay.unreachable')}</p>}
      {paused && <p id={why} className="ap-acc-note" role="status" data-testid="plans-paused">{tr('pn.pay.paused')}</p>}
      {warning?.paid && <p className="ap-acc-note" data-tone="warn" role="status" data-testid="plans-other-account">{warning.text(mail ?? '')}</p>}
      {CARDS.map((id, i) => {
        const f = serverFacts(id, s, account.info)
        const key = signedIn ? rowKeyOf(id, s) : { kind: 'none' as const }
        const current = signedIn && key.kind === 'current'
        const isOpen = id !== 'free' && open === id
        const days = id === 'pro' && key.kind === 'upgrade' && isFreeLike(state) && trial?.eligible === true && trial.days > 0 ? trial.days : 0
        const price = cardPrice(id, s)
        const times = id !== 'free' && free.tasks && f.tasks ? Math.round(f.tasks / free.tasks) : 0
        const name = PLAN_NAME[id]
        const chip = current ? tr('pn.plans.card.yours') : id === recommended ? tr('pn.plans.card.recommended') : ''
        let foot: ReactNode
        if (!signedIn) foot = <Key className="ap-acc-key ap-plan-go" kind={id === 'plus' ? 'main' : 'quiet'} onClick={() => openSettings('plan')} data-signin="">{tr('pn.plans.signInToChoose')}</Key>
        else if (resting.includes(id)) foot = (
          <Key className="ap-acc-key ap-plan-go" kind="quiet" disabled aria-describedby={why}>{isFreeLike(state) ? tr('pn.plans.choose', { plan: name }) : tr('pn.pay.switchTo', { plan: name })}</Key>
        )
        else if (current || key.kind === 'none' || id === 'free') foot = <span className="ap-plan-state">{key.kind === 'from' ? tr('pn.pay.from', { date: key.date ?? '' }) : key.kind === 'soon' ? tr('pn.plans.comingSoon') : ''}</span>
        else if (key.kind === 'upgrade' || key.kind === 'switch') foot = (
          <Key className="ap-acc-key ap-plan-go" kind={id === recommended && !open ? 'main' : 'quiet'} disabled={locked} aria-describedby={off ? why : undefined} aria-expanded={isOpen}
            aria-label={key.kind === 'switch' || days > 0 ? undefined : tr('pn.pay.upgradeLabel', { plan: name, price })}
            busy={(opening || checking) && pressed === id} onClick={() => press(id, key.kind as 'upgrade' | 'switch')}>
            {key.kind === 'switch' ? tr('pn.pay.switchTo', { plan: name }) : days > 0 ? tr('pn.account.PlanSection.startDayFreeTrial', { days }) : tr('pn.plans.choose', { plan: name })}
          </Key>
        )
        else foot = <span className="ap-plan-state">{key.kind === 'from' ? tr('pn.pay.from', { date: key.date ?? '' }) : key.kind === 'soon' ? tr('pn.plans.comingSoon') : ''}</span>
        return (
          <article key={id} className="ap-plan-card" data-plan={id} data-current={current || undefined} data-rec={id === recommended || undefined} data-open={isOpen || undefined} aria-label={name}>
            <Work index={i} live={live} />
            {/* not an h3: Settings' own heading rules (40 px above, the rows after it pushed down) are for its groups, not for a card's name */}
            <div className="ap-plan-card__name" role="heading" aria-level={3}>{name}{chip && <span className="ap-plan-chip">{chip}</span>}</div>
            <p className="ap-plan-card__line">{tr(`pn.plans.card.${id}`)}</p>
            <div className="ap-plan-card__price"><strong>{price}</strong> <span>{tr('pn.plans.card.month')}</span></div>
            <p className="ap-plan-card__renew">{id === 'free' ? tr('pn.plans.card.freeRenew') : tr('pn.plans.card.renew')}</p>
            <ul className="ap-plan-card__facts" data-testid={`plan-line-${id}`}>
              {f.tasks !== undefined && <li>{trRich('pn.plans.fact.tasks', { n: <b>{formatCount(f.tasks)}</b> })}{times > 1 && <span className="ap-plan-times">{tr('pn.plans.card.times', { n: times })}</span>}</li>}
              {f.schedules !== undefined && <li>{f.schedules === null ? trRich('pn.plans.fact.unlimitedRich', { u: <b>{tr('pn.plans.fact.unlimited')}</b> }) : trRich('pn.plans.fact.schedulesRich', { n: <b>{f.schedules}</b> })}</li>}
              {f.devices !== undefined && <li>{trRich('pn.plans.fact.computersRich', { n: <b>{f.devices}</b> })}</li>}
            </ul>
            <div className="ap-plan-card__foot">
              {!isOpen && foot}
              {!isOpen && key.kind === 'switch' && mail && <span className="ap-plan-for" data-testid="buy-for">{tr('pn.plans.buyer.for', { email: mail })}</span>}
              <BuyStep open={isOpen}>
                <p className="ap-plan-buy__terms">{days > 0 ? `${tr('pn.account.PlanSection.aCardIsNeededTo')} ` : ''}{tr('pn.pay.terms', { price })}</p>
                {mail && <span className="ap-plan-for" data-testid="buy-for">{tr('pn.plans.buyer.for', { email: mail })}</span>}
                {warning && <span className="ap-plan-for" data-tone="warn" role="status" data-testid="buy-other">{warning.text(mail ?? '')}</span>}
                {consentNeeded && <ConsentBox legal={legal} checked={agree} onChange={setAgree} disabled={opening} />}
                <div className="ap-acc-step__keys ap-plan-buy__keys">
                  <Key data-main="" className="ap-acc-key ap-plan-go" kind="main" disabled={locked || (consentNeeded && !agree)} busy={opening || checking} onClick={() => void go(id as BuyablePlan)}>{tr('pn.pay.continue')}</Key>
                  <Key className="ap-acc-key ap-plan-go ap-plan-quiet" onClick={() => { setOpen(null); setBackTo(id as BuyablePlan) }}>{tr('pn.pay.cancel')}</Key>
                </div>
              </BuyStep>
              {stopped && !refused && pressed === id && <p className="ap-acc-error" role="alert" data-testid="buy-stopped">{stopped}</p>}
              {refused && pressed === id && <p className="ap-acc-error" role="alert">{account.errorCode?.toLowerCase() === 'already_subscribed' ? tr('pn.pay.havePlan') : startRefusedText(account.errorCode)}</p>}
              {/* the plan is there already, or its change goes through Stripe's billing page: the way to it stands where the key was pressed */}
              {refused && pressed === id && account.errorCode?.toLowerCase() === 'already_subscribed' && <Key className="ap-acc-key ap-plan-go" busy={account.busy === 'portal'} onClick={() => { if (account.busy !== 'portal') void account.manageBilling() }}>{tr('pn.account.PlanSection.manageBilling')}</Key>}
            </div>
          </article>
        )
      })}
    </div>
  )
}

export function PlansBody({ account }: { account: UseAccount }) {
  const s = account.snapshot
  const state = planStateOf(s)
  const [at, seen] = useInView<HTMLDivElement>()
  const live = seen && !reduced()
  // right after paying: free-like (or signed out of a plan) before, a paid plan now, while this page is open
  // only a change seen after the account was read counts (the first answer of a paid account is not "just paid"), or the plan a payment page was opened for from here
  const was = useRef<PlanState | null>(null)
  const [welcome, setWelcome] = useState<BuyablePlan | null>(null)
  useEffect(() => {
    if (!account.loaded || !s.account.signedIn) return
    const before = was.current
    was.current = state
    const paid = (state === 'active' || state === 'trial') && (s.account.plan === 'plus' || s.account.plan === 'pro')
    if (paid && ((before !== null && isFreeLike(before)) || expecting === s.account.plan)) { setWelcome(s.account.plan as BuyablePlan); expecting = null }
  }, [state, s.account.plan, account.loaded, s.account.signedIn])
  const legal = account.info.legal
  const [free, plus, pro] = CARDS.map(id => serverFacts(id, s, account.info).credits), extra = insiderTasks(s, account.info)
  const insider = state === 'insider'
  return (
    <div ref={at} className="ap-plans" data-testid="plans-page">
      <div className="ap-plans__all" data-testid="plans-table">
      {welcome ? <Welcome account={account} plan={welcome} onDone={() => setWelcome(null)} /> : <Standing account={account} />}
      <PlanCards account={account} live={live} />
      <div className="ap-plan-fine">
        <p>{tr('pn.pay.lead')}</p>
        <p>{tr('pn.plans.fine.ownAi')}</p>
        {free !== undefined && plus !== undefined && pro !== undefined && <p>{tr('pn.plans.fine.credits', { free: formatCount(free), plus: formatCount(plus), pro: formatCount(pro) })}</p>}
        <p>{tr('pn.pay.foot')}</p>
      </div>
      <div className="ap-plan-more">
        <div className="ap-plan-more__row" data-plan="insider"><span><strong>{tr('pn.plans.insider.name')}</strong>{(insider || extra !== undefined) && <span>{insider ? tr('pn.plans.card.yours') : tr('pn.plans.insider.row', { n: formatCount(extra!) })}</span>}</span></div>
        <div className="ap-plan-more__row" data-plan="enterprise"><span><strong>{ENTERPRISE}</strong><span>{tr('pn.pay.enterprise')}</span></span>
          {legal.support ? <Key className="ap-acc-key" onClick={() => openLink(legal.support!)}>{tr('pn.plans.contactUs')}</Key> : legal.supportEmail ? <span className="ap-acc-legal__addr">{legal.supportEmail}</span> : null}
        </div>
      </div>
      </div>
    </div>
  )
}

export function PlansPage() {
  const account = useAccount()
  return <PlansBody account={account} />
}
