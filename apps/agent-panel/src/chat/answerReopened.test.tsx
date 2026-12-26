// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13c (REAL54, the team): after Stop or an error the held answer stayed on screen while the chat was open, but reopening the chat (the panel started again) showed no words: the view had dropped them although the store keeps
// them. The saved turn now shows what the live one showed: the text as it stood on screen, muted, no Copy as a result, beside the stopped line. The parts are the ones the REAL core wrote for a turn stopped in the middle of its second
// text (fixtures/stoppedTurn.json: part kinds, states and text LENGTHS of a real Electron run, read back from chats.get); nothing in the store's format changed.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UIMessage } from 'ai'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { initialSnapshot } from '../features/account/model'
import { resetGateForTests, setGateSnapshot } from '../features/account/gate'
import { normalizeSnapshot } from '../ipc/normalize'
import { appStore } from '../state/app'
import { finishOnboarding } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { setIpcForTests } from '../ipc/client'
import stored from './fixtures/stoppedTurn.json'
import { forgetPlacesForTests, Messages } from './Messages'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
const step = (seq: number): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'root', tool: 'set_progress', kind: 'meta', profile: HOME, summary: 'Updated the plan', delivery: 'done', outcome: 'ok', timing: { startedAt: 1, endedAt: 2 } } } as unknown as RunEvent)
const readStep = (seq: number): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'root', tool: 'read', kind: 'read', profile: HOME, summary: 'Read the page', delivery: 'done', outcome: 'ok', timing: { startedAt: 1, endedAt: 2 } } } as unknown as RunEvent)
const receipt = (seq: number): RunEvent => ({ ...b(seq), type: 'receipt', receipt: { durationMs: 10_000, steps: 1, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [HOME], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0 } } as unknown as RunEvent)
const noop = () => undefined

const BASE = Array.from({ length: 20 }, (_, i) => `${i + 1}. Fernhill Coffee item ${i + 1}: twelve dollars ninety nine, free delivery over twenty dollars`).join('\n')
const user: UIMessage = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Compare the shops' }] } as UIMessage

/** The words of a stored part: lists for the long ones, a short line for the narration (the fixture keeps only lengths). */
function wordsOf(len: number): string { return len >= 160 ? BASE.slice(0, len) : 'Opening the next shop now.'.padEnd(len, '.').slice(0, len) }
/** The assistant message the real core stored for the stopped turn (chats.get → normalizeSnapshot → what the panel draws). */
function storedMessage(): UIMessage {
  let n = 0
  const parts = stored.parts.map((p) => (p.type === 'text' ? { type: 'text', text: wordsOf(p.len!), state: p.state ?? 'done' }
    : p.type === 'step-start' ? { type: 'step-start' }
      : { type: p.type, toolCallId: `call${n++}`, state: p.state ?? 'output-available', input: {}, output: {} }))
  const snap = normalizeSnapshot({ chat: { id: 'c1' }, messages: [user, { id: 'a1', role: 'assistant', parts, metadata: { runId: 'r1' } }], events: [] })
  return snap!.snapshot.messages.find(m => m.role === 'assistant') as UIMessage
}

beforeEach(() => {
  resetRunsForTests(); resetGateForTests(); setGateSnapshot(initialSnapshot(), false)
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: (async () => ({ ok: true })) as never, onShell: (() => () => undefined) as never } as never)
  appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', surface: 'side', tabs: [] }))
  finishOnboarding(); forgetPlacesForTests()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); resetGateForTests(); setIpcForTests(undefined); setRegistryForTests(undefined) })

const open = (messages: UIMessage[]) => render(<Messages chatId="c1" messages={messages} streaming={false} pending={false} onRunAgain={noop} />)
const bubbles = (c: HTMLElement) => [...c.querySelectorAll('.ap-bubble--agent')]
const copyButton = (c: HTMLElement) => [...c.querySelectorAll('.at-msg-action')].find(x => x.getAttribute('aria-label') === 'Copy answer') // 17 Dec: the answer's Copy is an icon named for a screen reader
const history = (last: string, extra: RunEvent[] = []) => ingestEvents([...stored.states.slice(0, -1).map((s, i) => state(i + 1, s)), state(stored.states.length, last), ...extra])

