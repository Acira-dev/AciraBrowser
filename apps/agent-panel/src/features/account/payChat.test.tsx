// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Payments look (Beta 15, a proposal for the co-founder from the team, 24 Dec 2026): a payment page opened from a chat action ("Switch to Pro" on the no-credits card) is followed where the person
// is: the line above the message box says "Finishing your payment in the other tab · Open the tab", then confirming, not confirmed yet (Check again) or closed, from his own payment states. A
// payment page opened from Settings keeps its line on the plan card only.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { resetCheckoutForTests, startWatch } from './checkout'
import { resetGateForTests, setGateSnapshot } from './gate'
import { resetNotesForTests } from './limitNote'
import { normalizeSnapshot, type AccountSnapshot } from './model'
import { LowTasksLine } from './TaskGateCards'

const snap = (payment?: Record<string, unknown>): AccountSnapshot => normalizeSnapshot({
  account: { signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan: 'free', status: 'none', creditsTotalMicro: 0, creditsUsedMicro: 0, offline: false },
  entitlements: { includedAi: false, maxParallelWorkers: 1, schedules: true, phone: true, externalAgents: true },
  billing: { status: 'none', subscribedPlan: 'free', cancelAtPeriodEnd: false, canManageBilling: false, plansAvailable: ['plus', 'pro'] },
  fetchedAt: Date.now(), reachable: true, fromCache: false, ...(payment ? { payment } : {}),
})
const calls: string[] = []

beforeEach(() => {
  calls.length = 0
  resetCheckoutForTests(); resetGateForTests(); resetNotesForTests(); localStorage.clear()
  setIpcForTests({ available: true, invoke: (async (name: string) => { calls.push(name); return name === 'account.focusCheckout' ? { ok: true } : { ok: true } }) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as unknown as IpcClient)
})
afterEach(() => { cleanup(); setIpcForTests(null as unknown as IpcClient) })

describe('a payment page opened from the chat is followed above the message box', () => {
  it('waiting: says so, and "Open the tab" brings the payment tab to the front', async () => {
    render(<LowTasksLine />)
    await act(async () => { const s = snap({ plan: 'pro', since: Date.now() - 5_000 }); setGateSnapshot(s, true); startWatch('checkout', s, 'pro', Date.now() - 5_000, 'chat') })
    const line = screen.getByTestId('payment-wait')
    expect(line).toHaveAttribute('data-wait', 'waiting')
    expect(line).toHaveTextContent('Finishing your payment in the other tab.')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open the tab' })) })
    expect(calls).toContain('account.focusCheckout')
  })
  it('confirming, then closed: his own sentences; closed is his result line, which can be dismissed', async () => {
    render(<LowTasksLine />)
    await act(async () => { const s = snap({ plan: 'pro', since: Date.now() - 90_000, returnedAt: Date.now() - 70_000 }); setGateSnapshot(s, true); startWatch('checkout', s, 'pro', Date.now() - 90_000, 'chat') })
    expect(screen.getByTestId('payment-wait')).toHaveTextContent('Payment is being confirmed. You can keep working.')
    await act(async () => { setGateSnapshot(snap({ plan: 'pro', since: Date.now() - 90_000, ended: 'closed' }), true) })
    // closed: his own result line says it, once, here where the person is (checkout.ts), and the waiting line is gone
    expect(screen.queryByTestId('payment-wait')).toBeNull()
    expect(screen.getByTestId('payment-result')).toHaveTextContent('Checkout closed. Nothing was charged.')
    await act(async () => { fireEvent.click(screen.getByTestId('limit-note-dismiss')) })
    expect(screen.queryByTestId('payment-result')).toBeNull()
  })
  it('a payment page opened from Settings has no line here (the plan card says it)', async () => {
    render(<LowTasksLine />)
    await act(async () => { const s = snap({ plan: 'plus', since: Date.now() - 5_000 }); setGateSnapshot(s, true); startWatch('checkout', s, 'plus', Date.now() - 5_000) })
    expect(screen.queryByTestId('payment-wait')).toBeNull()
  })
})
