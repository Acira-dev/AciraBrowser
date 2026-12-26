// SPDX-License-Identifier: AGPL-3.0-only
// The account gate drawn in the chat, in place, above the composer (no modal, no dashboard):
//   - SignInGate: shown when the person tried to start a task without an account. One sentence and the existing sign-in form; the typed task stays in the box and starts once they are signed in.
//   - NoTasksLeft: shown while no task is left this month: what happened, when it resets, and "See plans". A task already running is not interrupted and shows nothing new (the card is hidden while one runs).
//   - LowTasksLine: the one quiet line above the message box (a payment, a card to update, credits or tasks that run low).
import { AskCard, type AskCardProps } from '../../approvals/AskCard'
import { Key } from '../../../../../src/features/agent-ui/Parts'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { leaves, moves, pace } from '@browser/features/agent-ui/motion'
import { openSettings, prefsOf, useApp } from '../../state/app'
import { X } from '@/ui/icons'
import { createStore, useStore } from '../../state/store'
import { accountGateStore, lowCreditsOf, lowTasksOf, onAccountChanged, readGate, setGateSnapshot, useGateSnapshot, useTaskGate } from './gate'
import { accountApi } from './api'
import { creditsNoteKey, dismissNote, useAiNote, useDismissedNotes } from './limitNote'
import { SignInForm } from './SignInForm'
import { formatCount, formatDayLocal, oneStop, type AccountSnapshot } from './model'
import { canSwitchToPro, cardNeedsUpdate, failedPaymentOf, failedPaymentText, isFreeLike, planNameOf, planStateOf, renewalOf } from './billing'
import { DotMatrix } from '../../../../../src/components/DotMatrix'
import { cardPrice, serverFacts } from './serverFacts'
import { PLAN_SIGNS } from '../../../../../src/components/planSigns'
import { markKey, cancelWatch, useCheckout, waitViewOf } from './checkout'
import { resultDrawn, resultLineStore } from './payResult'
import { checkPaymentAgain, openBillingPage, openPaymentTab, switchToPro } from './actions'
import { useAccount } from './useAccount'
import { tr } from '../../ui/tr'
import './account.css'

/** Chats in which the person tried to start a task and was asked to sign in first (the card shows there, and the draft starts by itself once they are signed in). */
export const signInAskedStore = createStore<{ chats: Record<string, true> }>({ chats: {} })
export const askSignIn = (chatId: string): void => signInAskedStore.set(s => (s.chats[chatId] ? s : { chats: { ...s.chats, [chatId]: true } }))
export const clearSignInAsk = (chatId: string): void => signInAskedStore.set(s => { if (!s.chats[chatId]) return s; const { [chatId]: _gone, ...rest } = s.chats; return { chats: rest } })
export const useSignInAsked = (chatId: string): boolean => useStore(signInAskedStore, s => !!s.chats[chatId])

/** The gate's card leaves the box as the question and the error do (approvals/boxMove.tsx): with its words, back into the key that was pressed, while the message line under it, which stood there all the time, stays as it is. (Its words used to go
 *  in one frame, and an empty box closed after them.) How it comes is the box's own growing, as before.
 *  `tries`: another try at the limit draws it anew while it stands. That is no coming and no going: it gives one small sign where it is, and is never blank for a moment. */
function GateCard({ tries = 0, ...card }: AskCardProps & { tries?: number; [data: `data-${string}`]: string | undefined }) {
  const at = useRef<HTMLDivElement | null>(null), drawn = useRef(tries)
  useLayoutEffect(() => () => leaves(at.current, undefined, true), [])
  useLayoutEffect(() => {
    if (drawn.current === tries) return
    drawn.current = tries
    if (moves()) at.current?.animate([{ translate: '0 4px' }, { translate: 'none' }], { duration: 170 * pace(), easing: 'cubic-bezier(.2, .8, .2, 1)' })
  }, [tries])
  return <AskCard key={tries} {...card} ref={el => { if (el) at.current = el /* the last one drawn: it is still asked for as it goes */ }} />
}

