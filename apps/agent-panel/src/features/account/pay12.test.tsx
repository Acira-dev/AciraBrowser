// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PAY12: "Switch to Plus" goes straight to the plan change, as "Switch to Pro" does; while the server says that new purchases are paused, one calm line takes the place of every key that buys.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../../app/registry'
import { IpcError, setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { resetCheckoutForTests } from './checkout'
import { resetGateForTests, setGateSnapshot } from './gate'
import { resetNotesForTests } from './limitNote'
import { EMPTY_LEGAL, normalizeSnapshot, withServerLinks } from './model'
import { resultLineStore, sayOnCard } from './payResult'
import { PlanSection } from './PlanSection'
import { PlansPage } from './PlansPage'
import { TaskGateCards } from './TaskGateCards'

const DAY = 86_400_000
const RENEWS = Date.now() + 20 * DAY
const PAUSED = 'New purchases are paused for a moment. Your plan is not affected.'
type Plan = 'free' | 'plus' | 'pro'
const raw = (plan: Plan, billing: object = {}, more: object = {}) => ({
  account: { signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan, status: plan === 'free' ? 'none' : 'active', creditsTotalMicro: 0, creditsUsedMicro: 0, offline: false },
  entitlements: { includedAi: false, maxParallelWorkers: 1, schedules: true, phone: true, externalAgents: true },
  billing: { status: plan === 'free' ? 'none' : 'active', subscribedPlan: plan, cancelAtPeriodEnd: false, canManageBilling: plan !== 'free', plansAvailable: ['plus', 'pro'], ...(plan === 'free' ? {} : { renewsAt: RENEWS, amount: 1500, currency: 'usd' }), ...billing },
  fetchedAt: Date.now(), reachable: true, fromCache: false, ...more,
})
let state: ReturnType<typeof raw>
let refusal: IpcError | null
let calls: Array<[string, unknown]>
const row = (plan: Plan) => document.querySelector(`[data-testid="plan-cards"] [data-plan="${plan}"]`)! // PLANS: the plan's card on the Plans page
const press = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }
const settings = async (next: ReturnType<typeof raw>) => {
  state = next
  setGateSnapshot(normalizeSnapshot(next), true)
  appStore.set(s => ({ ...s, surface: 'settings' }))
  await act(async () => { render(<><PlanSection /><PlansPage /></>) })
}

beforeEach(() => {
  localStorage.clear()
  resetGateForTests(); resetCheckoutForTests(); resetNotesForTests(); resultLineStore.set(null)
  setRegistryForTests(buildRegistry({}))
  appStore.set(s => ({ ...s, toast: undefined, surface: 'side', chatId: 'c1', prefs: {} }))
  refusal = null
  calls = []
  setIpcForTests({ available: true, invoke: vi.fn(async (name: string, payload: unknown) => {
    calls.push([name, payload])
    if (name === 'account.upgrade' && refusal) throw refusal
    return /^account\.(state|refresh)$/.test(name) ? { ...state, fetchedAt: Date.now() } : name === 'account.info' ? { configured: true, legal: {}, authProviders: [] } : { ok: true }
  }) as unknown as IpcClient['invoke'] })
})
afterEach(() => { cleanup(); setRegistryForTests(undefined); setIpcForTests(undefined); resetGateForTests(); resetCheckoutForTests(); resultLineStore.set(null) })

describe('"Switch to Plus" on Pro', () => {
  it('asks for the plan change itself, not for the first page of the billing page, and nothing says that a payment is awaited', async () => {
    await settings(raw('pro'))
    await press('Switch to Plus')
    expect(calls.filter(([n]) => n === 'account.upgrade' || n === 'account.portal')).toEqual([['account.upgrade', { plan: 'plus' }]])
    expect(document.body.textContent).not.toMatch(/Finish paying/)
  })

  it('confirmed: the plan card says from when, once', async () => {
    await settings(raw('pro'))
    await press('Switch to Plus')
    state = raw('pro', { pendingPlan: 'plus', pendingAt: RENEWS, amount: undefined, currency: undefined })
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(screen.getByTestId('plan-sentence').textContent).toMatch(/Plus/)
    expect(screen.getByTestId('plan-card')).toHaveAttribute('data-state', 'pending')
    expect(screen.queryByTestId('plan-result')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Switch to/ })).toBeNull()
  })

  it('refused: the way to the billing page stands under the row that was pressed', async () => {
    refusal = new IpcError('No.', 'ALREADY_SUBSCRIBED')
    await settings(raw('pro'))
    await press('Switch to Plus')
    expect(row('plus').querySelector('[role="alert"]')).not.toBeNull()
    expect([...row('plus').querySelectorAll('button')].map(b => b.textContent)).toContain('Manage billing')
  })
})

