// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PAY9: what the second real payment run found. One truth about a failed payment on every surface; the signed-in view replaces the form at once; nothing typed or said under one account reaches the next;
// a server that is gone never leaves a grey key without a word; a result is a line, never something over the page.
import { cleanup, fireEvent, render, screen, act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IpcError, setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore, patchPrefs } from '../../state/app'
import { AccountChip } from './AccountChip'
import { startRefusedText } from './billing'
import { checkoutStore, resetCheckoutForTests, restoreWatchForTests, startWatch, waitViewOf } from './checkout'
import { accountGateStore, readGate, resetGateForTests, setGateSnapshot } from './gate'
import { dismissNote, resetNotesForTests } from './limitNote'
import { normalizeSnapshot, type AccountSnapshot } from './model'
import { PlanSection } from './PlanSection'
import { PlansPage } from './PlansPage'
import { LowTasksLine, TaskGateCards, paymentNoteOf, showNoneLeft } from './TaskGateCards'

const DAY = 86_400_000
const END = Date.UTC(2027, 0, 23, 9)
type Over = { userId?: string; signedIn?: boolean; plan?: string; status?: string; billing?: object; payment?: object; more?: object }
const server = (over: Over = {}): Record<string, unknown> => {
  const plan = over.plan ?? 'free'
  const status = over.status ?? (plan === 'free' ? 'none' : 'active')
  const signedIn = over.signedIn ?? true
  return {
    account: { signedIn, userId: signedIn ? over.userId ?? 'u1' : undefined, name: signedIn ? 'Jordan' : undefined, emailMasked: signedIn ? 'j***@example.com' : undefined, plan, status, creditsTotalMicro: 0, creditsUsedMicro: 0, offline: false },
    entitlements: { includedAi: false, maxParallelWorkers: 1, schedules: true, phone: true, externalAgents: true },
    billing: { status, subscribedPlan: plan, cancelAtPeriodEnd: false, canManageBilling: plan !== 'free', plansAvailable: ['plus', 'pro'], ...over.billing },
    ...(over.payment ? { payment: over.payment } : {}),
    fetchedAt: signedIn ? Date.now() : 0, reachable: true, fromCache: false, ...over.more,
  }
}
const snap = (over: Over = {}): AccountSnapshot => normalizeSnapshot(server(over))
const toast = () => appStore.get().toast?.text
const PLUS = { plan: 'plus', status: 'active' } as const
const UNPAID = 'Your renewal payment did not go through. You have the Free allowance until it is paid.'
const unpaid: Over = { plan: 'plus', status: 'past_due', billing: { unpaidRenewal: true, graceEndsAt: Date.now() + 9 * DAY } }