export function SignInGate() {
  const account = useAccount()
  return (
    <GateCard data-testid="signin-gate" aria-label={tr('websiteauthdialog.signIn')}>
      {account.errorCode === 'NO_ACCOUNT' && <p className="ac-note">{tr('pn.account.PlanSection.createYourAccountInTheBrowser')}</p>}
      <SignInForm account={account} />
    </GateCard>
  )
}

/** PAY2: after "See plans" was pressed the no-credits card does not come back until the person tries another task (ChatView submit). */
/** PAY9: `tries`: each try at the limit draws the card anew, so it comes in and is read out again: a press is never without an answer. */
const noneSeenStore = createStore<{ seen: string | null; tries: number }>({ seen: null, tries: 0 })
export const showNoneLeft = (): void => noneSeenStore.set(s => ({ seen: null, tries: s.tries + 1 }))
onAccountChanged(() => { noneSeenStore.set({ seen: null, tries: 0 }); signInAskedStore.set({ chats: {} }) })

export function TaskGateCards({ chatId, busy }: { chatId: string; busy: boolean }) {
  const gate = useTaskGate()
  const asked = useSignInAsked(chatId)
  const snapshot = useGateSnapshot()
  const { seen, tries } = useStore(noneSeenStore, s => s)
  const [opening, setOpening] = useState(false)
  const [refused, setRefused] = useState<string | null>(null) // PAY10: beside the key that was pressed, not over the chat
  if (gate.kind === 'signin' && asked && !busy) return <div className="ap-pinned ap-pinned--gate"><SignInGate /></div>
  if (gate.kind === 'none_left' && !busy) {
    const period = `${gate.limit}:${gate.resetDay ?? ''}`
    if (seen === period && !gate.reserved) return null
    const plan = snapshot?.account.plan
    const toPro = canSwitchToPro(snapshot)
    const plans = !gate.reserved && !toPro && plan !== 'pro' && plan !== 'team'
    const paused = plans && snapshot?.billing?.purchasesPaused === true // PAY12: the server sells nothing for the moment
    const offer = plans && !paused && snapshot !== null && isFreeLike(planStateOf(snapshot)) // Plus is offered to who can choose it: not to who has it, not over a failed payment
    return (
      <GateCard tries={tries} className="ap-acc-gate" data-testid="no-tasks-left" role="status"
        keys={toPro && !gate.reserved
          ? <Key kind="main" busy={opening} onClick={() => { if (opening) return; setOpening(true); setRefused(null); void switchToPro().then(setRefused).finally(() => setOpening(false)) }}>{tr('pn.pay.switchTo', { plan: planNameOf('pro') })}</Key>
          : plans ? <><Key kind="main" onClick={() => { noneSeenStore.set(s => ({ ...s, seen: period })); openSettings('plans') }}>{tr('pn.gate.seePlans')}</Key><Key data-testid="no-tasks-not-now" onClick={() => noneSeenStore.set(s => ({ ...s, seen: period }))}>{tr('pn.plans.limit.notNow')}</Key></> : undefined}
        foot={toPro && !gate.reserved && refused ? <span className="ap-acc-error" role="alert">{refused}</span> : undefined}
        line={offer && gate.resetDay ? <OutLine key={chatId} chatId={chatId} date={gate.resetDay} /> : paused ? tr('pn.pay.paused') : undefined}
        title={gate.reserved
          ? tr('pn.pay.reserved', { n: formatCount(gate.reserved) })
          : offer && gate.credits && snapshot?.guardCredits?.factor
          ? tr('pn.plans.limit.outTitle', { n: formatCount(Math.floor(gate.limit / snapshot.guardCredits.factor)) })
          : plans && gate.credits && gate.resetDay && snapshot?.guardCredits?.factor
          ? tr('pn.gate.none', { limit: Math.floor(gate.limit / snapshot.guardCredits.factor), date: gate.resetDay }) // nothing to choose here: in tasks too, with the day
          : gate.credits
          ? (gate.resetDay ? oneStop(tr('pn.pay.none', { limit: formatCount(gate.limit), date: gate.resetDay })) : tr('pn.pay.noneNoDate', { limit: formatCount(gate.limit) }))
          : (gate.resetDay ? tr('pn.gate.none', { limit: gate.limit, date: gate.resetDay }) : tr('pn.gate.noneNoDate', { limit: gate.limit }))}>
        {offer && snapshot && <PlusOffer snapshot={snapshot} />}
      </GateCard>
    )
  }
  return null
}

