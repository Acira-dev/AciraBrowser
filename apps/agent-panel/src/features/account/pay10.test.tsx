// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PAY10: what the third real payment run found. A renewal paid with a card that was not saved still needs a new card on file; a server that is gone is said above every key it switches off, and Try again
// answers each press; nothing of the account or the plan floats over the page.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IpcError, setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { signOutEverywhere } from './actions'
import { planCardView } from './billing'
import { resetCheckoutForTests } from './checkout'
import { resetGateForTests, setGateSnapshot } from './gate'
import { resetNotesForTests } from './limitNote'
import { normalizeSnapshot, type AccountSnapshot } from './model'
import { PlanSection } from './PlanSection'
import { PlansPage } from './PlansPage'
import { LowTasksLine, SignInFirst, TaskGateCards } from './TaskGateCards'

const DAY = 86_400_000
type Over = { userId?: string; signedIn?: boolean; plan?: string; status?: string; billing?: object; more?: object }
const server = (over: Over = {}): Record<string, unknown> => {
  const plan = over.plan ?? 'free'
  const status = over.status ?? (plan === 'free' ? 'none' : 'active')
  const signedIn = over.signedIn ?? true
  return {
    account: { signedIn, userId: signedIn ? over.userId ?? 'u1' : undefined, emailMasked: signedIn ? 'j***@example.com' : undefined, plan, status, creditsTotalMicro: 0, creditsUsedMicro: 0, offline: false },
    entitlements: { includedAi: false, maxParallelWorkers: 1, schedules: true, phone: true, externalAgents: true },
    billing: { status, subscribedPlan: plan, cancelAtPeriodEnd: false, canManageBilling: plan !== 'free', plansAvailable: ['plus', 'pro'], ...over.billing },
    fetchedAt: signedIn ? Date.now() : 0, reachable: true, fromCache: false, ...over.more,
  }
}
const snap = (over: Over = {}): AccountSnapshot => normalizeSnapshot(server(over))
const toast = () => appStore.get().toast?.text
const PLUS = { plan: 'plus', status: 'active' } as const
const PRO = { plan: 'pro', status: 'active' } as const
const RENEWS = Date.now() + 20 * DAY
const STALE: Over = { ...PLUS, billing: { renewsAt: RENEWS, amount: 500, currency: 'usd', cardNeedsUpdate: true } }
const CARD_LINE = 'The card on file still needs updating. It did not work last time.'
const GONE = { reachable: false, fromCache: true }
const SIGNED_OUT = 'Signed out. Your Pro plan stays active.'

