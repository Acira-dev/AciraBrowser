// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// LIM1 E (RULED 14 Dec 2026, founder: the used credits "went back from 306 to 275" and then "keep jumping back and forth between two random numbers"): the number the person sees never goes back without a reason they can see.
// The server's answer alternates while tasks run (the used count plus the reserve the running task holds, then the settled count when it ends); the panel shows what is SETTLED and the reserve as "+N pending".
// Two reads in flight, an older answer landing late, a failed read: none of them moves the number backwards.
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { AccountChip } from './AccountChip'
import { accountRing } from './AccountRing'
import { AllowanceMeter } from './AllowanceMeter'
import { accountGateStore, isStaleAnswer, resetGateForTests, returnedOf, setGateSnapshot } from './gate'
import { creditsView, initialSnapshot, type AccountSnapshot, type GuardCredits } from './model'

const UTC = 'UTC'
const JAN1 = Date.UTC(2027, 0, 1)
const FEB1 = Date.UTC(2027, 1, 1)
const gc = (over: Partial<GuardCredits> = {}): GuardCredits => ({ limit: 400, used: 246, held: 0, left: 154, factor: 20, periodStart: JAN1, periodEnd: FEB1, ...over })
const snap = (credits: GuardCredits | undefined, fetchedAt: number, over: Partial<AccountSnapshot> = {}): AccountSnapshot => {
  const base = initialSnapshot()
  return { ...base, account: { ...base.account, signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan: 'plus', status: 'active' }, ...(credits ? { guardCredits: credits } : {}), fetchedAt, reachable: true, ...over }
}
const shown = (): number => creditsView(accountGateStore.get().snapshot!, UTC)!.used

beforeEach(() => { resetGateForTests(); setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as unknown as IpcClient['invoke'] }) })
afterEach(async () => { setIpcForTests(undefined); vi.resetModules(); await (await import('@browser/i18n')).setLocale('en') })

describe('the used number never goes back and forth', () => {
  it('a task that holds a slice and then settles for less: the number shown only rises (306 then 275 was 246 + 60 held, then 246 + 29 settled)', () => {
    const seen: number[] = []
    const feed = (c: GuardCredits, t: number) => { act(() => setGateSnapshot(snap(c, t))); seen.push(shown()) }
    feed(gc({ used: 246, held: 0 }), 1)
    feed(gc({ used: 246, held: 60, left: 94 }), 2) // the task starts: the server holds a slice of 60 for it
    expect(creditsView(accountGateStore.get().snapshot!, UTC)).toMatchObject({ used: 246, held: 60 })
    feed(gc({ used: 275, held: 0, left: 125 }), 3) // it ends: it cost 29, the unspent 31 of the slice comes back
    feed(gc({ used: 275, held: 60, left: 65 }), 4) // Continue: a new task holds a slice
    feed(gc({ used: 290, held: 0, left: 110 }), 5)
    expect(seen).toEqual([246, 246, 275, 275, 290])
    for (let i = 1; i < seen.length; i++) expect(seen[i]!).toBeGreaterThanOrEqual(seen[i - 1]!)
  })

  it('the run-out of two reads: an older answer that lands after a newer one never replaces it', () => {
    act(() => setGateSnapshot(snap(gc({ used: 275 }), 20)))
    act(() => setGateSnapshot(snap(gc({ used: 246, held: 60, left: 94 }), 10))) // read at an earlier time, answered later
    expect(shown()).toBe(275)
    expect(accountGateStore.get().snapshot!.fetchedAt).toBe(20)
    expect(isStaleAnswer(accountGateStore.get().snapshot, snap(gc(), 19))).toBe(true)
    expect(isStaleAnswer(accountGateStore.get().snapshot, snap(gc(), 20))).toBe(false) // the same time is the same answer
    expect(isStaleAnswer(accountGateStore.get().snapshot, snap(gc(), 0))).toBe(false) // no time (signed out, offline): applies
    expect(isStaleAnswer(accountGateStore.get().snapshot, snap(gc(), 5, { account: { ...initialSnapshot().account, signedIn: true, userId: 'u2' } }))).toBe(false) // another account applies
  })

  it('two sources answering in turn (the cached read and the forced read, out of order): the shown number never steps back', () => {
    const seen: number[] = []
    const order: Array<[number, number]> = [[300, 10], [275, 8], [300, 10], [310, 12], [275, 8], [310, 12], [330, 15], [310, 12]] // [used, fetchedAt]
    for (const [used, t] of order) { act(() => setGateSnapshot(snap(gc({ used, left: 400 - used }), t))); seen.push(shown()) }
    expect(seen).toEqual([300, 300, 300, 310, 310, 310, 330, 330])
  })

  it('a read that failed (the server could not be reached) keeps the last good figures', () => {
    act(() => setGateSnapshot(snap(gc({ used: 275, left: 125 }), 30)))
    act(() => setGateSnapshot(snap(undefined, 31, { reachable: false, fromCache: true })))
    expect(shown()).toBe(275)
    expect(creditsView(accountGateStore.get().snapshot!, UTC)!.resetDay).toBe('Feb 1')
    // another account never inherits them
    act(() => setGateSnapshot(snap(undefined, 32, { reachable: false, account: { ...initialSnapshot().account, signedIn: true, userId: 'u2' } })))
    expect(accountGateStore.get().snapshot!.guardCredits).toBeUndefined()
  })

  it('a real refund is allowed and told beside the number, until the number rises again; a new month starts clean', () => {
    act(() => setGateSnapshot(snap(gc({ used: 300 }), 1)))
    act(() => setGateSnapshot(snap(gc({ used: 269 }), 2))) // the server gave 31 back
    expect(shown()).toBe(269)
    expect(accountGateStore.get().returned).toBe(31)
    act(() => setGateSnapshot(snap(gc({ used: 269 }), 3)))
    expect(accountGateStore.get().returned).toBe(31) // still told while the number is where the refund left it
    render(<AllowanceMeter snapshot={accountGateStore.get().snapshot!} timeZone={UTC} />)
    expect(screen.getByTestId('credits-returned')).toHaveTextContent('31 returned')
    act(() => setGateSnapshot(snap(gc({ used: 280 }), 4)))
    expect(accountGateStore.get().returned).toBe(0)
    expect(returnedOf(snap(gc({ used: 300 }), 1), snap(gc({ used: 5, periodStart: FEB1, periodEnd: FEB1 + 1 }), 2), 31)).toBe(0) // a new month is not a refund
  })

  it('the account menu: the ring has the settled number, and what a running task holds is said beside it and drawn lighter, never inside it', () => {
    act(() => setGateSnapshot(snap(gc({ used: 246, held: 60, left: 94 }), 1), true))
    render(<AccountChip onSignIn={() => undefined} onSettings={() => undefined} />)
    expect(screen.getByTestId('chip-left')).toHaveTextContent('4 tasks left')
    expect(accountRing(snap(gc({ used: 246, held: 60, left: 94 }), 1))).toMatchObject({ used: 246 / 400, held: 60 / 400, percent: 62 })
    expect(accountRing(snap(gc({ used: 246, held: 0, left: 154 }), 1))!.used).toBe(246 / 400) // the task ends without using it: the solid part has not moved /* PLANS polish: tasks left (the reserve still never moves the settled number: see the pending part) */ // RULED 2026-12-23: PAY2 spec 3.4: the plan's name leads the line
    expect(screen.getByTestId('chip-held')).toHaveTextContent('3 are set aside for the tasks running now.')
    expect(screen.queryByTestId('chip-credits-returned')).toBeNull()
  })
})
