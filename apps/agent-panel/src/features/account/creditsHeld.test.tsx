// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB4 1 (RULED 14 Dec 2026, founder): "You’ve used all 400 credits" showed while the counter said 352 of 400 and the ring was red: the other 48 were only HELD by a running task.
// "Used all" and the red ring only when used >= limit; left 0 because credits are held says so truthfully, neutral. Both ways.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { continueOffered } from '../../run/endState'
import { AllowanceMeter } from './AllowanceMeter'
import { resetGateForTests, setGateSnapshot, taskGateOf } from './gate'
import { creditsView, initialSnapshot, type AccountSnapshot, type GuardCredits } from './model'
import { TaskGateCards } from './TaskGateCards'

const UTC = 'UTC'
const gc = (over: Partial<GuardCredits> = {}): GuardCredits => ({ limit: 400, used: 352, held: 48, left: 0, factor: 20, periodStart: Date.UTC(2027, 0, 1), periodEnd: Date.UTC(2027, 1, 1), ...over })
const snap = (c: GuardCredits): AccountSnapshot => {
  const base = initialSnapshot()
  return { ...base, account: { ...base.account, signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan: 'free', status: 'active' }, guardCredits: c, fetchedAt: 1, reachable: true }
}
beforeEach(() => { resetGateForTests(); setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as unknown as IpcClient['invoke'] }) })
afterEach(() => { cleanup(); setIpcForTests(undefined) })

describe('DSNB4 1: credits held by a running task are not "used all"', () => {
  it('352 used + 48 held of 400: the meter is neutral (no red ring, no "none left" line), the gate still holds a new task, and the card says it is reserved', () => {
    const s = snap(gc())
    expect(creditsView(s, UTC)).toMatchObject({ used: 352, held: 48, left: 0, level: 'ok' })
    expect(taskGateOf(s, true, UTC)).toMatchObject({ kind: 'none_left', reserved: 48 })
    expect(continueOffered(s)).toBe(false) // nothing to start with while they are held
    const { container } = render(<AllowanceMeter snapshot={s} timeZone={UTC} />)
    expect(container.querySelector('[data-credits]')).toHaveAttribute('data-level', 'ok')
    expect(screen.queryByTestId('credits-none')).toBeNull()
    expect(screen.getByTestId('credits-held')).toBeInTheDocument()
    expect(screen.getByTestId('credits-line')).toHaveTextContent(/352 of 400/)
    setGateSnapshot(s, true)
    render(<TaskGateCards chatId="c1" busy={false} />)
    const card = screen.getByTestId('no-tasks-left')
    expect(card).toHaveTextContent('48 credits are set aside for a task that is still running.') // RULED 2026-12-23: PAY2: "set aside", the word the meter uses
    expect(card).not.toHaveTextContent(/used all/)
  })
  it('really used up (used >= limit): red ring, "used all", the old card; nothing left and nothing held with used below the limit stays "out" too', () => {
    const gone = snap(gc({ used: 400, held: 0 }))
    expect(creditsView(gone, UTC)).toMatchObject({ level: 'out' })
    expect(taskGateOf(gone, true, UTC)).not.toHaveProperty('reserved')
    const { container } = render(<AllowanceMeter snapshot={gone} timeZone={UTC} />)
    expect(container.querySelector('[data-credits]')).toHaveAttribute('data-level', 'out')
    expect(screen.getByTestId('credits-none')).toBeInTheDocument()
    setGateSnapshot(gone, true)
    render(<TaskGateCards chatId="c1" busy={false} />)
    expect(screen.getByTestId('no-tasks-left')).toHaveTextContent('This month’s 20 tasks are used up') // PLANS (24 Dec 2026): in tasks
    expect(creditsView(snap(gc({ used: 380, held: 0, left: 0 })), UTC)).toMatchObject({ level: 'out' }) // zero left with nothing held: nothing to call "reserved"
    expect(taskGateOf(snap(gc({ used: 380, held: 0, left: 0 })), true, UTC)).not.toHaveProperty('reserved')
  })
  it('credits left: open, ring by the usual low rule', () => {
    expect(creditsView(snap(gc({ used: 200, held: 0, left: 200 })), UTC)).toMatchObject({ level: 'ok' })
    expect(creditsView(snap(gc({ used: 370, held: 0, left: 30 })), UTC)).toMatchObject({ level: 'low' })
    expect(taskGateOf(snap(gc({ used: 200, held: 0, left: 200 })), true, UTC).kind).toBe('open')
  })
})