let state: Record<string, unknown>
let calls: string[]
let answers: Record<string, (p?: unknown) => unknown>
let visibility: DocumentVisibilityState
const wire = () => {
  const invoke = vi.fn(async (name: string, payload?: unknown) => {
    calls.push(name)
    if (answers[name]) return answers[name]!(payload)
    if (name === 'account.state' || name === 'account.refresh') return { ...state, ...((state.account as { signedIn: boolean }).signedIn ? { fetchedAt: Date.now() } : {}) }
    if (name === 'account.info') return { configured: true, legal: {}, authProviders: [] }
    return { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
}
beforeEach(() => {
  localStorage.clear()
  resetGateForTests()
  resetCheckoutForTests()
  resetNotesForTests()
  appStore.set(s => ({ ...s, toast: undefined, surface: 'side', chatId: 'c1', prefs: {} }))
  state = server()
  calls = []
  answers = {}
  visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  wire()
})
afterEach(() => { cleanup(); vi.useRealTimers(); setIpcForTests(undefined); resetGateForTests(); resetCheckoutForTests() })

const settings = async () => { appStore.set(s => ({ ...s, surface: 'settings' })); let r!: ReturnType<typeof render>; await act(async () => { r = render(<><PlanSection /><PlansPage /></>) }); return r }
const press = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }
const cardText = () => screen.getByTestId('plan-card').textContent ?? ''
const never = () => new Promise(() => undefined)

describe('one truth about a payment that failed', () => {
  it('the renewal is unpaid: the plan card, the line above the message box and the account menu say the same sentence', async () => {
    state = server(unpaid)
    await settings()
    expect(cardText()).toContain(UNPAID)
    expect(paymentNoteOf(snap(unpaid), [])?.text).toBe(UNPAID)
    cleanup()
    render(<AccountChip onSignIn={() => undefined} onSettings={() => undefined} />)
    expect(screen.getByTestId('chip-payment-failed').parentElement!.textContent).toContain(UNPAID)
  })
  it('no surface promises the plan while the Free allowance applies, also three days before the end', () => {
    for (const left of [9, 2]) {
      const s = snap({ ...unpaid, billing: { unpaidRenewal: true, graceEndsAt: Date.now() + left * DAY } })
      expect(paymentNoteOf(s, [])?.text).not.toMatch(/keep/i)
    }
  })
  it('closing the earlier "You keep Plus" line does not hide the one about the Free allowance', () => {
    const grace = snap({ plan: 'plus', status: 'past_due', billing: { graceEndsAt: Date.now() + 9 * DAY } })
    const key = paymentNoteOf(grace, [])!.key
    expect(paymentNoteOf(snap(unpaid), [key])?.text).toBe(UNPAID)
  })
})

describe('signing in and out', () => {
  it('the plan replaces the form as soon as the account is known, whoever read it (the core tells the panel, not this form)', async () => {
    state = server({ signedIn: false })
    await settings()
    expect(screen.queryByTestId('plan-card')).toBeNull()
    state = server()
    await act(async () => { await readGate() }) // what the panel does with the core's "account" message
    expect(screen.getByTestId('plan-card')).toBeInTheDocument()
  })
  it('an older answer that comes in late does not bring the form back or keep the old plan', async () => {
    await settings()
    await act(async () => { setGateSnapshot({ ...snap(PLUS), fetchedAt: Date.now() + 5_000 }) })
    expect(screen.getByTestId('plan-name').textContent).toBe('Plus')
  })
  it('text, files and tabs that were not sent do not follow to signed out or to another account', () => {
    setGateSnapshot(snap(), true)
    patchPrefs('c1', { draft: 'Look up the weather', files: [{ id: 'f' }] as never, attachments: [{ tabId: 't' }] as never, selection: { text: 'x' } as never })
    patchPrefs('c2', { draft: 'Another chat' })
    setGateSnapshot(snap({ signedIn: false }), true)
    const p = appStore.get().prefs
    expect([p.c1!.draft, p.c1!.files, p.c1!.attachments, p.c1!.selection, p.c2!.draft]).toEqual(['', [], [], undefined, ''])
    patchPrefs('c1', { draft: 'typed before signing in' })
    setGateSnapshot(snap({ userId: 'u2' }), true)
    expect(appStore.get().prefs.c1!.draft).toBe('typed before signing in') // it starts by itself after signing in
    patchPrefs('c1', { draft: 'of u2' })
    setGateSnapshot({ ...snap({ userId: 'u3' }), fetchedAt: Date.now() + 1 }, true)
    expect(appStore.get().prefs.c1!.draft).toBe('')
  })
  it('the same account read again keeps what is being typed', () => {
    setGateSnapshot(snap(), true)
    patchPrefs('c1', { draft: 'half a sen' })
    setGateSnapshot({ ...snap(PLUS), fetchedAt: Date.now() + 1 }, true)
    expect(appStore.get().prefs.c1!.draft).toBe('half a sen')
  })
  it('a closed payment line and a put-away "no credits" card of one account are open again for the next', async () => {
    const out = { more: { guardCredits: { limit: 400, used: 400, held: 0, left: 0, factor: 20, periodStart: 1, periodEnd: END } } }
    setGateSnapshot(snap(out), true)
    render(<TaskGateCards chatId="c1" busy={false} />)
    await press('See plans')
    expect(screen.queryByTestId('no-tasks-left')).toBeNull()
    await act(async () => { setGateSnapshot({ ...snap({ ...out, userId: 'u2' }), fetchedAt: Date.now() + 1 }, true) })
    expect(screen.getByTestId('no-tasks-left')).toBeInTheDocument()
    cleanup()
    const failed = snap({ ...unpaid, userId: 'u2' })
    await act(async () => { setGateSnapshot({ ...failed, fetchedAt: Date.now() + 2 }, true); dismissNote(paymentNoteOf(failed, [])!.key) })
    render(<LowTasksLine />)
    expect(screen.queryByTestId('payment-note')).toBeNull()
    await act(async () => { setGateSnapshot({ ...snap({ ...unpaid, userId: 'u3' }), fetchedAt: Date.now() + 3 }, true) })
    expect(screen.getByTestId('payment-note')).toBeInTheDocument()
  })
})

describe('the server cannot be reached', () => {
  it('one key that waits does not switch the others off', async () => {
    state = server(PLUS)
    answers['account.restore'] = never
    await settings()
    await press('Check again')
    expect(screen.getByRole('button', { name: 'Check again' })).toHaveAttribute('aria-busy', 'true')
    for (const name of ['Manage billing', 'Open', 'Sign out', 'Switch to Pro', 'Export my data']) for (const key of screen.getAllByRole('button', { name })) expect(key, name).toBeEnabled()
  })
  it('the key pressed last is the one that answers: a late failure of the first says nothing', async () => {
    state = server(PLUS)
    let fail!: (e: unknown) => void
    answers['account.restore'] = () => new Promise((_, reject) => { fail = reject })
    await settings()
    await press('Check again')
    await press('Open')
    expect(calls).toContain('account.portal')
    await act(async () => { fail(new IpcError('No.', 'NETWORK')) })
    expect(screen.queryByRole('alert')).toBeNull()
  })
  it('a call that is never answered ends in the calm line with Try again, and the switched-off keys have their reason', async () => {
    vi.useFakeTimers()
    state = server(PLUS)
    await settings()
    answers['account.restore'] = never
    answers['account.refresh'] = never
    answers['account.state'] = never
    await press('Check again')
    await act(async () => { await vi.advanceTimersByTimeAsync(12_000) })
    expect(cardText()).toContain('Acira cannot be reached.')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Check again' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeEnabled()
    expect(screen.getByTestId('plans-offline')).toBeInTheDocument()
  })
  it('"Try again" shows that it is trying', async () => {
    state = { ...server(PLUS), reachable: false, fromCache: true }
    await settings()
    answers['account.refresh'] = never
    await press('Try again')
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveAttribute('aria-busy', 'true')
  })
  it('Upgrade without an answer says that Acira cannot be reached, not that the checkout has a problem', () => {
    expect(startRefusedText('NETWORK')).toBe('Acira cannot be reached.')
    expect(startRefusedText('billing_error')).toBe('Checkout did not open. Try again in a minute.')
  })
})

describe('the words', () => {
  it('the cancelled plan does not name a button of Stripe\'s page', async () => {
    state = server({ ...PLUS, billing: { cancelAtPeriodEnd: true, endsAt: new Date(END).toISOString() } })
    await settings()
    expect(cardText()).toContain('To keep it, reactivate it in billing.')
    expect(cardText()).not.toContain('Renew')
  })
  it('"Check again" on a plan that was already right says it is up to date; a plan it brought says so', async () => {
    state = server(PLUS)
    answers['account.restore'] = () => ({ ...state, fetchedAt: Date.now(), billing: { ...(state.billing as object), reconcile: { ran: true, outcome: 'applied' } } })
    await settings()
    await press('Check again')
    expect(screen.getByTestId('account-notice').textContent).toBe('Your plan is up to date.')
    cleanup()
    state = server()
    await act(async () => { setGateSnapshot({ ...snap(), fetchedAt: Date.now() + 1 }, true) })
    answers['account.restore'] = () => { state = server(PLUS); return { ...state, fetchedAt: Date.now() + 2, billing: { ...(state.billing as object), reconcile: { ran: true, outcome: 'applied' } } } }
    await settings()
    await press('Check again')
    expect(screen.getByTestId('account-notice').textContent).toBe('Found your payment. You are on Plus.')
  })
})

describe('the result of a payment is a line, not something over the page', () => {
  const pay = async () => { startWatch('checkout', snap(), 'plus'); await act(async () => { setGateSnapshot({ ...snap(PLUS), fetchedAt: Date.now() + 1 }, true) }) }
  it('Settings is open but its card is not drawn yet: the result waits for the card, however long it takes', async () => {
    vi.useFakeTimers()
    appStore.set(s => ({ ...s, surface: 'settings' }))
    setGateSnapshot(snap(), true)
    await pay()
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(toast()).toBeUndefined()
    state = server(PLUS)
    await settings()
    expect(screen.getByTestId('plan-sentence').textContent).toContain('You are on Plus.')
    expect(toast()).toBeUndefined()
  })
  it('in the panel it is a line above the message box, which can be closed', async () => {
    setGateSnapshot(snap(), true)
    render(<LowTasksLine />)
    await pay()
    expect(screen.getByTestId('payment-result').textContent).toContain('You are on Plus.')
    expect(toast()).toBeUndefined()
    await press(/dismiss|close|hide/i)
    expect(screen.queryByTestId('payment-result')).toBeNull()
  })
  it('"You are on Plus" goes when the plan has ended: never next to "Your paid plan ended."', async () => {
    setGateSnapshot(snap(), true)
    render(<LowTasksLine />)
    await pay()
    await act(async () => { setGateSnapshot({ ...snap({ status: 'canceled' }), fetchedAt: Date.now() + 2 }, true) })
    expect(screen.queryByTestId('payment-result')).toBeNull()
    cleanup()
    await pay()
    state = server(PLUS)
    await settings()
    await act(async () => { state = server({ status: 'canceled' }); setGateSnapshot({ ...snap({ status: 'canceled' }), fetchedAt: Date.now() + 9 }, true) })
    expect(cardText()).not.toContain('You are on Plus')
  })
  it('after a cancel or a change the card says it once, not twice', async () => {
    state = server(PLUS)
    setGateSnapshot(snap(PLUS), true)
    await settings()
    startWatch('portal', snap(PLUS))
    const end = { ...PLUS, billing: { cancelAtPeriodEnd: true, endsAt: new Date(END).toISOString() } }
    await act(async () => { state = server(end); setGateSnapshot({ ...snap(end), fetchedAt: Date.now() + 1 }, true) })
    expect(cardText().match(/You keep/g)).toHaveLength(1)
    expect(screen.queryByTestId('plan-result')).toBeNull()
  })
  it('a payment finished while Acira was closed is still said, once; an abandoned page shows no waiting line', async () => {
    setGateSnapshot(snap(), true)
    startWatch('checkout', snap(), 'plus')
    restoreWatchForTests() // a new start of the app
    expect(checkoutStore.get().watch).not.toBeNull()
    expect(waitViewOf(snap(), checkoutStore.get())).toBeNull()
    accountGateStore.set(s => ({ ...s, snapshot: null }))
    render(<LowTasksLine />)
    await act(async () => { setGateSnapshot(snap({ signedIn: false }), true) }) // the first read, before the sign-in was loaded
    await act(async () => { setGateSnapshot(snap(PLUS), true) })
    expect(screen.getByTestId('payment-result').textContent).toContain('You are on Plus.')
    restoreWatchForTests()
    expect(checkoutStore.get().watch).toBeNull()
  })
})

describe('small things', () => {
  it('at the limit another try answers again: the card is new, so it is seen and read out once more', async () => {
    setGateSnapshot(snap({ more: { guardCredits: { limit: 400, used: 400, held: 0, left: 0, factor: 20, periodStart: 1, periodEnd: END } } }), true)
    render(<TaskGateCards chatId="c1" busy={false} />)
    const first = screen.getByTestId('no-tasks-left')
    await act(async () => { showNoneLeft() })
    expect(screen.getByTestId('no-tasks-left')).not.toBe(first)
  })
  it('the open buy step has two keys, Continue then Cancel under it (PLANS polish), and the key above is out of the way; Cancel gives the focus back', async () => {
    await settings()
    const upgrade = screen.getByRole('button', { name: /Upgrade to Plus/ })
    await act(async () => { fireEvent.click(upgrade) })
    const step = screen.getByTestId('buy-step')
    expect([...step.querySelectorAll('.ap-acc-step__keys button')].map(b => b.textContent)).toEqual(['Continue to payment', 'Cancel'])
    expect(step.querySelector('.ap-acc-step__keys')!.firstElementChild).toBe(document.activeElement)
    expect(step.closest('.ap-plan-card')).toHaveAttribute('data-open', 'true') // PLANS: the card that was pressed
    await press('Cancel')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /Upgrade to Plus/ }))
  })
})
