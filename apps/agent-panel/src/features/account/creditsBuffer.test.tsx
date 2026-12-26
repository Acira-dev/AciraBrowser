// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// LIM1 D (RULED 14 Dec 2026, founder: when the credits run out while a task is running it must be able to finish, counted and owed): the device shows what the SERVER reports (the buffer's size, what is owed) and never decides it.
// No new task starts at zero; Continue after a credits pause is offered only once credits exist again; an older server (no buffer) shows nothing new.
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { continueOffered, usingBuffer } from '../../run/endState'
import { AccountChip } from './AccountChip'
import { AllowanceMeter } from './AllowanceMeter'
import { resetGateForTests, setGateSnapshot, taskGateOf } from './gate'
import { creditsView, initialSnapshot, normalizeGuardCredits, type AccountSnapshot, type GuardCredits } from './model'

const UTC = 'UTC'
const FEB1 = Date.UTC(2027, 1, 1)
const gc = (over: Partial<GuardCredits> = {}): GuardCredits => ({ limit: 400, used: 400, held: 0, left: 0, factor: 20, periodStart: Date.UTC(2027, 0, 1), periodEnd: FEB1, ...over })
const snap = (c: GuardCredits): AccountSnapshot => {
  const base = initialSnapshot()
  return { ...base, account: { ...base.account, signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan: 'free', status: 'active' }, guardCredits: c, fetchedAt: 1, reachable: true }
}
beforeEach(() => { resetGateForTests(); setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as unknown as IpcClient['invoke'] }) })
afterEach(async () => { setIpcForTests(undefined); vi.resetModules(); await (await import('@browser/i18n')).setLocale('en') })

describe('what the server reports about the buffer', () => {
  it('is read strictly: a whole-number buffer is kept, a malformed one is dropped, an older server sends none', () => {
    expect(normalizeGuardCredits({ ...gc(), buffer: { size: 60, owed: 12 } })).toMatchObject({ buffer: { size: 60, owed: 12 } })
    expect(normalizeGuardCredits(gc())).not.toHaveProperty('buffer')
    expect(normalizeGuardCredits({ ...gc(), buffer: { size: -1, owed: 0 } })).not.toHaveProperty('buffer')
    expect(normalizeGuardCredits({ ...gc(), buffer: { size: 'a', owed: 0 } })).not.toHaveProperty('buffer')
  })
  it('the view carries what is owed and the size; none for an older server', () => {
    expect(creditsView(snap(gc({ buffer: { size: 60, owed: 12 } })), UTC)).toMatchObject({ owed: 12, bufferSize: 60, level: 'out', used: 400 })
    expect(creditsView(snap(gc()), UTC)).toMatchObject({ owed: 0, bufferSize: 0 })
  })
})

describe('at zero: no new task, no Continue, a running task shown as finishing on the buffer', () => {
  it('no new task starts at zero, with or without a buffer (the buffer is for the task that is already running)', () => {
    expect(taskGateOf(snap(gc({ buffer: { size: 60, owed: 0 } })), true, UTC)).toMatchObject({ kind: 'none_left', limit: 400, credits: true })
    expect(taskGateOf(snap(gc()), true, UTC).kind).toBe('none_left')
    expect(taskGateOf(snap(gc({ used: 200, left: 200 })), true, UTC).kind).toBe('open')
  })
  it('Continue after a credits pause is offered only once credits exist again; unknown figures leave the decision to the server', () => {
    expect(continueOffered(snap(gc()))).toBe(false)
    expect(continueOffered(snap(gc({ used: 100, left: 300 })))).toBe(true)
    expect(continueOffered(null)).toBe(true)
    expect(continueOffered({ ...snap(gc()), guardCredits: undefined })).toBe(true)
  })
  it('a run still going at zero with a reported buffer is "using the buffer"; without a buffer or when it is not running it is not', () => {
    expect(usingBuffer(snap(gc({ buffer: { size: 60, owed: 5 } })), true)).toBe(true)
    expect(usingBuffer(snap(gc({ buffer: { size: 60, owed: 5 } })), false)).toBe(false)
    expect(usingBuffer(snap(gc()), true)).toBe(false)
    expect(usingBuffer(snap(gc({ used: 100, left: 300, buffer: { size: 60, owed: 0 } })), true)).toBe(false)
  })
})

describe('what the person sees', () => {
  // RULED 2026-12-23: PAY2: one line at zero; the buffer line stands only while a task is running or holds credits (it is about that task)
  it('the meter says a running task can finish on a buffer and what is owed, only at zero and only when the server reports it', () => {
    render(<AllowanceMeter snapshot={{ ...snap(gc({ buffer: { size: 60, owed: 12 } })), tasks: { limit: 20, used: 3, running: 1, remaining: 17, periodStart: 0, periodEnd: FEB1 } }} timeZone={UTC} />)
    expect(screen.getByTestId('credits-buffer')).toHaveTextContent('The running task can finish. What it uses comes off next month.')
    expect(screen.getByTestId('credits-owed')).toHaveTextContent('12 credits used on the buffer will be taken from next month’s credits.')
    expect(screen.getByTestId('credits-line')).toHaveTextContent('400 of 400 credits used') // the used number never exceeds the limit and never goes back
  })
  it('no task running: one line at zero, when the credits come back', () => {
    render(<AllowanceMeter snapshot={snap(gc({ buffer: { size: 60, owed: 0 } }))} timeZone={UTC} />)
    expect(screen.queryByTestId('credits-buffer')).toBeNull()
    expect(screen.getByTestId('credits-none')).toHaveTextContent('Feb 1')
  })
  it('an older server (no buffer) shows nothing new; a buffer reported while credits remain shows no buffer sentence', () => {
    const { unmount } = render(<AllowanceMeter snapshot={snap(gc())} timeZone={UTC} />)
    expect(screen.queryByTestId('credits-buffer')).toBeNull()
    expect(screen.queryByTestId('credits-owed')).toBeNull()
    unmount()
    render(<AllowanceMeter snapshot={snap(gc({ used: 100, left: 300, buffer: { size: 60, owed: 0 } }))} timeZone={UTC} />)
    expect(screen.queryByTestId('credits-buffer')).toBeNull()
  })
  it('the account menu line says what is borrowed from next month beside the number', () => {
    act(() => setGateSnapshot(snap(gc({ buffer: { size: 60, owed: 12 } })), true))
    render(<AccountChip onSignIn={() => undefined} onSettings={() => undefined} />)
    expect(screen.getByTestId('chip-left')).toHaveTextContent('No tasks left') /* PLANS polish: tasks left */ // RULED 2026-12-23: PAY2 spec 3.4: the plan's name leads the line
    expect(screen.getByTestId('chip-credits-owed')).toHaveTextContent('12 borrowed from next month')
  })
})
