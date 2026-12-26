// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13c (REAL53, the team's condition): the held interim text may keep its HEIGHT and its old words only while the later text is still being written. The moment that text is complete, exactly the model's
// final text stands there, also when it is shorter or corrects a number, a price or a name of the interim one: a person never reads an outdated interim answer as the result. Stop or an error while the interim text is held:
// it stays visible, quietly, and is never offered as the final answer (no Copy of it).
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UIMessage } from 'ai'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { initialSnapshot } from '../features/account/model'
import { resetGateForTests, setGateSnapshot } from '../features/account/gate'
import { appStore } from '../state/app'
import { finishOnboarding } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { setIpcForTests } from '../ipc/client'
import { forgetPlacesForTests, Messages } from './Messages'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
const step = (seq: number): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'root', tool: 'set_progress', kind: 'meta', profile: HOME, summary: 'Updated the plan', delivery: 'done', outcome: 'ok', timing: { startedAt: 1, endedAt: 2 } } } as unknown as RunEvent)
const receipt = (seq: number): RunEvent => ({ ...b(seq), type: 'receipt', receipt: { durationMs: 10_000, steps: 1, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [HOME], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0 } } as unknown as RunEvent)
const noop = () => undefined
const part = (text: string, done = true) => ({ type: 'text', text, state: done ? 'done' : 'streaming' })
const tool = { type: 'tool-set_progress', toolCallId: 'x1', state: 'output-available', input: {}, output: {} }
const msg = (id: string, parts: unknown[]): UIMessage => ({ id, role: 'assistant', parts, metadata: { runId: 'r1' } }) as unknown as UIMessage
const user: UIMessage = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Compare the shops' }] } as UIMessage

const lines = (n: number, price: string) => ['Here is what each shop sells it for:', ...Array.from({ length: n }, (_, i) => `${i + 1}. Fernhill Coffee item ${i + 1} costs ${price} dollars with free delivery`)].join('\n')
const INTERIM = lines(6, '12.99')

beforeEach(() => {
  resetRunsForTests(); resetGateForTests(); setGateSnapshot(initialSnapshot(), false)
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: (async () => ({ ok: true })) as never, onShell: (() => () => undefined) as never } as never)
  appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', surface: 'side', tabs: [] }))
  finishOnboarding(); forgetPlacesForTests()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); resetGateForTests(); setIpcForTests(undefined); setRegistryForTests(undefined) })

const view = () => render(<Messages chatId="c1" messages={[user]} streaming pending={false} onRunAgain={noop} />)
const draw = (r: ReturnType<typeof view>, messages: UIMessage[], streaming = true) => r.rerender(<Messages chatId="c1" messages={messages} streaming={streaming} pending={false} onRunAgain={noop} />)
const bubbles = (c: HTMLElement) => [...c.querySelectorAll('.ap-bubble--agent')]
const copyButton = (c: HTMLElement) => [...c.querySelectorAll('.at-msg-action')].find(x => x.getAttribute('aria-label') === 'Copy answer') // 17 Dec: the answer's Copy is an icon named for a screen reader
const answerMd = (c: HTMLElement) => [...c.querySelectorAll('.ap-bubble--agent .ap-md')].at(-1) as HTMLElement | undefined

/** the run has written the interim list, a step landed, and the second turn begins another message */
function heldInterim() {
  ingestEvents([state(1, 'running')])
  const r = view()
  draw(r, [user, msg('m1', [part('I will check the shops.'), tool, part(INTERIM)])])
  ingestEvents([step(2)])
  draw(r, [user, msg('m1', [part('I will check the shops.'), tool, part(INTERIM), tool])])
  return { r, node: answerMd(r.container)! }
}

