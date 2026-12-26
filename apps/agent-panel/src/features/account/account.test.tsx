// @vitest-environment jsdom
// RULED 13 Dec 2026 (CREDITUI1, founder): the allowance is counted in credits; the signed-out allowance line says credits and the about-N-tasks figure
// SPDX-License-Identifier: AGPL-3.0-only
// Stream P panel: model (money, meter, plan text), Plan & usage, first-run account card, registry slots.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRegistry } from '../../app/registry'
import { IpcError, setIpcForTests, type IpcClient } from '../../ipc/client'
import { AccountConnect } from './AccountConnect'
import { planCardView } from './billing'
import { resetGateForTests } from './gate'
import { PlanSection } from './PlanSection'
import { PlansPage } from './PlansPage'
import { feature } from './index'
import { accountMode, canUseIncludedAi, formatUsd, initialSnapshot, meterView, normalizeSnapshot, type AccountSnapshot } from './model'

const UTC = 'UTC'
const DEC10 = Date.UTC(2026, 11, 10, 12)

const snap = (over: Omit<Partial<AccountSnapshot>, 'account'> & { account?: Partial<AccountSnapshot['account']> } = {}): AccountSnapshot => {
  const base = initialSnapshot()
  return { ...base, ...over, account: { ...base.account, ...(over.account ?? {}) } }
}
const free = (over: Partial<AccountSnapshot> = {}) => snap({ account: { signedIn: true, userId: 'u1', emailMasked: 'j***@example.com' }, billing: { subscribedPlan: 'free', cancelAtPeriodEnd: false, canManageBilling: false, plansAvailable: ['pro', 'team'] }, ...over })
const pro = (used: number, over: Partial<AccountSnapshot> = {}): AccountSnapshot => snap({
  account: { signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan: 'pro', status: 'active', periodEnd: DEC10, creditsTotalMicro: 15_000_000, creditsUsedMicro: used },
  entitlements: { includedAi: true, maxParallelWorkers: 3, schedules: true, phone: true, externalAgents: true },
  credits: { totalMicro: 15_000_000, usedMicro: used, reservedMicro: 0, remainingMicro: 15_000_000 - used, periodStart: Date.UTC(2026, 10, 10), periodEnd: DEC10 },
  billing: { subscribedPlan: 'pro', cancelAtPeriodEnd: false, canManageBilling: true, plansAvailable: ['pro', 'team'] },
  fetchedAt: 1, ...over,
})
const offline = () => snap({ account: { offline: true }, reachable: false })

let state: AccountSnapshot
let invoke: ReturnType<typeof vi.fn>
const channels = () => invoke.mock.calls.map(c => c[0] as string)

