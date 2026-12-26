// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// ASK3 (RULED 14 Dec 2026, founder, from a real run): the person pressed Stop while a question was pending and the thread read "Paused ... Acira ended this task, not you" with Continue. A run reads "Stopped" (by the
// person) whatever was pending when Stop was pressed; "Paused" is only for a limit or a loss. Both ways: a real Acira end with its code still reads Paused, even with a question pending before it.
import { cleanup, render, screen } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef, Receipt, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { Messages } from '../chat/Messages'
import { endedByAcira } from './endState'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number, at = 1000 + seq * 1000) => ({ runId: 'r1', chatId: 'c1', seq, at })
const msg = (id: string, role: 'user' | 'assistant', text: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }] }) as UIMessage
const receipt = (): Receipt => ({ durationMs: 169_000, steps: 28, approvals: 4, blocked: 0, autoCleared: 0, asked: 5, profilesUsed: [HOME], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0 })
const show = () => render(<Messages chatId="c1" messages={[msg('u1', 'user', 'go')]} streaming={false} onRunAgain={() => undefined} />)
beforeEach(() => { setRegistryForTests(buildRegistry({})); resetRunsForTests(); setIpcForTests({ invoke: (async () => undefined) as never }) })
afterEach(() => { cleanup(); setRegistryForTests(undefined); setIpcForTests(undefined) })

/** The founder's run as the record stored it: a question open, then `stopping` carrying the word of what was pending, then `stopped` with none. */
const stoppedWhile = (pending: string): RunEvent[] => [
  { ...b(1), type: 'run.state', state: 'running' },
  { ...b(2), type: 'run.state', state: 'awaiting_approval', reason: 'approval' },
  { ...b(3), type: 'run.state', state: 'stopping', reason: pending }, { ...b(4), type: 'run.state', state: 'stopped' }, { ...b(5), type: 'receipt', receipt: receipt() },
] as RunEvent[]

describe('ASK3: a Stop the person pressed while something was pending reads "Stopped"', () => {
  it('POS: the words of what was pending (question, safety check, task card, hand-over) are never "Acira ended it"', () => {
    for (const w of ['approval', 'quarantine', 'rules', 'takeover', 'user_control']) expect(endedByAcira({ state: 'stopped', stateReason: w }), w).toBeUndefined()
  })
  it('POS: the thread shows "Stopped" by the person with Resume, not "Paused ... Acira ended this task"', () => {
    ingestEvents(stoppedWhile('approval')); show()
    const line = screen.getByTestId('stopped-line')
    expect(line).not.toHaveAttribute('data-reason', 'acira')
    expect(line).toHaveTextContent('Stopped · nothing was submitted')
    expect(line.textContent).not.toMatch(/Paused|Acira ended/)
    expect(screen.getByTestId('resume')).toHaveTextContent('Resume')
  })
  it('NEG: a real Acira end keeps its code and its Paused line, whatever was pending before it', () => {
    ingestEvents(stoppedWhile('guard_ceiling')); show()
    const line = screen.getByTestId('stopped-line')
    expect(line).toHaveAttribute('data-reason', 'acira')
    expect(line).toHaveAttribute('data-code', 'guard_ceiling')
    expect(endedByAcira({ state: 'stopped', stateReason: 'network_restart' })).toBe('network_restart')
  })
})