describe('the final text stands exactly, the moment it is complete', () => {
  it('interim list of 6 with price A, final list of 4 with price B: height and old words held while it is written, then only the final, no trace of A', () => {
    const { r, node } = heldInterim()
    const FINAL = lines(4, '13.49')
    const m1 = msg('m1', [part('I will check the shops.'), tool, part(INTERIM), tool])
    draw(r, [user, m1, msg('m2', [part(FINAL.slice(0, 90), false)])])
    expect(answerMd(r.container)).toBe(node)
    expect(node.textContent).toContain('item 6 costs 12.99') // still being written: the interim words and their height stay
    draw(r, [user, m1, msg('m2', [part(FINAL, true)])]) // complete (the run is still open: the model's turn is over, the run has not ended)
    expect(answerMd(r.container)).toBe(node)
    expect(node.textContent).toContain('item 4 costs 13.49')
    expect(node.textContent).not.toContain('12.99')
    expect(node.textContent).not.toContain('item 5')
    ingestEvents([state(3, 'done')])
    draw(r, [user, m1, msg('m2', [part(FINAL, true)])], false)
    expect(answerMd(r.container)).toBe(node)
    expect(node.textContent).not.toContain('12.99') // the finished turn: no trace of the interim price
    expect(node.textContent).toContain('13.49')
    expect(bubbles(r.container)).toHaveLength(1)
  })

  it('a final that only corrects one digit: the corrected text replaces the old one when it is complete', () => {
    const { r, node } = heldInterim()
    const FINAL = INTERIM.replace('item 3 costs 12.99', 'item 3 costs 12.89')
    const m1 = msg('m1', [part('I will check the shops.'), tool, part(INTERIM), tool])
    draw(r, [user, m1, msg('m2', [part(FINAL, false)])])
    expect(node.textContent).toContain('item 3 costs 12.99') // written, not complete yet
    draw(r, [user, m1, msg('m2', [part(FINAL, true)])])
    expect(answerMd(r.container)).toBe(node)
    expect(node.textContent).toContain('item 3 costs 12.89')
    expect(node.textContent).not.toContain('item 3 costs 12.99')
    ingestEvents([state(3, 'done')])
    draw(r, [user, m1, msg('m2', [part(FINAL, true)])], false)
    expect(node.textContent).toContain('item 3 costs 12.89')
    expect(node.textContent).not.toContain('item 3 costs 12.99')
  })

  it('the finished turn shows the final text only, and Copy offers the same words', () => {
    const { r } = heldInterim()
    const FINAL = lines(4, '13.49')
    ingestEvents([state(3, 'done'), receipt(4)])
    draw(r, [user, msg('m1', [part('I will check the shops.'), tool, part(INTERIM), tool]), msg('m2', [part(FINAL, true)])], false)
    const shown = answerMd(r.container)!.textContent!
    expect(shown).toContain('13.49')
    expect(shown).not.toContain('12.99')
    // the footer's Copy is offered, for the words that are seen
    expect(copyButton(r.container)).toBeTruthy()
    expect(r.container.querySelector('.ap-bubble--agent')!.textContent).toBe(shown)
  })
})

describe('Stop and an error while the interim text is held', () => {
  it('Stop in the middle of the second text: the interim list stays visible, quietly, and is not offered as the final answer', () => {
    const { r, node } = heldInterim()
    const m1 = msg('m1', [part('I will check the shops.'), tool, part(INTERIM), tool])
    draw(r, [user, m1, msg('m2', [part(lines(4, '13.49').slice(0, 80), false)])])
    ingestEvents([state(3, 'stopped'), receipt(4)])
    draw(r, [user, m1, msg('m2', [part(lines(4, '13.49').slice(0, 80), false)])], false)
    expect(answerMd(r.container)).toBe(node) // not removed
    expect(node.textContent).toContain('item 6 costs 12.99')
    expect(bubbles(r.container)[0]!.hasAttribute('data-interim')).toBe(true) // marked: this is not the answer
    expect(copyButton(r.container)).toBeUndefined() // no Copy of words that are not the answer
  })

  it('an error while it is held: the interim list stays visible and marked', () => {
    const { r, node } = heldInterim()
    ingestEvents([state(3, 'error'), receipt(4)])
    draw(r, [user, msg('m1', [part('I will check the shops.'), tool, part(INTERIM), tool])], false)
    expect(answerMd(r.container)).toBe(node)
    expect(bubbles(r.container)[0]!.hasAttribute('data-interim')).toBe(true)
    expect(copyButton(r.container)).toBeUndefined()
  })

  it('a run that stopped with nothing held shows no model words, as before', () => {
    ingestEvents([state(1, 'running')])
    const r = view()
    draw(r, [user, msg('m1', [part('Opening the page.')])])
    ingestEvents([state(2, 'stopped')])
    draw(r, [user, msg('m1', [part('Opening the page.')])], false)
    expect(bubbles(r.container)).toHaveLength(0)
  })
})
