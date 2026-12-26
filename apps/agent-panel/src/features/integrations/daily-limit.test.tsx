// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Acira Cloud's per-person DAILY allowance for managed connectors (HTTP 429 `broker_daily_limit`): the panel says it in plain words with the numbers, offers
// Upgrade only on Free (and the "use your own key" way out), and does NOT poll or retry by itself before the reset; at the reset it just reads the overview again.
import { tr } from '../../ui/tr'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { IntegrationsSection } from './IntegrationsSection'
import type { DailyLimitView, Overview, PlatformView } from './model'

const platform = (over: Partial<PlatformView> = {}): PlatformView => ({
  id: 'klavis', name: 'Klavis Strata', tagline: 'Gmail and more.', scale: '45+ apps', helpUrl: 'https://www.klavis.ai',
  managed: { available: true }, ownKey: { supported: true, fields: [{ key: 'apiKey', label: 'Your Klavis API key', secret: true }] },
  connected: true, mode: 'managed', apps: [{ key: 'Gmail', name: 'Gmail', connected: false, waiting: true }], connectors: [], secretsInMemoryOnly: false, ...over,
})

const FREE: DailyLimitView = { plan: 'free', limit: 1000, retryAfterSec: 3 * 3600, message: 'Daily limit for connected apps reached (1,000 calls on Free). Resets in 3 h.', upgrade: true }
const PRO: DailyLimitView = { plan: 'pro', limit: 20_000, retryAfterSec: 600, message: 'Daily limit for connected apps reached (20,000 calls on Pro). Resets in 10 min.', upgrade: false }

let state: Overview
let handlers: Record<string, (p: any) => unknown>
let invoke: ReturnType<typeof vi.fn>

beforeEach(() => {
  state = { platforms: [platform()], accounts: [], channels: [], cloud: { configured: true, signedIn: true } }
  handlers = { 'integrations.list': () => ({ ok: true, ...state }) }
  invoke = vi.fn(async (name: string, payload: unknown) => {
    const h = handlers[name]
    if (!h) throw new Error(`no handler ${name}`)
    return h(payload)
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => {
  vi.useRealTimers()
  setIpcForTests(undefined)
})
const calls = (n: string, action?: string) => invoke.mock.calls.filter((c) => c[0] === n && (!action || (c[1] as { action?: string })?.action === action)).map((c) => c[1])

describe('the limit is shown in plain words', () => {
  it('Free: the plan sentence, See plans, and the own-key way out', async () => {
    state.cloud.limit = FREE
    handlers['account.upgrade'] = () => ({ ok: true })
    render(<IntegrationsSection />)
    const box = await screen.findByTestId('daily-limit')
    expect(within(box).getByText("You have reached today’s limit for connected services. Plus and Pro have more.")).toBeInTheDocument() // RULED 2026-12-23: PAY2 spec 3.3
    expect(within(box).getByText(/connect with your own key/)).toBeInTheDocument()
    expect(within(box).getByText(/Apps connected with your own key are not affected/)).toBeInTheDocument()
    expect(within(box).getByText(/Nothing is retried automatically/)).toBeInTheDocument()
    // RULED 2026-12-23: PAY2: one place to buy, the plans card
    fireEvent.click(within(box).getByRole('button', { name: 'See plans' }))
    expect(invoke.mock.calls.some((c) => c[0] === 'account.upgrade')).toBe(false)
  })

  it('a paid plan sees the sentence but no Upgrade', async () => {
    state.cloud.limit = PRO
    render(<IntegrationsSection />)
    const box = await screen.findByTestId('daily-limit')
    expect(within(box).getByText('Daily limit for connected apps reached (20,000 calls on Pro). Resets in 10 min.')).toBeInTheDocument()
    expect(within(box).queryByRole('button')).toBeNull()
    expect(screen.queryByTestId('upgrade-hint')).toBeNull()
  })

  it('no limit: no banner', async () => {
    render(<IntegrationsSection />)
    await screen.findByRole('region', { name: 'Klavis Strata' })
    expect(screen.queryByTestId('daily-limit')).toBeNull()
  })

  it('a failed action shows the plan sentence with See plans only when main says a plan would change it (Free); else main’s sentence', async () => {
    state.platforms = [platform({ id: 'pipedream', name: 'Pipedream Connect', apps: [] })]
    let free = true
    handlers['integrations.platform'] = () => ({ ok: false, code: 'broker_daily_limit', message: FREE.message, plan: 'free', dailyLimit: 1000, retryAfterSec: 10_800, ...(free ? { upgrade: true } : {}) })
    render(<IntegrationsSection />)
    const card = await screen.findByRole('region', { name: 'Pipedream Connect' })
    fireEvent.change(within(card).getByLabelText('Search apps'), { target: { value: 'gmail' } })
    fireEvent.click(within(card).getByRole('button', { name: 'Search' }))
    // RULED 2026-12-23: PAY2 spec 3.3
    expect(await within(card).findByText(tr('pn.pay.limit.connected'))).toBeInTheDocument()
    expect(within(card).getByTestId('upgrade-hint')).toBeInTheDocument()
    free = false
    fireEvent.click(within(card).getByRole('button', { name: 'Search' }))
    await waitFor(() => expect(within(card).queryByTestId('upgrade-hint')).toBeNull())
    expect(within(card).getByText(FREE.message)).toBeInTheDocument()
  })
})

describe('no automatic retry before the reset', () => {
  it('while limited nothing polls Acira’s service; after the reset the overview is read again and polling resumes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    state.cloud.limit = FREE
    handlers['integrations.platform'] = () => ({ ok: true, platform: state.platforms[0] })
    render(<IntegrationsSection />)
    await screen.findByTestId('daily-limit')
    const lists = () => calls('integrations.list').length

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 3600 * 1000 + 59 * 60 * 1000)
    })
    // 2 h 59 min in: ~60 poll ticks passed, none of them called the service, and the overview was not re-read either
    expect(calls('integrations.platform', 'klavisStatus')).toHaveLength(0)
    expect(lists()).toBe(1)

    // the reset passes: the allowance is back, the overview is read again (no limit now) and the waiting app is polled again
    delete state.cloud.limit
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    })
    await waitFor(() => expect(screen.queryByTestId('daily-limit')).toBeNull())
    expect(lists()).toBeGreaterThan(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(calls('integrations.platform', 'klavisStatus').length).toBeGreaterThan(0)
  })

  it('own-key platforms keep polling their own vendor even while Acira’s allowance is used up', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    state.cloud.limit = FREE
    state.platforms = [platform({ mode: 'own_key' })]
    handlers['integrations.platform'] = () => ({ ok: true, platform: state.platforms[0] })
    render(<IntegrationsSection />)
    await screen.findByTestId('daily-limit')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(calls('integrations.platform', 'klavisStatus').length).toBeGreaterThan(0)
  })
})