/** What happens now, under the limit card's title. "Your request is kept" is said only when there is one: something stood in the box when the card was drawn (each try draws it anew) and still does.
 *  Words typed under a standing card do not change its line in the middle of a word: Enter does. */
function OutLine({ chatId, date }: { chatId: string; date: string }) {
  const holds = useApp(s => { const p = prefsOf(s, chatId); return p.draft.trim() !== '' || p.files.length > 0 || !!p.skill })
  const [tried] = useState(holds)
  return <>{tr(tried && holds ? 'pn.plans.limit.outText' : 'pn.plans.limit.outTextEmpty', { date })}</>
}

/** PLANS: the low line in tasks (a task is `factor` credits; the reset day when the server said it), else in credits as before. */
function lowLineWords(s: AccountSnapshot | null, leftCredits: number): string {
  const c = s?.guardCredits
  if (!c || !(c.factor > 0) || !c.periodEnd) return tr('pn.credits.lowLine', { left: formatCount(leftCredits) })
  return tr('pn.plans.limit.lowLine', { n: Math.floor(leftCredits / c.factor), date: formatDayLocal(c.periodEnd) })
}

/** PLANS: what Plus gives, one line inside the out-of-tasks card (the work, then the price): the plans page is one press away, and Not now is as near. */
function PlusOffer({ snapshot }: { snapshot: AccountSnapshot }) {
  const f = serverFacts('plus', snapshot)
  return (
    <span className="ap-plan-offer" data-testid="plus-offer">
      <span className="ap-plan-offer__sign" aria-hidden="true"><DotMatrix shape={PLAN_SIGNS[1]} size={16} label="" /></span>
      <span className="ap-plan-offer__words"><strong>{`${planNameOf('plus')} · ${tr('pn.plans.price', { price: cardPrice('plus', snapshot) })}`}</strong>{f.tasks !== undefined && <span>{f.schedules === null ? tr('pn.plans.limit.offer', { n: formatCount(f.tasks) }) : tr('pn.plans.fact.tasks', { n: formatCount(f.tasks) })}</span>}</span>
    </span>
  )
}

/** LIMUI1: the one small "x" of a note: this window's note stays away until it resets. */
function DismissNote({ noteKey, onDismiss }: { noteKey: string; onDismiss?: () => void }) {
  return <button type="button" className="ap-composer__note-x" aria-label={tr('ulim.note.dismiss')} title={tr('ulim.note.dismiss')} data-testid="limit-note-dismiss" onClick={onDismiss ?? (() => dismissNote(noteKey))}><X size={12} aria-hidden="true" /></button>
}

/** PAY2: a payment that failed, one line above the message box. Closed, it comes back once, three days before the plan ends; "on Free" after the grace is said once. */
export interface PaymentNote { key: string; text: string }
const BACK_BEFORE_MS = 3 * 24 * 60 * 60_000
export function paymentNoteOf(s: AccountSnapshot | null, dismissed: readonly string[], now = Date.now()): PaymentNote | null {
  if (!s?.account.signedIn) return null
  // PAY10: paid, but with a card that was not saved: closed, it stays away until the next renewal
  if (cardNeedsUpdate(s)) {
    const key = `paycard:${Math.round((renewalOf(s) ?? 0) / 1_800_000)}`
    return dismissed.includes(key) ? null : { key, text: tr('pn.pay.cardNeedsUpdate') }
  }
  const failed = failedPaymentOf(s)
  const text = failedPaymentText(s, 'line') // PAY9: the plan card's own reading (billing.ts), never a second one
  if (!failed || !text) return null
  const end = s.billing?.graceEndsAt
  const when = Math.round((end ?? s.account.periodEnd ?? 0) / 1_800_000)
  // each thing that can be said is closed by itself: "You keep Plus" put away does not hide "You have the Free allowance"
  const key = failed.kind === 'over' ? `payover:${when}` : `pay:${end === undefined ? s.account.periodEnd ?? 0 : when}${failed.kind === 'unpaid' ? ':unpaid' : ''}${end !== undefined && end - now <= BACK_BEFORE_MS ? ':last' : ''}`
  return dismissed.includes(key) ? null : { key, text }
}

