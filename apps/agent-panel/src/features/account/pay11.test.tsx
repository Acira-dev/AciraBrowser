// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PAY11: seen in the real app after an overdue renewal was paid with a card that was not saved. The result of the payment took the place of the line that asks for a new card, and that line stood under the
// message box instead of above it.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../../app/registry'
import { Dock } from '../../chat/Dock'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { resetCheckoutForTests } from './checkout'
import { resetGateForTests, setGateSnapshot } from './gate'
import { resetNotesForTests } from './limitNote'
import { normalizeSnapshot, type AccountSnapshot } from './model'
import { resultLineStore, sayResult } from './payResult'
import { PlanSection } from './PlanSection'
import { PlansPage } from './PlansPage'
import { LowTasksLine } from './TaskGateCards'

const DAY = 86_400_000
const RENEWS = Date.now() + 20 * DAY
const rawSnap = (billing: object = {}, at = Date.now()) => ({
  account: { signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan: 'plus', status: 'active', creditsTotalMicro: 0, creditsUsedMicro: 0, offline: false },
  entitlements: { includedAi: false, maxParallelWorkers: 1, schedules: true, phone: true, externalAgents: true },
  billing: { status: 'active', subscribedPlan: 'plus', cancelAtPeriodEnd: false, canManageBilling: true, plansAvailable: ['plus', 'pro'], renewsAt: RENEWS, amount: 500, currency: 'usd', ...billing },
  fetchedAt: at, reachable: true, fromCache: false,
})
const snap = (billing: object = {}, at = Date.now()): AccountSnapshot => normalizeSnapshot(rawSnap(billing, at))
const CARD_LINE = 'The card on file still needs updating. It did not work last time.'
const PAID = 'Payment received. You are on Plus.'
const say = () => resultLineStore.set({ id: Date.now(), text: PAID, userId: 'u1' })
const close = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: /dismiss|close|hide/i })) }) }
const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  localStorage.clear()
  resetGateForTests(); resetCheckoutForTests(); resetNotesForTests(); resultLineStore.set(null)
  setRegistryForTests(buildRegistry({}))
  appStore.set(s => ({ ...s, toast: undefined, surface: 'side', chatId: 'c1', prefs: {} }))
  setIpcForTests({ available: true, invoke: vi.fn(async () => ({ ok: true })) as unknown as IpcClient['invoke'] })
})
afterEach(() => { cleanup(); vi.useRealTimers(); setRegistryForTests(undefined); setIpcForTests(undefined); resetGateForTests(); resetCheckoutForTests(); resultLineStore.set(null) })

describe('paid, and the card on file still needs updating', () => {
  it('the line with "Update card" wins; the result follows once it is closed, for its own minute', async () => {
    setGateSnapshot(snap({ cardNeedsUpdate: true }), true)
    render(<LowTasksLine />)
    await act(async () => { say() })
    expect(screen.getByTestId('payment-note')).toHaveTextContent(CARD_LINE)
    expect(screen.queryByTestId('payment-result')).toBeNull()
    await wait(50_000)
    await close()
    expect(screen.queryByTestId('payment-note')).toBeNull()
    expect(screen.getByTestId('payment-result')).toHaveTextContent(PAID)
    await wait(50_000)
    expect(screen.getByTestId('payment-result')).toBeInTheDocument()
    await wait(11_000)
    expect(screen.queryByTestId('payment-result')).toBeNull()
  })
  it('an old result does not come out later, when the card has been updated', async () => {
    setGateSnapshot(snap({ cardNeedsUpdate: true }), true)
    render(<LowTasksLine />)
    await act(async () => { say() })
    await wait(61_000)
    await act(async () => { setGateSnapshot(snap({}, Date.now() + 1), true) })
    expect(screen.queryByTestId('payment-note')).toBeNull()
    expect(screen.queryByTestId('payment-result')).toBeNull()
  })
  it('without that need the result is shown as before', async () => {
    setGateSnapshot(snap(), true)
    render(<LowTasksLine />)
    await act(async () => { say() })
    expect(screen.getByTestId('payment-result')).toHaveTextContent(PAID)
  })
})

// One view is the panel and, a moment later, Settings: it is visible again before it is told which of the two it now is, so the result went to the panel's line and the plan card never showed it.
describe('back from the payment page to Settings', () => {
  const back = async (ms: number, billing: object = {}) => {
    setGateSnapshot(snap(billing), true)
    setIpcForTests({ available: true, invoke: vi.fn(async (name: string) => (/^account\.(state|refresh)$/.test(name) ? { ...rawSnap(), fetchedAt: Date.now() } : name === 'account.info' ? { configured: true, legal: {}, authProviders: [] } : { ok: true })) as unknown as IpcClient['invoke'] })
    const panel = render(<LowTasksLine />)
    await act(async () => { sayResult({ id: Date.now(), text: PAID, userId: 'u1' }) })
    expect(resultLineStore.get()?.text).toBe(PAID)
    await wait(ms)
    panel.unmount()
    appStore.set(s => ({ ...s, surface: 'settings' }))
    await act(async () => { render(<><PlanSection /><PlansPage /></>) })
  }
  it('the result moves to the plan card, and is not said a second time in the panel', async () => {
    await back(400)
    expect(screen.getByTestId('plan-result')).toHaveTextContent(PAID)
    expect(resultLineStore.get()).toBeNull()
  })
  it('a result that was read in the panel before is not said again', async () => {
    await back(8_000)
    expect(screen.queryByTestId('plan-result')).toBeNull()
  })
  it('a result that stood behind the card line was never read: the plan card says it', async () => {
    await back(8_000, { cardNeedsUpdate: true })
    expect(screen.getByTestId('plan-result')).toHaveTextContent(PAID)
  })
})

describe('the line of the account stands above the message box', () => {
  const above = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
  const dock = () => render(<Dock chatId="c1" busy={false} stopping={false} noModel={false} submit={async () => undefined} retry={() => undefined} />)
  it('the card line', async () => {
    setGateSnapshot(snap({ cardNeedsUpdate: true }), true)
    await act(async () => { dock() })
    expect(above(screen.getByTestId('payment-note'), screen.getByRole('textbox'))).toBe(true)
  })
  it('the result of a payment', async () => {
    setGateSnapshot(snap(), true)
    await act(async () => { dock(); say() })
    expect(above(screen.getByTestId('payment-result'), screen.getByRole('textbox'))).toBe(true)
  })
})
