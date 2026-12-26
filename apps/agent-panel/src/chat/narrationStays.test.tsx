// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// SMOOTH 3 (ruled 13 Dec 2026, the team): the first narration bubble stays where it appeared when the first tool call arrives, and the live line is below it in both frames.
import { act, cleanup, render } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef, RunEvent, StepEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { Messages } from './Messages'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const step = (seq: number): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'navigate', profile: HOME, summary: 'Opened the lamp page', delivery: 'done' } as StepEvent })
const msgs = (): UIMessage[] => [
  { id: 'u1', role: 'user', metadata: { runId: 'r1' }, parts: [{ type: 'text', text: 'find a lamp' }] } as UIMessage,
  { id: 'a1', role: 'assistant', metadata: { runId: 'r1' }, parts: [{ type: 'text', text: 'Opening the lamp page.' }] } as UIMessage,
]
beforeEach(() => { setRegistryForTests(buildRegistry({})); resetRunsForTests(); setIpcForTests({ invoke: (async () => undefined) as never }) })
afterEach(() => { cleanup(); setRegistryForTests(undefined); setIpcForTests(undefined) })

describe('run start: the first narration stays', () => {
  it('no element is removed at the first tool call, and the live group is after the narration in both frames', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }])
    const { container } = render(<Messages chatId="c1" messages={msgs()} streaming onRunAgain={() => undefined} />)
    const frame = () => {
      const turn = container.querySelector('.ap-turn')!
      const kids = Array.from(turn.children)
      const bubble = turn.querySelector('.ap-bubble--agent')
      const live = turn.querySelector('.ap-live-group, [data-testid="live-line"]')
      return { bubble, live, bi: bubble ? kids.indexOf(bubble) : -1, li: live ? kids.findIndex(k => k === live || k.contains(live)) : -1 }
    }
    const a = frame()
    expect(a.bubble).toBeTruthy()
    expect(a.live).toBeTruthy()
    expect(a.li).toBeGreaterThan(a.bi)
    act(() => { ingestEvents([step(2)]) })
    const c = frame()
    expect(c.bubble).toBe(a.bubble) // the same element: never removed
    expect(c.bubble?.textContent).toContain('Opening the lamp page')
    expect(c.live).toBeTruthy()
    expect(c.li).toBeGreaterThan(c.bi)
  })
})
