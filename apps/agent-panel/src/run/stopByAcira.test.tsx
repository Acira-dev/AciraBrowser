// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// STOP1 (RULED 14 Dec 2026, the team; the founder's real run "just stopped in its place"): a run reads "Stopped" ONLY when the person pressed Stop. When Acira ended it (its safety checks reached their limit
// for one task, the credits ran out, a refused answer, the kill switch, a network restart) the thread says so plainly, in the person's language, and offers Continue from where it was. Both ways: a real Stop still reads
// "Stopped" with Resume.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { setLocale } from '@browser/i18n'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, Receipt, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { Messages } from '../chat/Messages'
import { resetGateForTests, setGateSnapshot } from '../features/account/gate'
import { initialSnapshot, type AccountSnapshot, type GuardCredits } from '../features/account/model'
import { endedByAcira } from './endState'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number, at = 1000 + seq * 1000) => ({ runId: 'r1', chatId: 'c1', seq, at })
const msg = (id: string, role: 'user' | 'assistant', text: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }] }) as UIMessage
const receipt = (over: Partial<Receipt> = {}): Receipt => ({ durationMs: 164_000, steps: 44, approvals: 1, blocked: 0, autoCleared: 0, asked: 1, profilesUsed: [HOME], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0, ...over })
let onRunAgain: ReturnType<typeof vi.fn>
const show = () => render(<Messages chatId="c1" messages={[msg('u1', 'user', 'go')]} streaming={false} onRunAgain={onRunAgain as never} />)
beforeEach(() => { onRunAgain = vi.fn(); setRegistryForTests(buildRegistry({})); resetRunsForTests(); setIpcForTests({ invoke: (async () => undefined) as never }) })
afterEach(async () => { cleanup(); resetGateForTests(); setRegistryForTests(undefined); setIpcForTests(undefined); await setLocale('en') })

const step = (seq: number): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 'grep', kind: 'grep', profile: HOME, summary: 'Read the page', delivery: 'done', actionClass: 'read' } } as RunEvent)
/** The founder's run, as the record stores it: the notice, `stopping` with the reason, then `stopped` with none. */
const endedBy = (reason: string, over: Partial<Receipt> = {}, notice?: RunEvent): RunEvent[] => [
  { ...b(1), type: 'run.state', state: 'running' }, step(2), step(3),
  ...(notice ? [notice] : []),
  { ...b(5), type: 'run.state', state: 'stopping', reason }, { ...b(6), type: 'run.state', state: 'stopped' }, { ...b(7), type: 'receipt', receipt: receipt(over) },
]
const ceilingNotice: RunEvent = { ...b(4), type: 'notice', level: 'warn', tpl: 'guard.ceiling', values: { own: 40, held: 110 } } as RunEvent

describe('STOP1: the safety checks reached their limit for one task (the founder\'s run)', () => {
  it('the thread says what happened, not "Stopped", and offers Continue', () => {
    ingestEvents(endedBy('guard_ceiling', {}, ceilingNotice)); show()
    const line = screen.getByTestId('stopped-line')
    expect(line).toHaveAttribute('data-reason', 'acira')
    expect(line).toHaveAttribute('data-code', 'guard_ceiling')
    expect(line).toHaveTextContent('Paused: this task reached the limit of safety checks for one task. What it did so far is kept.')
    expect(line.textContent).not.toMatch(/Stopped/)
    expect(screen.getByTestId('resume')).toHaveTextContent('Continue')
  })
  it('the work log header reads "Paused after", never "Stopped after"', () => {
    ingestEvents(endedBy('guard_ceiling', {}, ceilingNotice)); show()
    expect(document.body.textContent).toMatch(/Paused after/)
    expect(document.body.textContent).not.toMatch(/Stopped after/)
  })
  it('Continue goes on from the same point: the same message the Resume button sends (the exact-step resume re-checks every permission and repeats nothing)', () => {
    ingestEvents(endedBy('guard_ceiling')); show()
    fireEvent.click(screen.getByTestId('resume'))
    expect(onRunAgain).toHaveBeenCalledTimes(1)
  })
  it('a run that had done nothing offers Run again, not Continue', () => {
    ingestEvents(endedBy('guard_ceiling', { steps: 0 })); show()
    expect(screen.queryByTestId('resume')).toBeNull()
    expect(screen.getByText('Run again')).toBeInTheDocument()
  })
})

