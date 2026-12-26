// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// RULED 13 Dec 2026 (CREDITUI2, the team review F3): the step-ceiling word no longer turns into the credits sentence from today's account state; only the run's own `guard.credits_out` marker does (the old expectation in guardGate.test.tsx was replaced)
// CREDITUI1: the allowance in credits: parsing, the states (plenty, low, none left), the held sentence, the explainer, the gate and limit card, the mid-task end, the receipt, the old-server fallback
// (tasks exactly as before), and the number and date formats in three languages. Every figure comes from the (fake) server data.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { AllowanceMeter } from './AllowanceMeter'
import { TasksMeter } from './TasksSection'
import { LowTasksLine, TaskGateCards } from './TaskGateCards'
import { lowCreditsOf, resetGateForTests, setGateSnapshot, taskGateOf } from './gate'
import { creditsView, formatCount, formatDayLocal, initialSnapshot, normalizeGuardCredits, normalizeSnapshot, signedInLine, type AccountSnapshot, type GuardCredits } from './model'

const UTC = 'UTC'
const FEB1 = Date.UTC(2027, 1, 1)
const credits = (over: Partial<GuardCredits> = {}): GuardCredits => ({ limit: 10000, used: 3200, held: 0, left: 6800, factor: 20, periodStart: Date.UTC(2027, 0, 1), periodEnd: FEB1, weights: { look: 1, change: 2, commit: 5, start: 3 }, ...over })
const signedIn = (over: Partial<AccountSnapshot> = {}): AccountSnapshot => {
  const base = initialSnapshot()
  return { ...base, account: { ...base.account, signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan: 'plus', status: 'active' }, ...over }
}
beforeEach(() => { resetGateForTests(); setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as unknown as IpcClient['invoke'] }) })
afterEach(async () => { setIpcForTests(undefined); vi.resetModules(); await (await import('@browser/i18n')).setLocale('en') })

describe('parsing', () => {
  it('a strict block parses; a malformed or missing one is unknown, never unlimited', () => {
    expect(normalizeGuardCredits(credits())).toMatchObject({ limit: 10000, used: 3200, left: 6800, factor: 20 })
    expect(normalizeGuardCredits(undefined)).toBeUndefined()
    expect(normalizeGuardCredits({ ...credits(), limit: 0 })).toBeUndefined()
    expect(normalizeGuardCredits({ ...credits(), factor: 0 })).toBeUndefined()
    expect(normalizeGuardCredits({ ...credits(), used: -1 })).toBeUndefined()
    expect(normalizeGuardCredits({ ...credits(), periodEnd: 1 })).toBeUndefined()
    expect(normalizeGuardCredits({ ...credits(), left: 99999 })!.left).toBe(6800) // never more than limit - used - held
    expect(normalizeGuardCredits({ ...credits(), weights: { look: 1 } })!.weights).toBeUndefined()
  })
  it('the snapshot carries it; an older server sends none', () => {
    expect(normalizeSnapshot(signedIn({ guardCredits: credits() })).guardCredits?.limit).toBe(10000)
    expect(normalizeSnapshot(signedIn()).guardCredits).toBeUndefined()
  })
})