describe('a turn that was stopped, opened again', () => {
  it('shows the list that was on screen, muted, with no Copy, beside the stopped line (what the live view showed)', () => {
    history('stopped', [receipt(20)])
    const { container } = open([user, storedMessage()])
    const mine = bubbles(container)
    expect(mine).toHaveLength(1)
    expect(mine[0]!.hasAttribute('data-interim')).toBe(true)
    expect(mine[0]!.textContent).toContain('Fernhill Coffee item 8')
    expect(mine[0]!.textContent).not.toContain('Opening the next shop') // the narration between the steps is not the answer
    expect(copyButton(container)).toBeUndefined() // not offered as the result
    expect(container.querySelector('.ap-run')?.getAttribute('data-state')).toBe('stopped')
  })

  it('an error ends the same way: the held list is shown, marked, not offered', () => {
    history('error', [receipt(20)])
    const { container } = open([user, storedMessage()])
    expect(bubbles(container)).toHaveLength(1)
    expect(bubbles(container)[0]!.hasAttribute('data-interim')).toBe(true)
    expect(bubbles(container)[0]!.textContent).toContain('Fernhill Coffee item 8')
    expect(copyButton(container)).toBeUndefined()
  })

  it('is the same text the live view had at Stop (the live view and the saved one agree)', () => {
    // live: the list written, a step, the second turn begins another message and Stop comes in the middle of it
    ingestEvents([state(1, 'running')])
    const part = (text: string, done = true) => ({ type: 'text', text, state: done ? 'done' : 'streaming' })
    const tool = { type: 'tool-set_progress', toolCallId: 'x1', state: 'output-available', input: {}, output: {} }
    const msg = (id: string, parts: unknown[]) => ({ id, role: 'assistant', parts, metadata: { runId: 'r1' } }) as unknown as UIMessage
    const m1 = msg('m1', [part('Opening the next shop now.'), tool, part(BASE.slice(0, 829))])
    const live = render(<Messages chatId="c1" messages={[user, m1]} streaming pending={false} onRunAgain={noop} />)
    ingestEvents([step(2)])
    live.rerender(<Messages chatId="c1" messages={[user, msg('m1', [part('Opening the next shop now.'), tool, part(BASE.slice(0, 829)), tool]), msg('m2', [part(BASE.slice(0, 216), false)])]} streaming pending={false} onRunAgain={noop} />)
    ingestEvents([state(3, 'stopped'), receipt(4)])
    live.rerender(<Messages chatId="c1" messages={[user, msg('m1', [part('Opening the next shop now.'), tool, part(BASE.slice(0, 829)), tool]), msg('m2', [part(BASE.slice(0, 216), false)])]} streaming={false} pending={false} onRunAgain={noop} />)
    const seen = bubbles(live.container)[0]!
    const liveText = seen.textContent, liveMuted = seen.hasAttribute('data-interim')
    cleanup(); resetRunsForTests()
    // saved: the real store's shape of the same turn, read back
    history('stopped', [receipt(20)])
    const { container } = open([user, storedMessage()])
    expect(bubbles(container)[0]!.textContent).toBe(liveText)
    expect(bubbles(container)[0]!.hasAttribute('data-interim')).toBe(liveMuted)
  })

  it('a turn stopped with nothing held shows no model words, as before', () => {
    history('stopped', [receipt(20)])
    const short: UIMessage = { id: 'a1', role: 'assistant', parts: [{ type: 'step-start' }, { type: 'text', text: 'Opening the page.', state: 'done' }], metadata: { runId: 'r1' } } as unknown as UIMessage
    const { container } = open([user, short])
    expect(bubbles(container)).toHaveLength(0)
  })

  it('a finished turn is unchanged: the final text, not muted, with Copy', () => {
    history('done', [receipt(20)])
    const final: UIMessage = { id: 'a1', role: 'assistant', parts: [{ type: 'step-start' }, { type: 'text', text: BASE.slice(0, 500), state: 'done' }], metadata: { runId: 'r1' } } as unknown as UIMessage
    const { container } = open([user, final])
    expect(bubbles(container)[0]!.hasAttribute('data-interim')).toBe(false)
    expect(bubbles(container)[0]!.textContent).toContain('Fernhill Coffee item 1')
    expect(copyButton(container)).toBeTruthy()
  })
})

describe('a finished turn whose store holds two answers of the same run, opened again', () => {
  const pair = (second: string, first = BASE.slice(0, 458)): UIMessage[] => [user,
    { id: 'a0', role: 'assistant', parts: [{ type: 'step-start' }, { type: 'text', text: 'Opening the next shop now.', state: 'done' }, { type: 'tool-set_progress', toolCallId: 'k1', state: 'output-available', input: {}, output: {} }, { type: 'step-start' }, { type: 'text', text: first, state: 'done' }], metadata: { runId: 'r1' } } as unknown as UIMessage,
    { id: 'a1', role: 'assistant', parts: [{ type: 'step-start' }, { type: 'text', text: second, state: 'done' }], metadata: { runId: 'r1' } } as unknown as UIMessage]
  const finished = () => { ingestEvents([state(1, 'running'), readStep(2), state(3, 'done'), receipt(4)]) }
  const openBlock = (c: HTMLElement) => act(() => { ([...c.querySelectorAll<HTMLElement>('.ap-log__toggle')].find(x => !x.classList.contains('ap-subs__head')))!.click() })

  it('both 458 characters, the second slightly different: ONE answer, the final text, Copy takes it, no note (the second repeats the first)', () => {
    finished()
    const second = BASE.slice(0, 458).replace('item 3:', 'item 3,')
    const { container } = open(pair(second))
    expect(bubbles(container)).toHaveLength(1)
    expect(bubbles(container)[0]!.hasAttribute('data-interim')).toBe(false)
    expect(bubbles(container)[0]!.textContent).toContain('item 3,')
    expect(bubbles(container)[0]!.textContent).not.toContain('item 3:')
    expect(copyButton(container)).toBeTruthy()
    openBlock(container)
    expect(container.querySelector('[data-testid="interim-note"]')).toBeNull()
  })

  it('a really different earlier answer is only the quiet note of the opened work block, never a second answer', () => {
    finished()
    const other = 'I could not open the second shop, so the table above is for two of the three shops only; ask me to try that one again later if you need it, and I will take another look at its delivery fees as well.'
    const { container } = open(pair(other))
    expect(bubbles(container)).toHaveLength(1)
    expect(bubbles(container)[0]!.textContent).toContain('I could not open the second shop')
    expect(bubbles(container)[0]!.textContent).not.toContain('Fernhill Coffee item')
    expect(container.querySelector('[data-testid="interim-note"]')).toBeNull() // the block is closed
    openBlock(container)
    expect(container.querySelector('[data-testid="interim-note"]')?.textContent).toContain('Fernhill Coffee item')
    expect(copyButton(container)).toBeTruthy() // Copy: the final text only
  })
})