describe('STOP1: the other endings that were Acira\'s, not the person\'s', () => {
  it('the credits ran out: named, with Continue', () => {
    ingestEvents(endedBy('guard_credits_out')); show()
    expect(screen.getByTestId('stopped-line')).toHaveTextContent('Paused: this month’s credits are used up. What it did so far is kept.') // RULED 14 Dec 2026 (founder: LIM1 B, the credits wording says this month's credits are used up)
    expect(screen.getByTestId('resume')).toHaveTextContent('Continue')
  })
  it.each(['guard_bad_answer', 'guard_expired', 'guard_revoked', 'network_restart', 'kill:Admin', 'guard_away_attack'])('%s: "Acira ended this task, not you", with Continue', reason => {
    ingestEvents(endedBy(reason)); show()
    const line = screen.getByTestId('stopped-line')
    expect(line).toHaveTextContent('Acira ended this task, not you. What it did so far is kept.')
    expect(line.textContent).not.toMatch(/Stopped/)
    expect(screen.getByTestId('resume')).toHaveTextContent('Continue')
  })
})

describe('DSNB1: the credits ran out and are still gone: no Continue (a button that cannot work), the credits sentence with the numbers and the day they return', () => {
  const FEB1 = Date.UTC(2027, 1, 1)
  const credits = (over: Partial<GuardCredits> = {}): GuardCredits => ({ limit: 400, used: 400, held: 0, left: 0, factor: 20, periodStart: Date.UTC(2027, 0, 1), periodEnd: FEB1, ...over })
  const account = (c: GuardCredits): AccountSnapshot => {
    const base = initialSnapshot()
    return { ...base, account: { ...base.account, signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan: 'free', status: 'active' }, guardCredits: c, fetchedAt: 1, reachable: true }
  }
  it('at zero credits there is no Continue and no Run again; the line names the numbers and when they come back', () => {
    setGateSnapshot(account(credits()), true)
    ingestEvents(endedBy('guard_credits_out')); show()
    const line = screen.getByTestId('stopped-line')
    expect(line).toHaveAttribute('data-code', 'guard_credits_out')
    expect(line).toHaveTextContent(/Paused: 400 of 400 credits used\./)
    expect(line).toHaveTextContent(/come back on /)
    expect(screen.queryByTestId('resume')).toBeNull()
    expect(screen.queryByRole('button', { name: /Continue|Run again/ })).toBeNull()
  })
  it('a run that had done nothing offers no Run again at zero either', () => {
    setGateSnapshot(account(credits()), true)
    ingestEvents(endedBy('guard_credits_out', { steps: 0 })); show()
    expect(screen.getByTestId('stopped-line')).toHaveTextContent(/400 of 400 credits used/)
    expect(screen.queryByText('Run again')).toBeNull()
  })
  it('once credits exist again the same line offers Continue, with the plain sentence (it re-reads the account live)', () => {
    setGateSnapshot(account(credits()), true)
    ingestEvents(endedBy('guard_credits_out')); show()
    expect(screen.queryByTestId('resume')).toBeNull()
    act(() => setGateSnapshot({ ...account(credits({ used: 100, left: 300 })), fetchedAt: 2 }, true))
    expect(screen.getByTestId('resume')).toHaveTextContent('Continue')
    expect(screen.getByTestId('stopped-line')).toHaveTextContent('Paused: this month’s credits are used up. What it did so far is kept.')
  })
  it('the neighbours keep Continue at zero credits: the per-task safety limit and Acira ending the task for another reason are not about credits', () => {
    setGateSnapshot(account(credits()), true)
    ingestEvents(endedBy('guard_ceiling', {}, ceilingNotice)); show()
    expect(screen.getByTestId('resume')).toHaveTextContent('Continue')
    expect(screen.getByTestId('stopped-line')).toHaveTextContent('reached the limit of safety checks')
    cleanup(); resetRunsForTests(); ingestEvents(endedBy('kill:Admin')); show()
    expect(screen.getByTestId('resume')).toHaveTextContent('Continue')
  })
  it('a person\'s own Stop is unchanged at zero credits (Resume)', () => {
    setGateSnapshot(account(credits()), true)
    ingestEvents(endedBy('user')); show()
    expect(screen.getByTestId('resume')).toHaveTextContent('Resume')
  })
})