beforeEach(() => {
  state = initialSnapshot()
  invoke = vi.fn(async (name: string) => {
    if (name === 'account.state' || name === 'account.refresh') return state
    return { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => { setIpcForTests(undefined); vi.useRealTimers(); resetGateForTests() })

describe('model', () => {
  it('formats credits as plain money', () => {
    expect([formatUsd(0), formatUsd(5), formatUsd(10_000), formatUsd(1_500_000), formatUsd(15_000_000)]).toEqual(['$0.00', '<$0.01', '$0.01', '$1.50', '$15.00'])
  })

  it('the meter reports percent used, what is left and when it resets, with low and out levels', () => {
    expect(meterView(pro(3_000_000), UTC)).toMatchObject({ percent: 20, level: 'ok', usedText: '$3.00', totalText: '$15.00', remainingText: '$12.00', resetText: 'Resets Dec 10' })
    expect(meterView(pro(14_000_000), UTC)?.level).toBe('low')
    expect(meterView(pro(15_000_000), UTC)).toMatchObject({ level: 'out', percent: 100, remainingText: '$0.00' })
    expect(meterView(free())).toBeNull()
    expect(meterView(pro(1_000_000, { credits: { totalMicro: 10, usedMicro: 20, reservedMicro: 5, remainingMicro: 0, periodStart: 0, periodEnd: 0 } }))?.percent).toBe(100)
  })

  // RULED 2026-12-23: PAY2 spec 3.1, the plan card's words (every state: billing.test.ts)
  it('describes each plan state in plain words', () => {
    expect(planCardView(pro(0), UTC)).toMatchObject({ name: 'Pro', word: 'Active', sentence: 'Renews Dec 10.' })
    expect(planCardView(pro(0, { account: { ...pro(0).account, status: 'trialing' } }), UTC)).toMatchObject({ word: 'Trial', sentence: 'Trial ends Dec 10.' })
    expect(planCardView(pro(0, { billing: { ...pro(0).billing!, cancelAtPeriodEnd: true } }), UTC)).toMatchObject({ word: 'Ends Dec 10', key: 'keep' })
    const pastDue = planCardView(pro(0, { account: { ...pro(0).account, status: 'past_due' }, billing: { ...pro(0).billing!, graceEndsAt: Date.UTC(2026, 10, 19, 12) } }), UTC)
    expect(pastDue).toMatchObject({ word: 'Payment failed', tone: 'bad' })
    expect(pastDue.sentence).toContain('Nov 19')
    expect(planCardView(free(), UTC)).toMatchObject({ name: 'Free' })
    expect(planCardView(free({ account: { ...free().account, status: 'canceled' } }), UTC).sentence).toBe('Your paid plan ended.')
  })

  it('INS2: an insider (plan stays free, the server says insider) shows Insider and the allowance, never Free; a normalised snapshot keeps the flag', () => {
    const ins = free({ account: { ...free().account, insider: true }, tasks: { limit: 500, used: 3, running: 0, remaining: 497, periodStart: 0, periodEnd: DEC10 } })
    // RULED 2026-12-23: PAY2: the allowance sentence is in credits, with the server's number
    const v = planCardView({ ...ins, guardCredits: { limit: 10_000, used: 0, held: 0, left: 10_000, factor: 20, periodStart: 0, periodEnd: DEC10 } }, UTC)
    expect(v).toMatchObject({ name: 'Insider', state: 'insider' })
    expect(v.sentence).toBe('10,000 credits a month with your Insider key.')
    expect(`${v.name} ${v.word ?? ''} ${v.sentence}`).not.toMatch(/Free/)
    expect(planCardView(free({ account: { ...free().account, insider: false } }), UTC).name).toBe('Free')
    expect(normalizeSnapshot({ ...ins, account: { ...ins.account } }).account.insider).toBe(true)
    expect(normalizeSnapshot({ ...free(), account: { ...free().account, insider: 'yes' } }).account.insider).toBeUndefined()
  })

  it('knows the mode and whether included AI can run', () => {
    expect([accountMode(offline()), accountMode(initialSnapshot()), accountMode(free()), accountMode(pro(0))]).toEqual(['offline', 'signed-out', 'free', 'paid'])
    expect(canUseIncludedAi(pro(0))).toBe(true)
    expect(canUseIncludedAi(pro(15_000_000))).toBe(false)
    expect(canUseIncludedAi(free())).toBe(false)
    expect(canUseIncludedAi(offline())).toBe(false)
  })

  it('treats anything unexpected from main as a quiet Free state', () => {
    expect(normalizeSnapshot(null)).toEqual(initialSnapshot())
    expect(normalizeSnapshot({ account: { plan: 'platinum', status: 'active' } })).toEqual(initialSnapshot())
    const ok = normalizeSnapshot({ ...pro(1_000_000), extra: 'ignored', authProviders: ['google', 'myspace'] })
    expect(ok.account.plan).toBe('pro')
    expect(ok.authProviders).toEqual(['google'])
    expect(ok.entitlements.maxParallelWorkers).toBe(3)
    expect(normalizeSnapshot({ account: { plan: 'free', status: 'none' }, entitlements: { maxParallelWorkers: 0 } }).entitlements.maxParallelWorkers).toBe(1)
    expect(normalizeSnapshot({ account: { plan: 'free', status: 'none' }, entitlements: { schedules: true, maxSchedules: 3.7 } }).entitlements.maxSchedules).toBe(3)
    expect(normalizeSnapshot({ ...pro(0) }).entitlements).not.toHaveProperty('maxSchedules')
  })
})

describe('Plan & usage', () => {
  it('offline build: says so, no sign-in, no upgrade, Free is complete', async () => {
    state = offline()
    render(<><PlanSection /><PlansPage /></>)
    expect(await screen.findByText(/free while in beta/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /sign-in link/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Upgrade/ })).toBeNull()
    expect(screen.queryByText('Every safety feature is included on every plan.')).toBeNull() // no plan table for a plan nobody can buy yet
  })

  // RULED 13 Dec 2026 (INS5): sign-in is e-mail + password; the code box belongs to sign-up confirmation and password reset (see signup.test.tsx).
  it('signed out: sends the e-mail and password through main, and a sign-up shows the code box with a way back', async () => {
    state = initialSnapshot()
    render(<><PlanSection /><PlansPage /></>)
    fireEvent.click(await screen.findByRole('button', { name: 'New to Acira? Create an account' }))
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: ' jordan@example.com ' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'plum-kettle-lantern-92' } })
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'plum-kettle-lantern-92' } }) // RULED 13 Dec 2026 (INS14, founder)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create account' })) })
    expect(invoke).toHaveBeenCalledWith('account.signIn', { kind: 'create', email: 'jordan@example.com', password: 'plum-kettle-lantern-92' })
    expect(await screen.findByText('We sent a 6-digit code to jordan@example.com.')).toBeInTheDocument()
    // RULED 14 Dec 2026 (design lead, SMOOTH-LIST row 39, ACCT-ID6): one Back on the code screen, top left; "Use a different email" is gone.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Back' })) })
    expect(channels()).toContain('account.cancelSignIn')
  })

  it('offers provider buttons only when the build enables them', async () => {
    state = { ...initialSnapshot(), authProviders: ['google'] }
    render(<><PlanSection /><PlansPage /></>)
    fireEvent.click(await screen.findByRole('button', { name: 'Continue with Google' })) // RULED 13 Dec 2026 (the team, LAYOUT1): one verb on one screen, "Continue with {provider}" on sign-in and create accounting
    expect(invoke).toHaveBeenCalledWith('account.signIn', { kind: 'oauth', provider: 'google' })
    expect(screen.queryByRole('button', { name: /GitHub/ })).toBeNull()
  })

  it('shows a failed sign-in as plain words', async () => {
    invoke.mockImplementation(async (name: string) => {
      if (name === 'account.signIn') throw new Error('Too many sign-in e-mails. Wait a minute and try again.')
      return state
    })
    render(<><PlanSection /><PlansPage /></>)
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'a@b.co' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'plum-kettle-lantern-92' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' })) // RULED 13 Dec 2026 (INS5): password sign-in
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many sign-in e-mails')
  })

  it('INS3: an e-mail with no Acira account shows the plain sentence and no longer promises a free account', async () => {
    invoke.mockImplementation(async (name: string) => {
      if (name === 'account.signIn') throw new IpcError("There is no Acira account with this e-mail address. Create your Acira account first in the browser's Settings, under Account, then sign in here with the same e-mail.", 'NO_ACCOUNT')
      return state
    })
    render(<PlanSection />)
    expect(await screen.findByText(/free account|credits a month/i)).toBeInTheDocument()
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'a@b.co' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'plum-kettle-lantern-92' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' })) // RULED 13 Dec 2026 (INS5): password sign-in
    expect(await screen.findByRole('alert')).toHaveTextContent('no Acira account with this e-mail')
    expect(screen.getByText(/created in the browser, not here/)).toBeInTheDocument()
    expect(screen.queryByText(/credits a month/i)).toBeNull()
  })

  it('Free and signed in: Upgrade opens Stripe through main, then the page moves to Pro by itself', async () => {
    state = free()
    render(<><PlanSection /><PlansPage /></>)
    // RULED 2026-12-23: PAY2 spec 3.2: Upgrade opens the price and terms line first, "Continue to payment" opens Stripe; the waiting line has its own words
    expect(await screen.findByTestId('plan-name')).toHaveTextContent('Free')
    expect(screen.getByTestId('plans-table')).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Upgrade to Pro, $15 a month' })) })
    expect(channels()).not.toContain('account.upgrade')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue to payment' })) })
    expect(invoke).toHaveBeenCalledWith('account.upgrade', { plan: 'pro' })
    expect(await screen.findByText(/Finish paying in the open tab/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Upgrade to Pro, $15 a month' })).toBeDisabled()
    state = pro(0) // the webhook landed; the window regains focus
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(await screen.findByText('Active')).toBeInTheDocument()
    expect(screen.queryByText(/Finish paying/)).toBeNull()
    expect(screen.getByRole('progressbar', { name: 'Included AI used' })).toHaveAttribute('aria-valuenow', '0')
  })

  it('Pro: plan, renewal, meter, Manage billing, entitlements', async () => {
    state = { ...pro(3_000_000), plans: { free: { limits: { credits: 400, devices: 2, helpers: 1, schedules: 3 } }, plus: { limits: { credits: 10000, devices: 3, helpers: 2, schedules: null } }, pro: { limits: { credits: 40000, devices: 5, helpers: 3, schedules: null } } } } as never // the per-plan limits as the entitlements answer carries them
    render(<><PlanSection /><PlansPage /></>)
    expect(await screen.findByTestId('plan-name')).toHaveTextContent('Pro')
    expect(screen.getByRole('progressbar', { name: 'Included AI used' })).toHaveAttribute('aria-valuenow', '20')
    expect(screen.getByText('$3.00 of $15.00 used')).toBeInTheDocument()
    expect(screen.getByText('$12.00 left')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Upgrade to Pro/ })).toBeNull()
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Manage billing' })[0]!) }) // the plan card's, and the Plans page's beside Cancel plan
    expect(invoke).toHaveBeenCalledWith('account.portal', undefined)
    // RULED 2026-12-23: PAY2 spec 3.1: "What your plan includes" is gone, its true lines are in the plans card
    expect(screen.queryByText('What your plan includes')).toBeNull()
    // PLANS (24 Dec 2026): the Plans page's card says it line by line
    expect(screen.getByTestId('plan-line-pro')).toHaveTextContent('5 computers')
    expect(screen.getByTestId('plan-line-pro')).toHaveTextContent('Unlimited schedules')
    expect(screen.getByTestId('plan-line-pro').textContent).not.toMatch(/helper|at once|at a time/) // PLANS truth: helpers are capped only for an included AI, which no plan has
  })

  it('credits used up: a clear message with the reset date and a way to add your own key', async () => {
    state = pro(15_000_000)
    render(<><PlanSection /><PlansPage /></>)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('You have used all of your included AI for this period.')
    expect(alert).toHaveTextContent(/Resets/)
    expect(screen.getByRole('button', { name: 'Add your own key' })).toBeInTheDocument()
  })

  it('running low shows a warning, not an alert', async () => {
    state = pro(14_000_000)
    render(<><PlanSection /><PlansPage /></>)
    expect(await screen.findByText(/You are running low/)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('unreachable cloud: banner with the last known plan, BYO keeps working', async () => {
    state = { ...pro(0), reachable: false, fromCache: true }
    render(<><PlanSection /><PlansPage /></>)
    // RULED 2026-12-23: PAY2: said once, in the plan card
    // RULED 2026-12-23: PAY10: the plans card says it too, above the keys it switches off, so the sentence of the plan card is looked up by its end
    expect(await screen.findByText(/Showing your last known plan/)).toHaveTextContent('Acira cannot be reached.')
    expect(screen.getByTestId('plan-name')).toHaveTextContent('Pro')
  })

  it('payment failed shows what to do', async () => {
    state = pro(0, { account: { ...pro(0).account, status: 'past_due' } })
    render(<PlanSection />)
    expect(await screen.findByText('Payment failed')).toBeInTheDocument()
    // RULED 2026-12-23: PAY2: the sentence, and Update card is the key itself
    expect(screen.getByText('Your card was not charged.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Update card' })).toBeInTheDocument()
  })

  it('sign out goes through main and returns to the signed-out card', async () => {
    state = pro(0)
    render(<><PlanSection /><PlansPage /></>)
    await screen.findByTestId('plan-name')
    state = initialSnapshot()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign out' })) })
    expect(channels()).toContain('account.signOut')
    // RULED 2026-12-24: the signed-out form has one heading, its own; the second one above it is gone (here and in the three tests that wait for it)
    expect(await screen.findByText("Sign in to Acira")).toBeInTheDocument()
  })

  it('polls faster only while a sign-in is waiting', async () => {
    vi.useFakeTimers()
    state = { ...initialSnapshot(), signInPending: true }
    render(<><PlanSection /><PlansPage /></>)
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    const before = invoke.mock.calls.length
    state = pro(0)
    await act(async () => { await vi.advanceTimersByTimeAsync(2600) })
    expect(invoke.mock.calls.length).toBeGreaterThan(before)
    expect(screen.getByText('Active')).toBeInTheDocument()
  })

  it('without the agent bridge the panel shows the quiet signed-out state instead of failing', async () => {
    setIpcForTests({ available: false, invoke: (async () => { throw new Error('The agent is not available in this window.') }) as unknown as IpcClient['invoke'] })
    render(<><PlanSection /><PlansPage /></>)
    expect(await screen.findByText('Sign in to Acira')).toBeInTheDocument()
  })

  // RULED 11 Dec 2026 by the team: accounts are required, so the signed-out card never says Free works without one; it says what Free includes after sign-in (the number is the plan table's)
  it('the signed-out card says Free includes the monthly tasks after sign-in, not that it works without an account', async () => {
    setIpcForTests({ available: false, invoke: (async () => { throw new Error('The agent is not available in this window.') }) as unknown as IpcClient['invoke'] })
    render(<><PlanSection /><PlansPage /></>)
    await screen.findByText('Sign in to Acira')
    const text = document.body.textContent ?? ''
    // RULED 13 Dec 2026 (INS6): the allowance line is SIGNUP1's "Free includes 400 credits a month, about 20 ordinary tasks." (the Insider half only with an insider certificate)
    expect(text).toContain('Free includes 400 credits a month, about 20 ordinary tasks.')
    expect(text).not.toMatch(/Insiders get/)
    expect(text).not.toMatch(/without an account/i)
  })
})

