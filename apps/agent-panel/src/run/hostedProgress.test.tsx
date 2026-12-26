// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 RA-4: (1) a stopped run says what really happened ("Stopped. It had opened 1 tab."), never "before it started" after work; (2) a coding agent that is quiet for 8 s is named: "Codex CLI is still working…".
import { act, render, screen } from '@testing-library/react'
import type { ProfileRef, RunEvent, RunState } from '@contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { RunBlock } from './RunBlock'
import { HOSTED_ASK_MS, HOSTED_QUIET_MS, HOSTED_SLOW_MS } from './WorkLog'

const stopChatMock = vi.hoisted(() => vi.fn())
vi.mock('../chat/useAgentChat', async (orig) => ({ ...(await orig<typeof import('../chat/useAgentChat')>()), stopChat: stopChatMock }))

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number, at = 1000 + seq * 1000) => ({ runId: 'r1', chatId: 'c1', seq, at })
const state = (seq: number, s: RunState, at?: number): RunEvent => ({ ...b(seq, at), type: 'run.state', state: s })

beforeEach(() => { resetRunsForTests(); setRegistryForTests(buildRegistry({})) })
afterEach(() => { setRegistryForTests(undefined); vi.useRealTimers() })

describe('the stopped line', () => {
  it('names the tab a stopped run had opened (a tab is not a step)', () => {
    ingestEvents([state(1, 'running'), { ...b(2), type: 'tab.claimed', tabId: 't1', profile: HOME, workerId: 'root', mode: 'owned' }, state(3, 'stopping'), { ...b(4), type: 'tab.released', tabId: 't1' }, state(5, 'stopped')])
    render(<RunBlock runId="r1" />)
    expect(screen.getByTestId('stopped-line').textContent).toBe('Stopped. It had opened 1 tab.')
  })
  it('counts two tabs, and says "did anything" instead of "before it started" when it had opened none', () => {
    ingestEvents([state(1, 'running'), { ...b(2), type: 'tab.claimed', tabId: 't1', profile: HOME, workerId: 'root', mode: 'owned' }, { ...b(3), type: 'tab.claimed', tabId: 't2', profile: HOME, workerId: 'root', mode: 'owned' }, { ...b(4), type: 'tab.claimed', tabId: 't2', profile: HOME, workerId: 'root', mode: 'owned' }, state(5, 'stopped')])
    const { unmount } = render(<RunBlock runId="r1" />)
    expect(screen.getByTestId('stopped-line').textContent).toBe('Stopped. It had opened 2 tabs.')
    unmount()
    resetRunsForTests()
    ingestEvents([state(1, 'running'), state(2, 'stopped')])
    render(<RunBlock runId="r1" />)
    expect(screen.getByTestId('stopped-line').textContent).toBe('Stopped before it did anything.')
  })
  it('a tab that was only borrowed (the person’s own) is not "opened by it"', () => {
    ingestEvents([state(1, 'running'), { ...b(2), type: 'tab.claimed', tabId: 't9', profile: HOME, workerId: 'root', mode: 'borrowed' }, state(3, 'stopped')])
    render(<RunBlock runId="r1" />)
    expect(screen.getByTestId('stopped-line').textContent).toBe('Stopped before it did anything.')
  })
})