describe('STOP1: a real Stop still reads "Stopped" (the person pressed it)', () => {
  it.each(['user', 'phone'])('Stop from %s: "Stopped · nothing was submitted" with Resume, as before', reason => {
    ingestEvents(endedBy(reason)); show()
    const line = screen.getByTestId('stopped-line')
    expect(line).not.toHaveAttribute('data-reason', 'acira')
    expect(line).toHaveTextContent('Nothing was submitted')
    expect(screen.getByTestId('resume')).toHaveTextContent('Resume')
    expect(document.body.textContent).toMatch(/Stopped after/)
  })
  it('an older record that has no reason at all (the person\'s Stop, stored before this change) reads "Stopped"', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, step(2), { ...b(3), type: 'receipt', receipt: receipt() }, { ...b(4), type: 'run.state', state: 'stopped' }]); show()
    expect(screen.getByTestId('stopped-line')).toHaveTextContent('Nothing was submitted')
  })
})

describe('STOP1: the reason survives from `stopping` to `stopped`, and only there', () => {
  it('endedByAcira reads the code the run keeps; a person\'s reason and a run that did not stop are not Acira\'s', () => {
    ingestEvents(endedBy('guard_ceiling'))
    expect(endedByAcira(runsStore.get().runs.r1!)).toBe('guard_ceiling')
    resetRunsForTests(); ingestEvents(endedBy('user'))
    expect(endedByAcira(runsStore.get().runs.r1!)).toBeUndefined()
    resetRunsForTests(); ingestEvents(endedBy('kill:Admin'))
    expect(endedByAcira(runsStore.get().runs.r1!)).toBe('kill')
    resetRunsForTests(); ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'run.state', state: 'stopping', reason: 'guard_ceiling' }])
    expect(endedByAcira(runsStore.get().runs.r1!)).toBeUndefined() // still stopping: not ended yet
    resetRunsForTests(); ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'run.state', state: 'done' }])
    expect(endedByAcira(runsStore.get().runs.r1!)).toBeUndefined()
  })
})

describe('STOP1: in the person\'s language', () => {
  const OTHER = ['de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'ar', 'hi'] as const
  it.each(OTHER)('%s: the pause line and its button have no English word left', async lang => {
    await setLocale(lang)
    ingestEvents(endedBy('guard_ceiling', {}, ceilingNotice)); show()
    expect(screen.getByTestId('stopped-line').textContent).not.toMatch(/Paused|safety checks|What it did|Stopped|nothing was submitted/)
    expect(screen.getByTestId('resume').textContent).not.toMatch(/\b(Continue|Resume)\b/)
    expect(document.body.textContent).not.toMatch(/Paused after|Stopped after/)
  })
  it.each(OTHER)('%s: Acira\'s own end ("not you") is in the language too', async lang => {
    await setLocale(lang)
    ingestEvents(endedBy('kill:Admin')); show()
    expect(screen.getByTestId('stopped-line').textContent).not.toMatch(/Acira ended|not you|What it did/)
  })
})
