// @vitest-environment jsdom
// RULED 13 Dec 2026 (CREDITUI1, founder): the allowance is counted in credits; the signed-out allowance line says credits and the about-N-tasks figure
// SPDX-License-Identifier: AGPL-3.0-only
// GUARD panel: the monthly tasks (parsing, meter, gate rules), the plans table and the in-chat gate cards.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { PlanSection } from './PlanSection'
import { PlansPage } from './PlansPage'
import { LowTasksLine, TaskGateCards, askSignIn, clearSignInAsk, signInAskedStore } from './TaskGateCards'
import { lowTasksOf, resetGateForTests, setGateSnapshot, taskGateOf } from './gate'
import { initialSnapshot, normalizeSnapshot, normalizeTasks, tasksView, type AccountSnapshot } from './model'

const UTC = 'UTC'
const FEB1 = Date.UTC(2027, 1, 1)
const tasks = (over: Partial<NonNullable<AccountSnapshot['tasks']>> = {}) => ({ limit: 20, used: 5, running: 0, remaining: 15, periodStart: Date.UTC(2027, 0, 1), periodEnd: FEB1, ...over })
const signedIn = (over: Partial<AccountSnapshot> = {}, plan: AccountSnapshot['account']['plan'] = 'free'): AccountSnapshot => {
  const base = initialSnapshot()
  return { ...base, account: { ...base.account, signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan, status: plan === 'free' ? 'none' : 'active' }, billing: { subscribedPlan: plan, cancelAtPeriodEnd: false, canManageBilling: plan !== 'free', plansAvailable: ['plus', 'pro'] }, tasks: tasks(), fetchedAt: 1, ...over }
}