const RESULT_MS = 60_000
export function LowTasksLine() {
  const snapshot = useGateSnapshot()
  const lowCredits = lowCreditsOf(snapshot)
  const low = lowTasksOf(snapshot)
  const gate = useTaskGate()
  const chatId = useApp(s => s.chatId)
  const dismissed = useDismissedNotes()
  const aiNote = useAiNote(chatId)
  const [opening, setOpening] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const payment = paymentNoteOf(snapshot, dismissed)
  const checkout = useCheckout()
  const chatWait = snapshot && checkout.watch?.from === 'chat' ? waitViewOf(snapshot, checkout) : null
  // PAY9: the result of a payment, here instead of a message over the chat: while it is true and until it is closed, or for a minute
  const said = useStore(resultLineStore, r => r)
  const result = said && snapshot?.account.signedIn && (!said.userId || said.userId === snapshot.account.userId) && (!said.mark || said.mark === markKey(snapshot)) ? said : null
  // PAY11: paid, but the card on file still fails: that line needs the person, so it stands before the result. The result follows when it is closed, with a minute of its own, or is let go after a minute behind it.
  const cardFirst = !!payment && !!snapshot && cardNeedsUpdate(snapshot)
  const showing = result?.id
  useEffect(() => {
    if (showing === undefined) return
    resultDrawn(cardFirst)
    const t = setTimeout(() => { if (resultLineStore.get()?.id === showing) resultLineStore.set(null) }, RESULT_MS)
    return () => clearTimeout(t)
  }, [showing, cardFirst])
  // LIMUI1: ONE note at 90 % of either limit (the credits' own line, or the AI's tightest plan window), the higher of the two first, each window once: dismissed, it stays away until it resets
  const creditsKey = creditsNoteKey(snapshot?.guardCredits?.periodEnd)
  const creditsNote = lowCredits && gate.kind === 'open' && !dismissed.includes(creditsKey) ? { key: creditsKey, fraction: lowCredits.percent / 100 } : null
  const aiShown = aiNote && !dismissed.includes(aiNote.key) ? aiNote : null
  if (result && !cardFirst) return <p className="ap-composer__note" role="status" data-testid="payment-result">{result.text}<DismissNote noteKey="" onDismiss={() => resultLineStore.set(null)} /></p>
  // Payments look (a proposal for the co-founder, 24 Dec): a payment page opened from the chat is followed here, in his own payment states; one opened from Settings keeps its line on the plan card
  if (chatWait && snapshot) {
    const words = chatWait === 'waiting' ? tr('pn.pay.waitingChat') : chatWait === 'confirming' ? tr('pn.pay.confirming') : chatWait === 'closed' ? tr('pn.pay.closed') : tr('pn.pay.timedOut')
    return (
      <div className="ap-composer__note ap-acc-paynote" role="status" data-testid="payment-wait" data-wait={chatWait}>
        <span className="ap-acc-paynote__text">{words}</span>
        {chatWait === 'waiting' && <Key className="ap-acc-key" onClick={() => void openPaymentTab()}>{tr('pn.pay.openTab')}</Key>}
        {chatWait === 'timed_out' && <Key className="ap-acc-key" busy={opening} onClick={() => { if (opening) return; setOpening(true); void checkPaymentAgain().finally(() => setOpening(false)) }}>{tr('pn.pay.check.key')}</Key>}
        {(chatWait === 'closed' || chatWait === 'timed_out') && <DismissNote noteKey="" onDismiss={() => cancelWatch(snapshot)} />}
      </div>
    )
  }
  if (payment) {
    return (
      <div className="ap-composer__note ap-acc-paynote" role="status" data-testid="payment-note">
        <span className="ap-acc-paynote__text">{payment.text}{refused && <span className="ap-acc-error ap-acc-paynote__no" role="alert">{refused}</span>}</span>
        {snapshot?.billing?.canManageBilling && <Key className="ap-acc-key" busy={!!opening} onClick={() => { if (opening) return; setOpening(true); setRefused(null); void openBillingPage('update_card').then(setRefused).finally(() => setOpening(false)) }}>{tr('pn.pay.updateCard')}</Key>}
        <DismissNote noteKey={payment.key} />
      </div>
    )
  }
  if (creditsNote && (!aiShown || creditsNote.fraction >= aiShown.fraction)) return <p className="ap-composer__note" role="status" data-testid="tasks-low">{lowLineWords(snapshot, lowCredits!.left)}{snapshot && snapshot.account.plan !== 'pro' && snapshot.account.plan !== 'team' && <button type="button" className="ap-link-btn ap-plan-lowkey" data-testid="tasks-low-plans" onClick={() => openSettings('plans')}>{tr('pn.gate.seePlans')}</button>}<DismissNote noteKey={creditsNote.key} /></p>
  if (aiShown) return <p className="ap-composer__note" role="status" data-testid="limit-note-ai">{aiShown.text}<DismissNote noteKey={aiShown.key} /></p>
  if (lowCredits && gate.kind === 'open') return null // the credits note was dismissed for this period
  if (!low || gate.kind !== 'open' || snapshot?.guardCredits) return null
  return <p className="ap-composer__note" role="status" data-testid="tasks-low">{tr('pn.gate.low', { count: low.remaining })}</p>
}

