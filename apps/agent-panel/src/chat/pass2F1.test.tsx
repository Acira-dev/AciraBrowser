// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 pass 2 (F1): D11 a failed run has no "Worked for 0:43 · 0 steps" filler and no second "Retry" in the hover row (its card says Try again);
// D13 the plan card's collapsed rules row is a disclosure row (chevron first); D16 the first-use line says how Esc stops now.
import { render, screen } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef, Receipt, RunEvent } from '@contracts'
import { COACH_TEXT } from '../app/Coach'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { Messages } from './Messages'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const msg = (id: string, role: 'user' | 'assistant', text: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }] }) as UIMessage
const receipt = (over: Partial<Receipt> = {}): Receipt => ({ durationMs: 43_000, steps: 0, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [HOME], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0, ...over })
const failedRun = (steps: number): RunEvent[] => [
  { ...b(1), type: 'run.state', state: 'running' },
  { ...b(2), type: 'notice', level: 'warn', tpl: 'notice.provider_retry', values: { code: '429', reason: 'rate limit', attempt: 1, max: 3 } } as unknown as RunEvent,
  ...Array.from({ length: steps }, (_, i) => ({ ...b(3 + i), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'read', profile: HOME, summary: 'Read the page', delivery: 'done' } }) as RunEvent),
  { ...b(10), type: 'receipt', receipt: receipt({ steps }) },
  { ...b(11), type: 'run.state', state: 'error', reason: 'the model provider is limiting requests' } as RunEvent,
]

beforeEach(() => { setRegistryForTests(buildRegistry({})); resetRunsForTests(); setIpcForTests({ invoke: (async () => undefined) as never }) })
afterEach(() => { setRegistryForTests(undefined); setIpcForTests(undefined) })
const show = () => render(<Messages chatId="c1" messages={[msg('u1', 'user', 'what is the weather in Lyon')]} streaming={false} onRunAgain={() => undefined} />)

describe('D11: a run that failed before it did anything', () => {
  it('has no fold with the time and 0 steps, and the hover row has no Retry (the card above the composer says Try again)', () => {
    ingestEvents(failedRun(0))
    const { container } = show()
    expect(container.querySelector('.ap-log')).toBeNull() // no line of work; its one end line is only BUILT the same way (24 Dec 2026)
    expect(container.querySelectorAll('.ap-log__toggle')).toHaveLength(1)
    expect(container).not.toHaveTextContent(/0:00/)
    expect(container).not.toHaveTextContent(/Worked for/)
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull()
    expect(container.querySelector('.ap-result__line')).toHaveTextContent('Didn’t finish')
  })

  it('a run that got somewhere keeps its fold (it did work)', () => {
    ingestEvents(failedRun(2))
    const { container } = show()
    expect(container.querySelector('.ap-log__toggle')).toHaveTextContent(/Didn’t finish after .* 2 steps/)
  })
})

describe('D16: the first-use line says how Esc stops a task', () => {
  it('follows the Esc setting', () => {
    expect(COACH_TEXT.firstRun('twice')).toMatch(/Press Esc twice to stop it\.$/)
    expect(COACH_TEXT.firstRun('once')).toMatch(/Stop it any time with Esc\.$/)
    expect(COACH_TEXT.firstRun('off')).toMatch(/Stop button/)
    expect(COACH_TEXT.firstRun()).toMatch(/Esc twice/)
  })
})

describe('the plan card title and the popover room', () => {
  it('the plan card title loses the core\'s cut mark and the half-cut word (it is cut by width instead)', async () => {
    const { humanize } = await import('../permissions/PermissionCard')
    expect(humanize('Fill in the name Riley Quinn on ...')).toBe('Fill in the name Riley Quinn') // UX pass FA (U2-09, U3-28): a title never ends on "on"
    expect(humanize('Read http://docs-fx.test:5000/wiki/Lyon and tell me')).toBe('Read docs-fx.test and tell me')
  })

  it('a popover\'s CSS room is what its side has, not the height its content had when it first measured', async () => {
    const { placePopover } = await import('../ui/Popover')
    const trigger = { left: 16, top: 520, right: 76, bottom: 550 }
    const small = placePopover(trigger, { w: 240, h: 100 }, { w: 378, h: 600 }, 'top', 'start')
    const grown = placePopover(trigger, { w: 240, h: 300 }, { w: 378, h: 600 }, 'top', 'start')
    expect(small.maxHeight).toBe(100)
    expect(grown.maxHeight).toBe(300)
    expect(small.room).toBe(grown.room)
    expect(small.room).toBeGreaterThanOrEqual(300)
  })
})