let state: AccountSnapshot
let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  state = initialSnapshot()
  resetGateForTests()
  signInAskedStore.set({ chats: {} })
  invoke = vi.fn(async (name: string) => (name === 'account.state' || name === 'account.refresh' ? state : name === 'account.info' ? { configured: true, plans: { perTask: 20, plans: { free: 400, plus: 10000, pro: 40000, insider: 10000, team: 100000 } } } /* the public plans answer: the page types no figure in */ : { ok: true }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => { setIpcForTests(undefined) })

describe('tasks parsing', () => {
  it('an answer without tasks is unknown, never unlimited', () => {
    const s = normalizeSnapshot(signedIn({ tasks: undefined }))
    expect(s.tasks).toBeUndefined()
    expect(tasksView(s)).toBeNull()
    expect(taskGateOf(s)).toEqual({ kind: 'open' })
  })

  it('rejects malformed allowances and keeps plus as a plan; an unknown plan is the quiet Free state', () => {
    expect(normalizeTasks({ limit: 20, used: 5, running: 0, remaining: 15, periodStart: 0 })).toBeUndefined()
    expect(normalizeTasks({ limit: '20', used: 5, running: 0, remaining: 15, periodStart: 0, periodEnd: 1 })).toBeUndefined()
    expect(normalizeTasks({ limit: 20, used: -1, running: 0, remaining: 15, periodStart: 0, periodEnd: 1 })).toBeUndefined()
    expect(normalizeTasks({ limit: 20, used: 5, running: 0, remaining: 15, periodStart: 9, periodEnd: 1 })).toBeUndefined()
    // remaining can never be more than limit - used, whatever the answer says
    expect(normalizeTasks(tasks({ remaining: 400 }))?.remaining).toBe(15)
    // COUNT1: `used` already counts the task that is running (the accounts take its unit at its permit), so a running task is never taken off a second time: 7 used, one of them running, 13 left (it showed 12)
    expect(normalizeTasks(tasks({ used: 7, running: 1, remaining: 13 }))?.remaining).toBe(13)
    expect(normalizeTasks(tasks({ used: 7, running: 1, remaining: 20 }))?.remaining).toBe(13)
    expect(normalizeSnapshot(signedIn({}, 'plus')).account.plan).toBe('plus')
    expect(normalizeSnapshot({ account: { plan: 'platinum', status: 'active' } })).toEqual(initialSnapshot())
  })

  it('the meter: percent is what the accounts count (a running task is in it once), low at 3 or fewer, out at none', () => {
    expect(tasksView(signedIn({ tasks: tasks({ used: 7, running: 1, remaining: 13 }) }), UTC)).toMatchObject({ remaining: 13, percent: 35 }) // COUNT1
    expect(tasksView(signedIn(), UTC)).toMatchObject({ limit: 20, remaining: 15, percent: 25, level: 'ok', resetDay: 'Feb 1' })
    expect(tasksView(signedIn({ tasks: tasks({ used: 17, remaining: 3 }) }))?.level).toBe('low')
    expect(tasksView(signedIn({ tasks: tasks({ used: 19, running: 1, remaining: 0 }) }))).toMatchObject({ level: 'out', percent: 100 })
  })
})

describe('the gate rules', () => {
  it('signed out with an account service: sign in first; without one, or before the first read, nothing is gated', () => {
    expect(taskGateOf(initialSnapshot(), true)).toEqual({ kind: 'signin' })
    expect(taskGateOf(initialSnapshot(), false)).toEqual({ kind: 'open' })
    expect(taskGateOf(null, true)).toEqual({ kind: 'open' })
    expect(taskGateOf({ ...initialSnapshot(), account: { ...initialSnapshot().account, offline: true } }, true)).toEqual({ kind: 'open' })
  })

  it('no tasks left stops a NEW task, even while one is running; tasks left or an unknown allowance do not', () => {
    expect(taskGateOf(signedIn({ tasks: tasks({ used: 20, remaining: 0 }) }), true, UTC)).toEqual({ kind: 'none_left', limit: 20, resetDay: 'Feb 1' })
    expect(taskGateOf(signedIn({ tasks: tasks({ used: 19, running: 1, remaining: 0 }) }), true, UTC).kind).toBe('none_left')
    expect(taskGateOf(signedIn(), true).kind).toBe('open')
    expect(taskGateOf(signedIn({ tasks: undefined }), true).kind).toBe('open')
  })

  it('the quiet line is for 1 to 3 left only, signed in', () => {
    expect(lowTasksOf(signedIn({ tasks: tasks({ used: 17, remaining: 3 }) }))?.remaining).toBe(3)
    expect(lowTasksOf(signedIn({ tasks: tasks({ used: 20, remaining: 0 }) }))).toBeNull()
    expect(lowTasksOf(signedIn({ tasks: tasks({ used: 10, remaining: 10 }) }))).toBeNull()
    expect(lowTasksOf(initialSnapshot())).toBeNull()
  })
})

describe('Plan & usage: tasks and plans', () => {
  it('free: N of M left, the reset day, three plans with the current one marked, Upgrade for Plus and Pro, no AI credits without included AI', async () => {
    state = signedIn({ tasks: tasks({ used: 17, remaining: 3 }) })
    render(<><PlanSection /><PlansPage /></>)
    expect(await screen.findByText('3 of 20 tasks left this month')).toBeInTheDocument()
    expect(screen.getByText(/Resets Feb 1|Resets Jan 31/)).toBeInTheDocument()
    const table = screen.getByTestId('plans-table')
    expect(table).toHaveTextContent('20 tasks a month')
    expect(table).toHaveTextContent('$5 a month')
    expect(table).toHaveTextContent('500 tasks a month')
    expect(table).toHaveTextContent('$15 a month')
    expect(table).toHaveTextContent('2,000 tasks a month')
    expect(table.querySelector('[data-plan="free"]')).toHaveAttribute('data-current')
    expect(table.querySelector('[data-plan="free"]')).toHaveTextContent('Your plan') // PLANS: the chip on the card that is yours
    expect(screen.getByRole('button', { name: 'Upgrade to Plus, $5 a month' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Upgrade to Pro, $15 a month' })).toBeInTheDocument()
    expect(screen.queryByText('Included AI credits')).toBeNull()
  })

  it('Upgrade opens Checkout with the chosen plan; Plus is the current plan on Plus and only Pro is offered; Manage billing stays', async () => {
    state = signedIn({}, 'plus')
    render(<><PlanSection /><PlansPage /></>)
    // RULED 2026-12-23: PAY2 spec 3.1: from Plus the key is "Switch to Pro"
    const upgrade = await screen.findByRole('button', { name: 'Switch to Pro' })
    expect(screen.queryByRole('button', { name: /Upgrade to Plus/ })).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Manage billing' }).length).toBeGreaterThan(0)
    await act(async () => { fireEvent.click(upgrade) })
    expect(invoke).toHaveBeenCalledWith('account.upgrade', { plan: 'pro' })
  })

  it('an older server (no tasks) says it cannot tell, and never "unlimited"', async () => {
    state = signedIn({ tasks: undefined })
    render(<><PlanSection /><PlansPage /></>)
    expect(await screen.findByTestId('tasks-unknown')).toBeInTheDocument()
    expect(screen.queryByText(/unlimited tasks|tasks: unlimited/i)).toBeNull() // PLANS: schedules are unlimited on Plus and Pro (a true line); the tasks never are
  })

  // RULED 2026-12-23: PAY2: the same promise in the plans card's own words
  it('"Every plan has every protection" stays', async () => {
    state = signedIn()
    render(<><PlanSection /><PlansPage /></>)
    expect(await screen.findByText('Every plan has every protection. You use your own AI.')).toBeInTheDocument()
  })
})

describe('the gate in the chat', () => {
  it('sign-in card only after a task was tried; one sentence and the sign-in form; gone while a task runs', () => {
    setGateSnapshot(initialSnapshot(), true)
    const { rerender, container } = render(<TaskGateCards chatId="c1" busy={false} />)
    expect(container).toBeEmptyDOMElement()
    act(() => askSignIn('c1'))
    expect(screen.getByTestId('signin-gate')).toHaveTextContent(/Sign in to AciraThis Acira account is for your AI\. It does not sign this browser profile in and does not turn on sync\.Free includes 400 credits a month, about 20 ordinary tasks\./) // RULED 13 Dec 2026 (INS6): SIGNUP1 copy; RULED 13 Dec 2026 (ACCT2, founder): the agent-only line sits under the heading
    expect(screen.getByLabelText('Email')).toBeInTheDocument()
    rerender(<TaskGateCards chatId="c1" busy={true} />)
    expect(screen.queryByTestId('signin-gate')).toBeNull()
    act(() => clearSignInAsk('c1'))
  })

  it('no tasks left: one explanation with the reset date and See plans; nothing new while a task runs', () => {
    setGateSnapshot(signedIn({ tasks: tasks({ used: 20, remaining: 0 }) }), true)
    const { rerender } = render(<TaskGateCards chatId="c1" busy={false} />)
    expect(screen.getByTestId('no-tasks-left')).toHaveTextContent(/You’ve used your 20 tasks for this month\. They reset on (Feb 1|Jan 31)\./)
    expect(screen.getByRole('button', { name: 'See plans' })).toBeInTheDocument()
    rerender(<TaskGateCards chatId="c1" busy={true} />)
    expect(screen.queryByTestId('no-tasks-left')).toBeNull()
  })

  it('3 or fewer left: one quiet line; more or none: no line', () => {
    setGateSnapshot(signedIn({ tasks: tasks({ used: 17, remaining: 3 }) }), true)
    const { rerender } = render(<LowTasksLine />)
    expect(screen.getByTestId('tasks-low')).toHaveTextContent('3 tasks left this month')
    act(() => setGateSnapshot(signedIn({ tasks: tasks({ used: 19, remaining: 1 }) }), true))
    expect(screen.getByTestId('tasks-low')).toHaveTextContent('1 task left this month')
    act(() => setGateSnapshot(signedIn({ tasks: tasks({ used: 20, remaining: 0 }) }), true))
    rerender(<LowTasksLine />)
    expect(screen.queryByTestId('tasks-low')).toBeNull()
    act(() => setGateSnapshot(signedIn(), true))
    expect(screen.queryByTestId('tasks-low')).toBeNull()
  })
})