describe('the states', () => {
  it('plenty: the progress line says used of limit and the reset day; the bar is the used share', () => {
    const v = creditsView(signedIn({ guardCredits: credits() }), UTC)!
    expect(v).toMatchObject({ level: 'ok', percent: 32, used: 3200, resetDay: 'Feb 1', approxTasks: 500 })
    render(<AllowanceMeter snapshot={signedIn({ guardCredits: credits() })} timeZone={UTC} />)
    expect(screen.getByTestId('credits-line')).toHaveTextContent('3,200 of 10,000 credits used · resets Feb 1')
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '32')
    expect(screen.queryByTestId('credits-held')).toBeNull()
    expect(screen.queryByTestId('credits-low')).toBeNull()
  })
  it('held credits are pending beside the number, never inside it, and say so once, quietly', () => {
    render(<AllowanceMeter snapshot={signedIn({ guardCredits: credits({ used: 3000, held: 200, left: 6800 }) })} timeZone={UTC} />)
    // RULED 14 Dec 2026 (founder: "306 of 400 went back to 275": a running task's reserve was inside the used number and its unspent part came back at the end; the number is what is settled, the reserve is "+N pending")
    expect(screen.getByTestId('credits-line')).toHaveTextContent('3,000 of 10,000')
    expect(screen.getByTestId('credits-held')).toHaveTextContent('+200 pending: set aside for tasks running now. They add what they use to the number above; the rest comes back.')
  })
  it('low (under a tenth left): one calm sentence in the warning token, and the line under the composer', () => {
    const snap = signedIn({ guardCredits: credits({ used: 9200, left: 800 }) })
    expect(creditsView(snap, UTC)!.level).toBe('low')
    render(<AllowanceMeter snapshot={snap} timeZone={UTC} />)
    expect(screen.getByTestId('credits-low')).toHaveTextContent('Only 800 credits left this month. They come back on Feb 1.')
    expect(screen.getByTestId('credits-low')).toHaveAttribute('data-tone', 'warn')
    expect(lowCreditsOf(snap, UTC)?.left).toBe(800)
    act(() => setGateSnapshot(snap))
    render(<LowTasksLine />)
    expect(screen.getByTestId('tasks-low')).toHaveTextContent('40 tasks left this month') // PLANS: in tasks (800 credits, 20 a task)
  })
  it('exactly a tenth left is not low yet; none left is its own state', () => {
    expect(creditsView(signedIn({ guardCredits: credits({ used: 9000, left: 1000 }) }), UTC)!.level).toBe('ok')
    const out = signedIn({ guardCredits: credits({ used: 10000, left: 0 }) })
    render(<AllowanceMeter snapshot={out} timeZone={UTC} />)
    expect(screen.getByTestId('credits-none')).toHaveTextContent('No credits left this month. They come back on Feb 1.')
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100')
  })
})

describe('the explainer', () => {
  it('is one tap away and its numbers are the server weights', () => {
    render(<AllowanceMeter snapshot={signedIn({ guardCredits: credits() })} timeZone={UTC} />)
    expect(screen.queryByTestId('credits-explain')).toBeNull()
    fireEvent.click(screen.getByTestId('credits-explain-toggle'))
    const box = screen.getByTestId('credits-explain')
    expect(box).toHaveTextContent('Looking at a page1')
    expect(box).toHaveTextContent('Changing something2')
    expect(box).toHaveTextContent('Submitting, sending, buying, deleting5')
    expect(box).toHaveTextContent('Starting a task3')
    expect(box).toHaveTextContent('Protection (quarantine, blocks, questions) and chatting are free.')
  })
  it('without server weights no number is made up', () => {
    render(<AllowanceMeter snapshot={signedIn({ guardCredits: credits({ weights: undefined }) })} timeZone={UTC} />)
    fireEvent.click(screen.getByTestId('credits-explain-toggle'))
    expect(screen.getByTestId('credits-explain').textContent).not.toMatch(/\d/)
  })
})

describe('the gate and the plan table', () => {
  it('no credits left at start: the limit card names the credits and the reset day, with See plans', () => {
    const snap = signedIn({ guardCredits: credits({ used: 10000, left: 0 }) })
    expect(taskGateOf(snap, true, UTC)).toEqual({ kind: 'none_left', limit: 10000, credits: true, resetDay: 'Feb 1' })
    act(() => setGateSnapshot(snap, true))
    render(<TaskGateCards chatId="c1" busy={false} />)
    expect(screen.getByTestId('no-tasks-left')).toHaveTextContent('You’ve used your 500 tasks for this month. They reset on') // PLANS (24 Dec 2026): the same fact in tasks
    expect(screen.getByTestId('no-tasks-left').textContent).not.toContain('choose Plus') // this person has Plus
  })
  it('credits left: the gate is open, whatever the derived tasks block says', () => {
    const snap = signedIn({ guardCredits: credits(), tasks: { limit: 500, used: 500, running: 0, remaining: 0, periodStart: 0, periodEnd: FEB1 } })
    expect(taskGateOf(snap, true, UTC)).toEqual({ kind: 'open' })
  })
  it('the signed-in welcome line and the plan rows use the data (factor), not fixed numbers', () => {
    expect(signedInLine(signedIn({ guardCredits: credits() }))).toBe("You’re in. 10,000 credits this month.")
    expect(signedInLine(signedIn({ guardCredits: credits({ limit: 400 }), account: { ...signedIn().account, insider: true } }))).toBe("You’re in. 400 insider credits this month.")
  })
})

