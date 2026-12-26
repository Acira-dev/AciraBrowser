// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// LINK1 (3d): the signed-out allowance line takes its numbers from the server's public plans answer (account.info.plans) when it is there and sane, and from the built-in constants otherwise.
// A slow or missing answer is never a blank and never a zero; the line is on screen before the numbers arrive, and updates when they do.
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { PlanSection } from './PlanSection'
import { resetGateForTests } from './gate'
import { EMPTY_INFO, initialSnapshot, normalizeInfo } from './model'
import { BUILT_IN_NUMBERS, normalizePlans, signedOutNumbers } from './signedOutAllowance'

const PLANS = { perTask: 25, plans: { free: 500, plus: 12_000, pro: 50_000, insider: 15_000, team: 100_000 } }
const BUILT_IN = 'Free includes 400 credits a month, about 20 ordinary tasks.'

let infoAnswers: Array<Record<string, unknown>>
let reads: number
const setup = (answers: Array<Record<string, unknown>>) => {
  infoAnswers = answers
  reads = 0
  const invoke = vi.fn(async (name: string) => {
    if (name === 'account.info') { const a = infoAnswers[Math.min(reads, infoAnswers.length - 1)]!; reads += 1; return a }
    return name === 'account.state' || name === 'account.refresh' ? { ...initialSnapshot() } : { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
}
const base = { configured: true, authProviders: ['google'], signInPending: false, signInEnd: null, signInTab: false, insiderCertificate: false, captcha: false }
beforeEach(() => { try { window.localStorage.clear() } catch { /* none */ } resetGateForTests() })
afterEach(() => { setIpcForTests(undefined); vi.useRealTimers() })

describe('LINK1: signedOutNumbers', () => {
  it('uses the server numbers when sane, the built-in ones otherwise (all five plans and the per-task cost must be whole numbers from 1 to 10 million)', () => {
    expect(signedOutNumbers(PLANS)).toEqual({ freeCredits: 500, insiderCredits: 15_000, perTask: 25, freeAboutTasks: 20 })
    expect(signedOutNumbers(null)).toBe(BUILT_IN_NUMBERS)
    expect(BUILT_IN_NUMBERS).toEqual({ freeCredits: 400, insiderCredits: 10_000, perTask: 20, freeAboutTasks: 20 })
    const bad: unknown[] = [undefined, 'x', {}, { perTask: 0, plans: PLANS.plans }, { perTask: 1.5, plans: PLANS.plans }, { perTask: 25, plans: { ...PLANS.plans, free: 0 } }, { perTask: 25, plans: { ...PLANS.plans, free: 10_000_001 } },
      { perTask: 25, plans: { ...PLANS.plans, insider: -4 } }, { perTask: 25, plans: { ...PLANS.plans, pro: '1' } }, { perTask: 25, plans: { free: 500, insider: 15_000 } }, { perTask: 25 }]
    for (const b of bad) expect(signedOutNumbers(b), JSON.stringify(b)).toBe(BUILT_IN_NUMBERS)
    expect(signedOutNumbers({ perTask: 1000, plans: { ...PLANS.plans, free: 1 } }).freeAboutTasks).toBe(1) // never "about 0 tasks"
    expect(normalizePlans({ ...PLANS, extra: 1 })).toEqual(PLANS)
  })

  it('account.info carries it through normalizeInfo; an old shell without it, or garbage, is null', () => {
    expect(EMPTY_INFO.plans).toBeNull()
    expect(normalizeInfo({ configured: true, plans: PLANS }).plans).toEqual(PLANS)
    expect(normalizeInfo({ configured: true }).plans).toBeNull()
    expect(normalizeInfo({ configured: true, plans: { perTask: 0, plans: {} } }).plans).toBeNull()
  })
})

describe('LINK1: the signed-out line on screen', () => {
  it('shows the server numbers when account.info has them', async () => {
    setup([{ ...base, plans: PLANS }])
    render(<PlanSection />)
    expect(await screen.findByText('Free includes 500 credits a month, about 20 ordinary tasks.')).toBeInTheDocument()
  })

  it('with an insider certificate: the Insider number is the server one too', async () => {
    setup([{ ...base, insiderCertificate: true, plans: PLANS }])
    render(<PlanSection />)
    expect(await screen.findByText('Free includes 500 credits a month, about 20 ordinary tasks. Insiders get 15,000 after signing in.')).toBeInTheDocument()
  })

  it('an old shell, an unreachable service or a malformed answer: the built-in line, never blank, never a zero', async () => {
    for (const plans of [undefined, null, { perTask: 0, plans: PLANS.plans }, { perTask: 20, plans: { free: 0, plus: 1, pro: 1, insider: 1, team: 1 } }]) {
      setup([{ ...base, ...(plans === undefined ? {} : { plans }) }])
      const { unmount } = render(<PlanSection />)
      expect(await screen.findByText(BUILT_IN)).toBeInTheDocument()
      unmount()
    }
  })

  it('the line is there before the numbers are: the built-in one first, then the server one after the second read of account.info (a few seconds later, twice at most)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    setup([{ ...base, plans: null }, { ...base, plans: PLANS }])
    render(<PlanSection />)
    expect(await screen.findByText(BUILT_IN)).toBeInTheDocument()
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(await screen.findByText('Free includes 500 credits a month, about 20 ordinary tasks.')).toBeInTheDocument()
    expect(screen.queryByText(BUILT_IN)).toBeNull()
  })

  it('a shell that never has the numbers is asked twice more, not for ever', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    setup([{ ...base }])
    render(<PlanSection />)
    expect(await screen.findByText(BUILT_IN)).toBeInTheDocument()
    const first = reads
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(reads - first).toBeLessThanOrEqual(2 + 1) // the two re-reads (the gate may read once more)
    const settled = reads
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(reads).toBe(settled)
    expect(screen.getByText(BUILT_IN)).toBeInTheDocument()
  })
})
