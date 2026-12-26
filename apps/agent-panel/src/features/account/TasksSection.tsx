// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Plan & usage, the monthly tasks: "N of M tasks left this month" with the meter (the credits meter's own look), the reset day, and the plans card
// (what each plan holds, its price and this person's key). Every safety feature is on every plan. An allowance the server
// did not state is unknown and shown as such, never as unlimited.
import { Key } from '../../../../../src/features/agent-ui/Parts'
import { useEffect, useId, useRef, useState } from 'react'
import { openLink } from '../../chat/markdown'
import { isWaitingOnUser, runsStore } from '../../state/runs'
import { useStore } from '../../state/store'
import { ConsentBox } from './legal'
import { isFreeLike, listPrice, pauseShown, planLine, planStateOf, rowKeyOf, startRefusedText, type BuyablePlan } from './billing'
import { PLAN_NAME, PLAN_TABLE, needsConsent, tasksView, type AccountSnapshot } from './model'
import type { UseAccount } from './useAccount'
import { tr } from '../../ui/tr'
import { AllowanceMeter } from './AllowanceMeter'
import './account.css'

export function TasksMeter({ snapshot, timeZone }: { snapshot: AccountSnapshot; timeZone?: string }) {
  // CREDITUI1: a server that counts credits shows the progress line; an older one keeps the tasks meter below exactly as before
  if (snapshot.guardCredits) return <AllowanceMeter snapshot={snapshot} {...(timeZone ? { timeZone } : {})} />
  const view = tasksView(snapshot, timeZone)
  // FLOW2: the running number says how many of those wait for the person (read from the runs this panel knows; nothing is counted or reserved here)
  const waiting = useStore(runsStore, s => s.order.filter(id => isWaitingOnUser(s.runs[id]!)).length)
  if (!view) return <p className="ap-muted" data-testid="tasks-unknown">{tr('pn.tasks.unknown')}</p>
  return (
    <section className="ap-acc-meter" data-level={view.level} aria-label={tr('pn.tasks.title')} data-testid="tasks-meter">
      <div className="ap-acc-meter__head">
        <strong>{tr('pn.tasks.title')}</strong>
        <span className="ap-muted">{tr('pn.tasks.left', { remaining: view.remaining, limit: view.limit })}</span>
      </div>
      <div className="ap-acc-meter__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={view.percent} aria-label={tr('pn.tasks.title')}>
        <span style={{ width: `${view.percent}%` }} />
      </div>
      {snapshot.tasks && snapshot.tasks.running > 0 && <div className="ap-acc-meter__foot ap-muted" data-testid="tasks-running"><span>{tr('pn.tasks.running', { count: snapshot.tasks.running })}{waiting > 0 ? ` · ${tr('pn.tasks.runningWaiting', { count: Math.min(waiting, snapshot.tasks.running) })}` : ''}</span></div>}
      {view.resetDay && <div className="ap-acc-meter__foot ap-muted"><span>{tr('pn.tasks.reset', { date: view.resetDay })}</span></div>}
    </section>
  )
}

const ENTERPRISE = 'Enterprise' // a plan's name, like Free, Plus and Pro (PLAN_NAME): the same in every language
const CHOICES = PLAN_TABLE.map(p => p.id)

/** What the server said when a payment page did not open, under the row that was pressed. */
function StartRefused({ account }: { account: UseAccount }) {
  if (account.errorCode?.toLowerCase() === 'already_subscribed') {
    return (
      <div className="ap-acc-step ap-acc-step--line">
        <p className="ap-acc-row__help" role="alert">{tr('pn.pay.havePlan')}</p>
        <Key className="ap-acc-key" busy={!!(account.busy === 'portal')} onClick={() => { if (account.busy !== 'portal') void account.manageBilling() }}>{tr('pn.account.PlanSection.manageBilling')}</Key>
      </div>
    )
  }
  return <p className="ap-acc-error" role="alert">{startRefusedText(account.errorCode)}</p>
}

