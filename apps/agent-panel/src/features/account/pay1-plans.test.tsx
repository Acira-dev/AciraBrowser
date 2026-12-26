// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The plan table: the pressed plan is the plan sent, nothing purchasable shows as "Coming soon" instead of a button that ends in "not available yet", and the Enterprise row.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { resetGateForTests } from './gate'
import { PlanSection } from './PlanSection'
import { PlansPage } from './PlansPage'
import { initialSnapshot, type AccountSnapshot } from './model'

const openLink = vi.hoisted(() => vi.fn())
vi.mock('../../chat/markdown', async original => ({ ...(await original<object>()), openLink }))

const signedIn = (plansAvailable: Array<'plus' | 'pro'> | undefined, plan: AccountSnapshot['account']['plan'] = 'free'): AccountSnapshot => {
  const base = initialSnapshot()
  return {
    ...base, account: { ...base.account, signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan, status: plan === 'free' ? 'none' : 'active' },
    ...(plansAvailable ? { billing: { subscribedPlan: plan, cancelAtPeriodEnd: false, canManageBilling: plan !== 'free', plansAvailable } } : {}),
  }
}

let state: AccountSnapshot
let legal: Record<string, string>
let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  state = initialSnapshot()
  legal = {}
  openLink.mockClear()
  invoke = vi.fn(async (name: string) => (name === 'account.state' || name === 'account.refresh' ? state : name === 'account.info' ? { legal, authProviders: [] } : { ok: true }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => { setIpcForTests(undefined); resetGateForTests() })

const row = (id: string) => screen.getByTestId('plans-table').querySelector(`[data-plan="${id}"]`) as HTMLElement

describe('plan table: buying', () => {
  // one press per render: after a press the other keys are disabled until the browser checkout is done
  // RULED 2026-12-23: PAY2 spec 3.2: the key opens the price line, "Continue to payment" sends the plan
  it.each([['Plus', 'plus'], ['Pro', 'pro']])('the %s key sends %s', async (name, plan) => {
    state = signedIn(['plus', 'pro'])
    render(<><PlanSection /><PlansPage /></>)
    const key = await screen.findByRole('button', { name: new RegExp(`^Upgrade to ${name}, `) })
    await act(async () => { fireEvent.click(key) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue to payment' })) })
    expect(invoke).toHaveBeenCalledWith('account.upgrade', { plan })
  })

  it.each([['an empty list', [] as Array<'plus' | 'pro'>], ['no billing answer at all', undefined]])('%s: every plan says Coming soon and has no Upgrade key', async (_n, available) => {
    state = signedIn(available)
    render(<><PlanSection /><PlansPage /></>)
    await screen.findByTestId('plans-table')
    expect(screen.queryByRole('button', { name: /Upgrade/ })).toBeNull()
    for (const id of ['plus', 'pro']) expect(within(row(id)).getByText('Coming soon')).toBeInTheDocument()
    expect(within(row('free')).queryByText('Coming soon')).toBeNull()
  })

  it('only the plan with a price gets a key', async () => {
    state = signedIn(['pro'])
    render(<><PlanSection /><PlansPage /></>)
    expect(await screen.findByRole('button', { name: 'Upgrade to Pro, $15 a month' })).toBeInTheDocument()
    expect(within(row('plus')).getByText('Coming soon')).toBeInTheDocument()
    expect(within(row('pro')).queryByText('Coming soon')).toBeNull()
  })

  it('a plan below the current one says nothing', async () => {
    state = signedIn([], 'pro')
    render(<><PlanSection /><PlansPage /></>)
    await screen.findByTestId('plans-table')
    expect(screen.queryByText('Coming soon')).toBeNull()
  })
})

describe('plan table: Enterprise', () => {
  it('has its name, one line and a Contact us key that opens the support page', async () => {
    state = signedIn(['plus', 'pro'])
    legal = { support: 'https://site.example.test/support' }
    render(<><PlanSection /><PlansPage /></>)
    const key = await screen.findByRole('button', { name: 'Contact us' })
    expect(within(row('enterprise')).getByText('Enterprise')).toBeInTheDocument()
    expect(within(row('enterprise')).getByText('For companies. Tell us what you need.')).toBeInTheDocument() // RULED 2026-12-23: PAY2 spec 3.8: the old line named things that do not exist
    fireEvent.click(key)
    expect(openLink).toHaveBeenCalledWith('https://site.example.test/support')
  })

  it('a build with only a support address shows it as text; with neither there is no dead key', async () => {
    state = signedIn(['pro'])
    legal = { supportEmail: 'help@example.test' }
    render(<><PlanSection /><PlansPage /></>)
    expect(await within(await screen.findByTestId('plans-table')).findByText('help@example.test')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Contact us' })).toBeNull()
  })

  it('the hidden team plan stays hidden', async () => {
    state = signedIn(['pro'])
    render(<><PlanSection /><PlansPage /></>)
    await screen.findByTestId('plans-table')
    expect(row('team')).toBeNull()
  })
})