/**
 * The decision server refused a task START because the month's tasks are used up (the answer reached the panel as the start's failure, on the very first send after the account changed on the server). The
 * server's verdict is taken as it is: the gate shows "no tasks left" now (the card above the composer, the same as on every later send), and the real meter is asked for. This card draws nothing while that
 * one shows; until the allowance is known it says the refusal in the core's own words. Nothing was started.
 */
export function TasksGoneCard({ fallback }: { fallback: string }) {
  const gate = useTaskGate()
  useEffect(() => {
    let alive = true
    showNoneLeft()
    accountGateStore.set(prev => {
      const t = prev.snapshot?.tasks
      if (!prev.snapshot || !t || t.remaining <= 0) return prev
      return { ...prev, snapshot: { ...prev.snapshot, tasks: { ...t, remaining: 0, used: Math.max(t.used, t.limit - t.running) } } }
    })
    void accountApi.refresh(true).then(s => { if (alive) setGateSnapshot(s) }).catch(() => undefined)
    return () => { alive = false }
  }, [])
  if (gate.kind === 'none_left') return null
  return (
    <AskCard data-testid="no-tasks-left" role="status" title={fallback} keys={<Key kind="main" onClick={() => openSettings('plans')}>{tr('pn.gate.seePlans')}</Key>} />
  )
}

/** The decision server refused a start because nobody is signed in (the panel's copy of the account said otherwise): the same sign-in card as the gate's, in place; the meter's account state is read again. */
export function SignInRefusedCard() {
  useEffect(() => {
    let alive = true
    void accountApi.refresh(true).then(s => { if (alive) setGateSnapshot(s) }).catch(() => undefined)
    return () => { alive = false }
  }, [])
  return <SignInGate />
}

/** INS13: what stands in for the agent until the account is known: nothing while it is being read (the panel's own quiet surface), one plain sentence and "Try again" if the first read failed. */
export function GateWait({ phase }: { phase: 'unknown' | 'failed' }) {
  if (phase === 'unknown') return <div className="ap-pinned" data-testid="gate-pending" aria-busy="true" />
  return (
    <div className="ap-pinned" data-testid="gate-failed">
      <AskCard role="alert" title={tr('pn.gate.cannotRead')} keys={<Key kind="main" onClick={() => { void readGate() }}>{tr('error.tryAgain')}</Key>} />
    </div>
  )
}

/** INS4: the sign-in step that stands in for the whole agent (chat, onboarding, connect an AI, every settings page but Account) while a signed-out person is on a build with an account service. */
export function SignInFirst() {
  return <div className="ap-pinned ap-pinned--gate" data-testid="signin-first"><SignInGate /></div>
}