describe('a hosted run that is quiet', () => {
  const hosted = () => appStore.set(s => ({ ...s, codingAgent: { id: 'codex', name: 'Codex CLI', models: [] } as never }))
  const unhost = () => appStore.set(s => ({ ...s, codingAgent: undefined as never }))
  afterEach(unhost)
  it('says that agent is still working after 8 s with no event, and never before', () => {
    vi.useFakeTimers()
    const t0 = new Date('2026-11-22T12:00:00Z').getTime()
    vi.setSystemTime(t0)
    hosted()
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: t0, type: 'run.state', state: 'running' }])
    render(<RunBlock runId="r1" />)
    expect(screen.getByTestId('live-line').textContent).toBe('Thinking')
    act(() => { vi.advanceTimersByTime(HOSTED_QUIET_MS - 1500) })
    expect(screen.getByTestId('live-line').textContent).toBe('Thinking')
    act(() => { vi.advanceTimersByTime(2500) })
    expect(screen.getByTestId('live-line').textContent).toBe('Codex CLI is still working…')
    // a new event (a step) ends the quiet: the live line is the step again
    act(() => { ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 2, at: Date.now(), type: 'step', step: { workerId: 'root', tool: 'read', kind: 'read', profile: HOME, summary: 'Looked at the page', delivery: 'done' } as never }]) })
    expect(screen.getByTestId('live-line').textContent).toBe('Reading the page')
  })
  it('a run of Acira’s own model is not renamed: it keeps "Thinking"', () => {
    vi.useFakeTimers()
    const t0 = new Date('2026-11-22T12:00:00Z').getTime()
    vi.setSystemTime(t0)
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: t0, type: 'run.state', state: 'running' }])
    render(<RunBlock runId="r1" />)
    act(() => { vi.advanceTimersByTime(HOSTED_QUIET_MS + 5000) })
    expect(runsStore.get().runs.r1).toBeDefined()
    expect(screen.getByTestId('live-line').textContent).toBe('Thinking')
  })
})
// R2-STALL (23 Nov 2026): Codex's service refused a request (429) and Codex waited minutes without a word; the thread said "still working" with 0 steps. Now: 20 s of silence says so plainly,
// and 60 s offers Keep waiting / Stop / Choose another AI in the thread. The engine's own notice about it never restarts the clock.
describe('a hosted agent that stays silent for minutes', () => {
  const hosted = () => appStore.set(s => ({ ...s, codingAgent: { id: 'codex', name: 'Codex CLI', models: [] } as never }))
  const unhost = () => appStore.set(s => ({ ...s, codingAgent: undefined as never }))
  afterEach(unhost)
  const start = (): number => {
    vi.useFakeTimers()
    const t0 = new Date('2026-11-23T08:00:00Z').getTime()
    vi.setSystemTime(t0)
    hosted()
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: t0, type: 'run.state', state: 'running' }])
    render(<RunBlock runId="r1" />)
    return t0
  }
  const slowNotice = (t0: number, why: string): RunEvent => ({ runId: 'r1', chatId: 'c1', seq: 2, at: t0 + 20000, type: 'notice', level: 'warn', tpl: 'acp.slow', values: { agent: 'Codex CLI', seconds: 20, why } } as RunEvent)
  it('after 20 s says it has not answered yet, never before', () => {
    start()
    act(() => { vi.advanceTimersByTime(HOSTED_SLOW_MS - 1500) })
    expect(screen.getByTestId('live-line').textContent).toBe('Codex CLI is still working…')
    expect(screen.getByTestId('live-line').hasAttribute('data-wrap')).toBe(false)
    act(() => { vi.advanceTimersByTime(2500) })
    expect(screen.getByTestId('live-line').textContent).toBe('Codex CLI hasn’t answered yet (its service may be busy). Still waiting…')
    // WALK2: the whole sentence is shown (it wraps), it is never cut to an ellipsis
    expect(screen.getByTestId('live-line').hasAttribute('data-wrap')).toBe(true)
    expect(screen.queryByTestId('slow-agent-actions')).toBeNull()
  })
  it('says the service is busy when the agent reported its refusal, and the notice does not restart the silence', () => {
    const t0 = start()
    act(() => { vi.advanceTimersByTime(HOSTED_SLOW_MS + 1000) })
    act(() => { ingestEvents([slowNotice(t0, 'busy')]) })
    // REVIEW H12: one sentence, the agent named once
    expect(screen.getByTestId('live-line').textContent).toBe('Codex CLI is busy right now. Trying again…')
    // POLISH: said once (the live line, which carries the choice); the engine's notice is not a second amber line in the thread
    expect((document.body.textContent ?? '').match(/is busy right now/g)).toHaveLength(1)
    act(() => { vi.advanceTimersByTime(HOSTED_ASK_MS) })
    expect(screen.getByTestId('slow-agent-actions')).toBeTruthy()
  })
  it('after 60 s offers Keep waiting, Stop and Choose another AI; Keep waiting hides them for another minute; Stop stops the chat', () => {
    start()
    act(() => { vi.advanceTimersByTime(HOSTED_ASK_MS + 1000) })
    const row = screen.getByTestId('slow-agent-actions')
    expect([...row.querySelectorAll('button')].map(x => x.textContent)).toEqual(['Keep waiting', 'Stop', 'Choose another AI'])
    act(() => { (screen.getByTestId('slow-keep') as HTMLButtonElement).click() })
    expect(screen.queryByTestId('slow-agent-actions')).toBeNull()
    act(() => { vi.advanceTimersByTime(HOSTED_ASK_MS - 2000) })
    expect(screen.queryByTestId('slow-agent-actions')).toBeNull()
    act(() => { vi.advanceTimersByTime(3000) })
    expect(screen.getByTestId('slow-agent-actions')).toBeTruthy()
    act(() => { (screen.getByTestId('slow-stop') as HTMLButtonElement).click() })
    expect(stopChatMock).toHaveBeenCalledWith('c1')
  })
  // R101 LAND9b: Acira's OWN loop on a provider (the ChatGPT plan) throttled with a server-named wait: same plain line (with the AI's name) and, after 60 s, the same row
  it('Acira’s own loop waiting out a 429 says the AI’s service is busy, and after 60 s offers Keep waiting / Stop / Choose another AI', () => {
    vi.useFakeTimers()
    const t0 = new Date('2026-11-23T08:00:00Z').getTime()
    vi.setSystemTime(t0)
    appStore.set(s => ({ ...s, codingAgent: undefined as never, providers: [{ id: 'pg', kind: 'openai', model: 'gpt-6.1-sol', hasKey: false, label: 'ChatGPT' } as never] }))
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: t0, type: 'run.state', state: 'running' }, { runId: 'r1', chatId: 'c1', seq: 2, at: t0 + 2000, type: 'notice', level: 'warn', tpl: 'notice.provider_retry', values: { reason: 'the model provider is limiting requests', seconds: 90, attempt: 1, max: 3, code: 'rate_limited' } } as RunEvent])
    render(<RunBlock runId="r1" />)
    expect(screen.getByTestId('live-line').textContent).toBe('ChatGPT is busy right now. Trying again…') // REVIEW H12: one name
    expect(screen.queryByTestId('slow-agent-actions')).toBeNull()
    act(() => { vi.advanceTimersByTime(HOSTED_ASK_MS + 3000) }) // the clock runs from the retry notice (2 s after the start)
    expect([...screen.getByTestId('slow-agent-actions').querySelectorAll('button')].map(x => x.textContent)).toEqual(['Keep waiting', 'Stop', 'Choose another AI'])
    act(() => { (screen.getByTestId('slow-stop') as HTMLButtonElement).click() })
    expect(stopChatMock).toHaveBeenCalledWith('c1')
    appStore.set(s => ({ ...s, providers: [] }))
  })
  it('a run of Acira’s own model never shows the choice', () => {
    vi.useFakeTimers()
    const t0 = new Date('2026-11-23T08:00:00Z').getTime()
    vi.setSystemTime(t0)
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: t0, type: 'run.state', state: 'running' }])
    render(<RunBlock runId="r1" />)
    act(() => { vi.advanceTimersByTime(HOSTED_ASK_MS + 5000) })
    expect(screen.queryByTestId('slow-agent-actions')).toBeNull()
  })
})