/** The plans in one card, cheapest first: name and what it holds, price, and the key for this person (billing.ts rowKeyOf). Upgrade opens the price, renewal and cancel line in place before any payment page (PAY2, spec 3.1 and 3.2). */
export function PlansTable({ account }: { account: UseAccount }) {
  const s = account.snapshot
  const legal = account.info.legal
  const trial = s.billing?.trial
  const [open, setOpen] = useState<BuyablePlan | null>(null)
  const [agree, setAgree] = useState(false)
  const [pressed, setPressed] = useState<BuyablePlan | null>(null)
  const step = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const [backTo, setBackTo] = useState<BuyablePlan | null>(null)
  const refused = account.errorFor === 'upgrade' && account.error !== null
  // the server is the one that knows whether the terms are still to be accepted: it asks for them even when the last answer said they were
  const consentRefused = refused && account.errorCode?.toLowerCase() === 'consent_required'
  const consentNeeded = needsConsent(legal) && (Boolean(s.legal && !s.legal.upToDate) || consentRefused)
  const off = !s.reachable
  const waiting = account.waitingForCheckout
  const locked = off || waiting // PAY9: the reasons are on screen: the first line of this card (PAY10), or the plan card's own waiting line
  const why = useId()
  const opening = account.busy === 'upgrade'
  useEffect(() => { if (open) (step.current?.querySelector<HTMLElement>('input[type="checkbox"]') ?? step.current?.querySelector<HTMLElement>('[data-main]'))?.focus() }, [open])
  useEffect(() => { if (waiting) setOpen(null) }, [waiting])
  // the step is closed by its Cancel: the focus goes back to the key that opened it
  useEffect(() => { if (backTo) { card.current?.querySelector<HTMLElement>(`[data-plan="${backTo}"] .ap-acc-row__slot button`)?.focus(); setBackTo(null) } }, [backTo])
  // the terms are asked for after all (the server refused a direct switch): the row opens with the box
  useEffect(() => { if (consentRefused && pressed) setOpen(pressed) }, [consentRefused, pressed])

  const go = (id: BuyablePlan) => { if (opening || locked) return; setPressed(id); void account.upgrade(id, consentNeeded && agree) }
  const press = (id: BuyablePlan, kind: 'upgrade' | 'switch') => {
    if (opening) return
    if (kind === 'switch' && !consentNeeded) { go(id); return }
    setPressed(null)
    setAgree(false)
    setOpen(o => (o === id ? null : id))
  }
  const trialOf = (id: string) => (id === 'pro' && isFreeLike(planStateOf(s)) && trial?.eligible === true && trial.days > 0 ? trial.days : 0)

  return (
    <section className="ap-acc-plans" aria-label={tr('pn.plans.title')} data-testid="plans-table">
      <h3>{tr('pn.plans.title')}</h3>
      <p className="ap-acc-note">{tr('pn.pay.lead')}</p>
      <div ref={card} className="ap-acc-card">
        {/* PAY10: said above the keys it switches off, in the words of the plan card (which reads it out) */}
        {off && <div className="ap-acc-row ap-acc-row--line" data-testid="plans-offline"><span id={why} className="ap-acc-row__text">{tr('pn.pay.unreachable')}</span></div>}
        {/* PAY12: the server sells nothing for the moment: one line in place of the keys */}
        {pauseShown(s) && <div className="ap-acc-row ap-acc-row--line" data-testid="plans-paused"><span className="ap-acc-row__text" role="status">{tr('pn.pay.paused')}</span></div>}
        {CHOICES.map(id => {
          const key = rowKeyOf(id, s)
          const price = listPrice(id)
          const name = PLAN_NAME[id]
          const days = key.kind === 'upgrade' ? trialOf(id) : 0
          const isOpen = open === id && (key.kind === 'upgrade' || key.kind === 'switch')
          const word = key.kind === 'current' ? tr('pn.plans.current') : key.kind === 'soon' ? tr('pn.plans.comingSoon') : key.kind === 'from' ? tr('pn.pay.from', { date: key.date ?? '' }) : ''
          return (
            <div key={id} className="ap-acc-row ap-acc-row--plan" data-plan={id} data-key={key.kind} data-current={key.kind === 'current' || undefined} data-open={isOpen || undefined}>
              <div className="ap-acc-row__words">
                <span className="ap-acc-row__name">{name}</span>
                <span className="ap-acc-row__help" data-testid={`plan-line-${id}`}>{planLine(id, s, account.info)}</span>
              </div>
              <div className="ap-acc-row__buy">
                <span className="ap-acc-row__price">{id === 'free' ? price : tr('pn.plans.price', { price })}</span>
                <span className="ap-acc-row__slot">
                  {word && <span className="ap-acc-state">{word}</span>}
                  {id !== 'free' && (key.kind === 'upgrade' || key.kind === 'switch') && (
                    <Key className="ap-acc-key" kind={key.kind === 'upgrade' && key.main && !isOpen ? 'main' : 'quiet'} disabled={locked} aria-describedby={off ? why : undefined}
                      aria-expanded={key.kind === 'upgrade' || consentNeeded ? isOpen : undefined} busy={opening && pressed === id}
                      aria-label={key.kind === 'switch' || days > 0 ? undefined : tr('pn.pay.upgradeLabel', { plan: name, price })} onClick={() => press(id, key.kind as 'upgrade' | 'switch')}>
                      {key.kind === 'switch' ? tr('pn.pay.switchTo', { plan: name }) : days > 0 ? tr('pn.account.PlanSection.startDayFreeTrial', { days }) : tr('pn.plans.upgrade')}
                    </Key>
                  )}
                </span>
              </div>
              {isOpen && (
                <div ref={step} className="ap-acc-step" data-testid="buy-step">
                  <p className="ap-acc-row__help">{days > 0 ? `${tr('pn.account.PlanSection.aCardIsNeededTo')} ` : ''}{tr('pn.pay.terms', { price })}</p>
                  {consentNeeded && <ConsentBox legal={legal} checked={agree} onChange={setAgree} disabled={opening} />}
                  <div className="ap-acc-step__keys">
                    <Key className="ap-acc-key" onClick={() => { setOpen(null); setBackTo(id as BuyablePlan) }}>{tr('pn.pay.cancel')}</Key>
                    <Key data-main="" className="ap-acc-key" kind="main" disabled={locked || (consentNeeded && !agree)} aria-describedby={off ? why : undefined} busy={!!opening} onClick={() => go(id as BuyablePlan)}>{tr('pn.pay.continue')}</Key>
                  </div>
                </div>
              )}
              {refused && pressed === id && <div className="ap-acc-row__under"><StartRefused account={account} /></div>}
            </div>
          )
        })}
        {/* Enterprise is not bought here: a line and a way to reach us (the release's configured support page; an address is shown as text, never written in code) */}
        <div className="ap-acc-row ap-acc-row--plan" data-plan="enterprise">
          <div className="ap-acc-row__words">
            <span className="ap-acc-row__name">{ENTERPRISE}</span>
            <span className="ap-acc-row__help">{tr('pn.pay.enterprise')}</span>
          </div>
          <div className="ap-acc-row__buy">
            <span className="ap-acc-row__slot">
              {legal.support
                ? <Key className="ap-acc-key" onClick={() => openLink(legal.support!)}>{tr('pn.plans.contactUs')}</Key>
                : legal.supportEmail && <span className="ap-acc-legal__addr">{legal.supportEmail}</span>}
            </span>
          </div>
        </div>
      </div>
      <p className="ap-acc-note">{tr('pn.pay.foot')}</p>
    </section>
  )
}
