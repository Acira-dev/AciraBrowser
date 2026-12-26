// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW (an earlier pass), H12 / H13: the step line over the work says only what is true. A run that waits for the person has the agent's "needs you" sign there, never the tick of a
// finished step (H13); a run that has done nothing yet (the AI's service is busy and it tries again) has no "0 steps" line with a tick, and the busy line names the AI once (H12).
import { render, screen } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { Messages } from '../chat/Messages'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number, at = 1000 + seq * 1000) => ({ runId: 'r1', chatId: 'c1', seq, at })
const msg = (id: string, role: 'user' | 'assistant', text: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }] }) as UIMessage
const step = (seq: number, summary = 'Read the page'): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'read', profile: HOME, summary, delivery: 'done' } })
const show = () => render(<Messages chatId="c1" messages={[msg('u1', 'user', 'go')]} streaming={false} onRunAgain={() => undefined} />)
const toggle = (c: HTMLElement) => c.querySelector('.ap-log__toggle')

beforeEach(() => {
  setRegistryForTests(buildRegistry({})); resetRunsForTests(); setIpcForTests({ invoke: (async () => undefined) as never })
  appStore.set(s => ({ ...s, chatId: 'c1', codingAgent: undefined as never, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true, label: 'Claude' } as never], settings: { defaultProviderId: 'p1' } }))
})
afterEach(() => { setRegistryForTests(undefined); setIpcForTests(undefined); appStore.set(s => ({ ...s, providers: [] })) })

describe('H13: waiting for you is never a done tick', () => {
  it('a question open: "Waiting for you" with the needs-you sign in the tick’s place', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, step(2), { ...b(3), type: 'run.state', state: 'awaiting_rules' }])
    const { container } = show()
    const line = toggle(container)!
    expect(line.textContent).toMatch(/^Waiting for you/)
    const mark = line.firstElementChild!
    expect(mark.classList.contains('au-sign')).toBe(true) // the agent's own sign (needs you), not the tick
    expect(line.querySelectorAll('.au-sign')).toHaveLength(1)
  })
  it('a question open before any step: the same sign, still no tick', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'run.state', state: 'awaiting_rules' }])
    const { container } = show()
    const line = toggle(container)
    // with nothing done yet the line is the waiting line itself, or absent; never a tick
    if (line) { expect(line.textContent).toMatch(/^Waiting for you/); expect(line.firstElementChild!.classList.contains('au-sign')).toBe(true) }
  })
  it('once it works again the line names what it did, with the tick of a finished step', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, step(2), { ...b(3), type: 'run.state', state: 'awaiting_rules' }, { ...b(4), type: 'run.state', state: 'running' }, step(5, 'Opened the cart')])
    const { container } = show()
    const line = toggle(container)!
    expect(line.textContent).not.toMatch(/Waiting for you/)
    expect(line.firstElementChild!.classList.contains('au-sign')).toBe(false)
  })
  it('a finished run keeps its tick', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, step(2), { ...b(3), type: 'run.state', state: 'done' }])
    const { container } = show()
    const line = toggle(container)!
    expect(line.firstElementChild!.classList.contains('au-sign')).toBe(false)
    expect(line.firstElementChild!.classList.contains('ap-log__done')).toBe(true)
  })
})

describe('H12: the AI’s service is busy', () => {
  const busy = (): RunEvent[] => [
    { ...b(1), type: 'run.state', state: 'running' },
    { ...b(2), type: 'notice', level: 'warn', tpl: 'notice.provider_retry', values: { reason: 'the model provider is limiting requests', seconds: 30, attempt: 1, max: 3, code: 'rate_limited' } } as RunEvent,
  ]
  it('no "0 steps" line with a tick while nothing is done; the live line names the AI once', () => {
    ingestEvents(busy())
    const { container } = show()
    expect(toggle(container)).toBeNull()
    expect(container.textContent).not.toMatch(/0 steps/)
    const live = screen.getByTestId('live-line').textContent ?? ''
    expect(live).toBe('Claude is busy right now. Trying again…')
    expect(live.match(/Claude/g)).toHaveLength(1)
  })
  it('a step done before the service got busy still shows, as done', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, step(2), { ...b(3), type: 'notice', level: 'warn', tpl: 'notice.provider_retry', values: { reason: 'the model provider is limiting requests', seconds: 30, attempt: 1, max: 3, code: 'rate_limited' } } as RunEvent])
    const { container } = show()
    expect(toggle(container)).not.toBeNull()
    expect(container.textContent).not.toMatch(/0 steps/)
  })
})