describe('first-run account card', () => {
  it('offline: says so, offers Use your own key, never calls onConnected', async () => {
    state = offline()
    const onConnected = vi.fn()
    render(<><div className="ap-firstrun"><button role="radio" aria-checked="true">Claude</button></div><AccountConnect onConnected={onConnected} /></>)
    expect(await screen.findByText(/free while in beta/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Use your own key' }))
    expect(screen.getByRole('radio', { name: 'Claude' })).toHaveFocus()
    expect(onConnected).not.toHaveBeenCalled()
  })

  it('signed out: sign-in form plus a way to use your own key', async () => {
    render(<AccountConnect onConnected={vi.fn()} />)
    expect(await screen.findByLabelText('Email')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Use your own key instead' })).toBeInTheDocument()
  })

  it('Free: says what is next, offers Use your own key, sells nothing, does not connect', async () => {
    state = free()
    const onConnected = vi.fn()
    render(<AccountConnect onConnected={onConnected} />)
    // RULED 2026-12-23: PAY2 spec 3.7: no word about included AI while it is off, and nothing is sold in the first-run card
    expect(await screen.findByText('You are signed in. Choose your AI next.')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/included AI/i)
    expect(screen.queryByRole('button', { name: /Upgrade/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Use your own key' })).toBeInTheDocument()
    expect(onConnected).not.toHaveBeenCalled()
  })

  it('Pro with credits: connects exactly once', async () => {
    state = pro(1_000_000)
    const onConnected = vi.fn()
    const { rerender } = render(<AccountConnect onConnected={onConnected} />)
    expect(await screen.findByText(/Included AI is on/)).toBeInTheDocument()
    await waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1))
    rerender(<AccountConnect onConnected={onConnected} />)
    expect(onConnected).toHaveBeenCalledTimes(1)
  })

  it('Pro with no credits left does not connect and says why', async () => {
    state = pro(15_000_000)
    const onConnected = vi.fn()
    render(<AccountConnect onConnected={onConnected} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('used all of your included AI')
    expect(onConnected).not.toHaveBeenCalled()
  })
})

describe('registry', () => {
  it('registers the accountConnect slot and a Plan & usage settings section', () => {
    const reg = buildRegistry({ account: { feature } })
    expect(reg.accountConnect).toBeTypeOf('function')
    expect(reg.settings.map(s => s.id)).toContain('plan')
    // PLANS (24 Dec 2026): Plan & usage, and the Plans page it leads to
    const sections = Array.isArray(feature.settings) ? feature.settings : [feature.settings]
    expect(sections.find(x => x?.id === 'plan')?.title).toBe('Plan & usage')
    expect(sections.find(x => x?.id === 'plans')?.title).toBe('Plans')
  })
})