describe('a line on the plan card while the server is gone', () => {
  it('"cannot be reached" stands alone; the line comes back with the server', async () => {
    await settings({ ...raw('plus'), reachable: false, fromCache: true })
    await act(async () => { sayOnCard({ id: 1, userId: 'u1', text: "You’re in. 10,000 credits this month." }) })
    expect(screen.getByTestId('plan-sentence').textContent).toMatch(/cannot be reached/)
    expect(screen.queryByTestId('plan-result')).toBeNull()
    state = raw('plus')
    await act(async () => { setGateSnapshot(normalizeSnapshot(state), true); window.dispatchEvent(new Event('focus')) })
    expect(screen.getByTestId('plan-sentence').textContent).toMatch(/Renews/)
    expect(screen.getByTestId('plan-result').textContent).toBe("You’re in. 10,000 credits this month.")
  })
})

describe('signed out in Settings', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/features/account/account.css'), 'utf8')

  it('the form has one heading', async () => {
    state = { account: { signedIn: false }, reachable: true } as never
    setGateSnapshot(normalizeSnapshot(state), true)
    appStore.set(s => ({ ...s, surface: 'settings' }))
    await act(async () => { render(<PlanSection />) })
    expect(document.querySelector('input[type="email"]')).not.toBeNull()
    expect([...document.querySelectorAll('h3')].map(h => h.textContent).filter(t => /sign in/i.test(t ?? ''))).toEqual(["Sign in to Acira"])
  })

  it('the padding of a text field does not widen the box of the consent line (measured in the app: 20 x 14)', () => {
    expect(css).toMatch(/\.ap-acc-signin input:not\(\[type='checkbox'\]\) \{ height: 32px; padding: 0 10px;/)
    expect(css).not.toMatch(/\.ap-acc-signin input \{/)
  })

  it('"New to Acira?" starts where the form starts and is as wide as its words', () => {
    expect(css).toMatch(/\.ap-acc-signin > \.ap-acc-link \{ align-self: flex-start; text-align: start; \}/)
  })
})

describe('the Terms are required by the server and this build has no link of its own', () => {
  const legal = (more: object = {}) => ({ legal: { version: '2026-12', consentRequired: true, upToDate: false, termsUrl: 'https://acira.example/terms', privacyUrl: 'https://acira.example/privacy', ...more } })

  it('the box is there with the links of the server; accepted first, then the payment page', async () => {
    await settings(raw('free', {}, legal()))
    await press('Upgrade to Plus, $5 a month')
    const box = row('plus').querySelector<HTMLInputElement>('input[type="checkbox"]')
    expect(box, 'without the box the server refuses every payment (428) and nobody can answer it').not.toBeNull()
    expect(row('plus').querySelector('button[title="acira.example"]')).not.toBeNull()
    await act(async () => { fireEvent.click(box!) })
    await act(async () => { fireEvent.click(row('plus').querySelector('[data-main]')!) })
    expect(calls.map(([n]) => n).filter(n => n === 'account.acceptTerms' || n === 'account.upgrade')).toEqual(['account.acceptTerms', 'account.upgrade'])
  })

  it('accepted already: no box', async () => {
    await settings(raw('free', {}, legal({ upToDate: true })))
    await press('Upgrade to Plus, $5 a month')
    expect(row('plus').querySelector('input[type="checkbox"]')).toBeNull()
  })

  // PAYR12: the Terms were republished (or first published) while this window was open: its last answer still says that nothing is to be accepted
  const tickAndGo = async () => {
    refusal = null
    await act(async () => { fireEvent.click(row('plus').querySelector('input[type="checkbox"]')!) })
    calls = []
    await act(async () => { fireEvent.click(row('plus').querySelector('[data-main]')!) })
    return calls.map(([n]) => n).filter(n => n === 'account.acceptTerms' || n === 'account.upgrade')
  }

  it('the server refuses although the last answer said "accepted": the box that opens then really records the acceptance', async () => {
    refusal = new IpcError('No.', 'consent_required')
    await settings(raw('free', {}, legal({ upToDate: true })))
    await press('Upgrade to Plus, $5 a month')
    await act(async () => { fireEvent.click(row('plus').querySelector('[data-main]')!) })
    expect(await tickAndGo(), 'without the acceptance every further press is refused again').toEqual(['account.acceptTerms', 'account.upgrade'])
  })

  it('the server refuses and this window knows no Terms page yet: the account is read again at once, so there is a box to tick', async () => {
    refusal = new IpcError('No.', 'consent_required')
    await settings(raw('free'))
    await press('Upgrade to Plus, $5 a month')
    state = raw('free', {}, legal())
    await act(async () => { fireEvent.click(row('plus').querySelector('[data-main]')!) })
    expect(row('plus').querySelector('input[type="checkbox"]')).not.toBeNull()
    expect(await tickAndGo()).toEqual(['account.acceptTerms', 'account.upgrade'])
  })

  it('the link of the build stays; an address that is no web page is dropped', () => {
    const own = { ...EMPTY_LEGAL, terms: 'https://own.example/terms' }
    const seen = normalizeSnapshot(raw('free', {}, legal({ privacyUrl: 'javascript:alert(1)' })))
    expect(withServerLinks(own, seen.legal)).toMatchObject({ terms: 'https://own.example/terms', privacy: null })
    expect(withServerLinks(own, undefined)).toBe(own)
  })
})

describe('new purchases are paused', () => {
  const paused = (plansAvailable: string[] = ['plus']) => ({ newPurchases: 'temporarily_unavailable', plansAvailable })

  it('Free: one line, no Upgrade, no "Coming soon"', async () => {
    await settings(raw('free', paused()))
    expect(screen.getAllByText(PAUSED)).toHaveLength(1)
    expect(screen.queryByRole('button', { name: /Upgrade/ })).toBeNull()
    expect(row('plus').textContent).not.toMatch(/Coming soon/)
    expect(row('pro').textContent).not.toMatch(/Coming soon/)
    expect(row('free').textContent).toMatch(/Your plan/)
  })

  for (const plan of ['plus', 'pro'] as const) {
    it(`${plan}: the plan and Manage billing stay, no key that switches`, async () => {
      await settings(raw(plan, paused([])))
      expect(screen.getAllByText(PAUSED)).toHaveLength(1)
      for (const key of screen.getAllByRole('button', { name: /^Switch to/ })) expect(key).toBeDisabled() // PLANS: the key stays in its place and rests
      for (const key of screen.getAllByRole('button', { name: 'Manage billing' })) expect(key).toBeEnabled()
      expect(row(plan).textContent).toMatch(/Your plan/)
    })
  }

  it('no credits left on Plus: the card in the chat offers no switch either', async () => {
    setGateSnapshot(normalizeSnapshot(raw('plus', paused(['plus', 'pro']), { guardCredits: { limit: 400, used: 400, held: 0, left: 0, factor: 20, periodStart: 1, periodEnd: Date.now() + DAY } })), true)
    render(<TaskGateCards chatId="c1" busy={false} />)
    expect(screen.getByTestId('no-tasks-left')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Switch to Pro' })).toBeNull()
  })

  it('the server is gone: that is said, not both', async () => {
    await settings({ ...raw('free', paused()), reachable: false, fromCache: true })
    expect(screen.getByTestId('plans-offline')).toBeInTheDocument()
    expect(screen.queryByText(PAUSED)).toBeNull()
  })

  it('a failed payment has its own sentence: no second one that says the plan is not affected', async () => {
    await settings({ ...raw('plus', { ...paused([]), status: 'past_due' }), account: { ...raw('plus').account, status: 'past_due' } })
    expect(screen.getByTestId('plan-card')).toHaveAttribute('data-state', 'grace')
    expect(screen.queryByText(PAUSED)).toBeNull()
  })

  it('any other word of the server changes nothing', async () => {
    await settings(raw('free', { newPurchases: 'open' }))
    expect(screen.queryByText(PAUSED)).toBeNull()
    expect(screen.getByRole('button', { name: 'Upgrade to Plus, $5 a month' })).toBeEnabled()
  })
})