describe('an older server (no credits): tasks exactly as before', () => {
  const tasks = { limit: 20, used: 17, running: 0, remaining: 3, periodStart: 0, periodEnd: FEB1 }
  it('the meter, the gate and the low line stay in tasks', () => {
    const snap = signedIn({ tasks })
    render(<TasksMeter snapshot={snap} timeZone={UTC} />)
    expect(screen.getByText('3 of 20 tasks left this month')).toBeInTheDocument()
    expect(screen.queryByTestId('credits-meter')).toBeNull()
    act(() => setGateSnapshot(snap))
    render(<LowTasksLine />)
    expect(screen.getByTestId('tasks-low')).toHaveTextContent('3 tasks left this month')
    expect(signedInLine(snap)).toBe("You’re in. 20 tasks this month.")
  })
})

describe('numbers and days in three languages', () => {
  it('en, de, ja', async () => {
    const day = Date.UTC(2027, 0, 1, 12)
    const out: Record<string, [string, string]> = {}
    for (const l of ['en', 'de', 'ja']) {
      vi.resetModules()
      await (await import('@browser/i18n')).setLocale(l as never)
      const m = await import('./model')
      out[l] = [m.formatCount(10000), m.formatDayLocal(day, UTC)]
    }
    expect(out.en).toEqual(['10,000', 'Jan 1'])
    expect(out.de[0]).toBe('10.000')
    expect(out.de[1]).toMatch(/1\. Jan|1\.\s?Jan/)
    expect(out.ja[0]).toBe('10,000')
    expect(out.ja[1]).toMatch(/1月1日/)
  })
  it('the progress line reads in German with the German number format', async () => {
    vi.resetModules()
    await (await import('@browser/i18n')).setLocale('de')
    const { AllowanceMeter: Meter } = await import('./AllowanceMeter')
    const { initialSnapshot: init } = await import('./model')
    const base = init()
    render(<Meter snapshot={{ ...base, account: { ...base.account, signedIn: true }, guardCredits: credits() }} timeZone={UTC} />)
    expect(screen.getByTestId('credits-line').textContent).toMatch(/^3\.200 von 10\.000 Credits verbraucht/)
  })
})
describe('CREDITUI2 F3: the end reason is the run\'s own record', () => {
  const notice = (tpl: string) => ({ runId: 'r', chatId: 'c', seq: 1, at: 1, type: 'notice', level: 'warn', tpl }) as never
  it('guard.ceiling is the step limit even when the account is at zero today; guard.credits_out says the credits ran out', async () => {
    const { noticeText } = await import('../../run/WorkLog')
    const gateNow = await import('./gate') // the same module copy as WorkLog (the afterEach resets the registry)
    act(() => gateNow.setGateSnapshot(signedIn({ guardCredits: credits({ used: 10000, left: 0 }) }), true)) // RULED 14 Dec 2026 (founder: LIM1 B, the sentence reads the store the run view reads)
    expect(noticeText(notice('guard.ceiling'))).not.toMatch(/credits/)
    expect(noticeText(notice('guard.credits_out'))).toMatch(/^Paused: 10,000 of 10,000 credits used\./) // RULED 14 Dec 2026 (founder: LIM1 B, the credits-out sentence carries the same numbers as the account menu)
  })
})
void formatCount; void formatDayLocal