let state: Record<string, unknown>
let calls: Array<[string, unknown]>
let answers: Record<string, (p?: unknown) => unknown>
beforeEach(() => {
  localStorage.clear()
  resetGateForTests(); resetCheckoutForTests(); resetNotesForTests()
  appStore.set(s => ({ ...s, toast: undefined, surface: 'side', chatId: 'c1', prefs: {} }))
  state = server()
  calls = []
  answers = { 'account.signOut': () => { state = server({ signedIn: false }); return { ok: true } } }
  const invoke = vi.fn(async (name: string, payload?: unknown) => {
    calls.push([name, payload])
    if (answers[name]) return answers[name]!(payload)
    if (name === 'account.state' || name === 'account.refresh') return { ...state, ...((state.account as { signedIn: boolean }).signedIn ? { fetchedAt: Date.now() } : {}) }
    if (name === 'account.info') return { configured: true, legal: {}, authProviders: [] }
    return { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => { cleanup(); vi.useRealTimers(); setIpcForTests(undefined); resetGateForTests(); resetCheckoutForTests() })

const settings = async () => { appStore.set(s => ({ ...s, surface: 'settings' })); await act(async () => { render(<><PlanSection /><PlansPage /></>) }) }
const press = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }
const noAnswer = () => { throw new IpcError('No.', 'NETWORK') }
const above = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

describe('the card on file still needs updating', () => {
  it('the plan card says so in one calm line beside the renewal, and its key opens the card page', async () => {
    state = server(STALE)
    await settings()
    const row = screen.getByTestId('plan-sentence')
    expect(row.textContent).toContain('Renews')
    expect(row.textContent).toContain(CARD_LINE)
    expect(screen.queryByText('Payment failed')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Manage billing' })).toBeNull()
    await act(async () => { fireEvent.click(within(row).getByRole('button', { name: 'Update card' })) }) // the plan card's own (the Plans page has one too)
    expect(calls.find(([n]) => n === 'account.portal')?.[1]).toMatchObject({ flow: 'update_card' })
  })
  it('in the panel it is a line above the message box, which stays away once it is closed', async () => {
    setGateSnapshot(snap(STALE), true)
    render(<LowTasksLine />)
    expect(screen.getByTestId('payment-note').textContent).toContain(CARD_LINE)
    expect(screen.getByRole('button', { name: 'Update card' })).toBeInTheDocument()
    await press(/dismiss|close|hide/i)
    expect(screen.queryByTestId('payment-note')).toBeNull()
  })
  it('only the server says it: never from anything but `true`, and never over a plan that is failed or ending', () => {
    for (const v of ['true', 1, {}, null]) expect(planCardView(snap({ ...PLUS, billing: { cardNeedsUpdate: v } })).help).toBeUndefined()
    expect(planCardView(snap({ ...PLUS, billing: { cardNeedsUpdate: true, cancelAtPeriodEnd: true } })).help).toBeUndefined()
    expect(planCardView(snap({ plan: 'plus', status: 'past_due', billing: { cardNeedsUpdate: true } })).help).toBeUndefined()
    expect(planCardView(snap(STALE))).toMatchObject({ key: 'card', tone: 'neutral' })
  })
})

describe('the server cannot be reached', () => {
  it('every key that is switched off stands under the line that says why, in both cards', async () => {
    state = server({ more: GONE })
    await settings()
    const line = screen.getByTestId('plans-offline')
    expect(line).toHaveTextContent('Acira cannot be reached.')
    expect(above(line, screen.getByTestId('plan-line-free'))).toBe(true)
    const off = screen.getAllByRole('button').filter(b => (b as HTMLButtonElement).disabled)
    expect(off.map(b => b.textContent)).toEqual(['Check again', 'Choose Plus', 'Choose Pro']) // PLANS: the Plans page's keys
    for (const b of off) {
      const why = document.getElementById(b.getAttribute('aria-describedby') ?? '')
      expect(why, b.textContent ?? '').toHaveTextContent('Acira cannot be reached.')
      expect(above(why!, b)).toBe(true)
    }
  })
  it('Try again answers at once and, when nothing changed, says so; a second press does the same again', async () => {
    vi.useFakeTimers()
    state = server({ ...PLUS, more: GONE })
    await settings()
    const row = () => screen.getByTestId('plan-sentence').textContent
    for (let i = 0; i < 2; i++) {
      await press('Try again')
      expect(row()).toContain('Checking...')
      expect(row()).not.toContain('Still not reachable.')
      expect(screen.getByRole('button', { name: 'Try again' })).toHaveAttribute('aria-busy', 'true')
      await act(async () => { await vi.advanceTimersByTimeAsync(300) })
      expect(row()).toContain('Checking...') // an answer that fails at once is still seen
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
      expect(row()).toContain('Acira cannot be reached.')
      expect(row()).toContain('Still not reachable.')
      expect(screen.getByRole('button', { name: 'Try again' })).not.toHaveAttribute('aria-busy')
    }
  })
  it('the server is back: both lines go, and a later outage does not start with "Still"', async () => {
    vi.useFakeTimers()
    state = server({ ...PLUS, more: GONE })
    await settings()
    await press('Try again')
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    state = server(PLUS)
    await press('Try again')
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(document.body.textContent).not.toMatch(/reach(ed|able)/)
    await act(async () => { setGateSnapshot({ ...snap({ ...PLUS, more: GONE }), fetchedAt: Date.now() + 5 }, true) })
    expect(screen.getByTestId('plan-sentence').textContent).toContain('Acira cannot be reached.')
    expect(screen.getByTestId('plan-sentence').textContent).not.toContain('Still not reachable.')
  })
})

describe('nothing of the account floats over the page', () => {
  it('signed out on the plan card: a line where the sign-in form is, gone when somebody signs in', async () => {
    state = server(PRO)
    await settings()
    await press('Sign out')
    expect(screen.getByTestId('account-gone')).toHaveTextContent(SIGNED_OUT)
    expect(toast()).toBeUndefined()
    await act(async () => { state = server({ userId: 'u2' }); setGateSnapshot(snap({ userId: 'u2' }), true) })
    expect(document.body.textContent).not.toContain(SIGNED_OUT)
    await act(async () => { state = server({ signedIn: false }); setGateSnapshot(snap({ signedIn: false }), true) })
    expect(document.body.textContent).not.toContain(SIGNED_OUT) // it was about the one before
  })
  it('signed out from the menu of the panel: the same line on the form in the panel', async () => {
    state = server(PRO)
    setGateSnapshot(snap(PRO), true)
    await act(async () => { await signOutEverywhere() })
    await act(async () => { render(<SignInFirst />) })
    expect(screen.getByTestId('account-gone')).toHaveTextContent(SIGNED_OUT)
    expect(toast()).toBeUndefined()
  })
  it('"You\'re in." in the panel is a line above the message box, and never takes the place of a payment result', async () => {
    const credits = { guardCredits: { limit: 400, used: 0, held: 0, left: 400, factor: 20, periodStart: 1, periodEnd: Date.now() + DAY } }
    setGateSnapshot(snap({ signedIn: false }), true)
    render(<LowTasksLine />)
    await act(async () => { setGateSnapshot(snap({ more: credits }), true) })
    expect(screen.getByTestId('payment-result')).toHaveTextContent("You’re in. 400 credits this month.")
    expect(toast()).toBeUndefined()
  })
  it('a billing page that does not open says so on the line that was pressed', async () => {
    setGateSnapshot(snap(STALE), true)
    answers['account.portal'] = noAnswer
    render(<LowTasksLine />)
    await press('Update card')
    expect(screen.getByTestId('payment-note')).toHaveTextContent('Acira cannot be reached.')
    expect(toast()).toBeUndefined()
  })
  it('a switch to Pro that does not open says so on its own card', async () => {
    setGateSnapshot(snap({ ...PLUS, more: { guardCredits: { limit: 400, used: 400, held: 0, left: 0, factor: 20, periodStart: 1, periodEnd: Date.now() + DAY } } }), true)
    answers['account.upgrade'] = noAnswer
    render(<TaskGateCards chatId="c1" busy={false} />)
    await press('Switch to Pro')
    expect(screen.getByTestId('no-tasks-left')).toHaveTextContent('Acira cannot be reached.')
    expect(toast()).toBeUndefined()
  })
})
