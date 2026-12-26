// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13c REAL53 (live63, real AI, 320 px, three helpers): the answer vanished (-194 px) when the model's next tool step landed after its list, and was written again from 24 px; the same words were drawn as another element at the
// message boundary and at the end. Decision (the team): a text the person has started to read never disappears; a later text that repeats or continues it takes its place in the SAME node and never shrinks it; a really different
// one waits for the end of the run; one answer node from the first word to the finished turn (moving from above the work block to below it does not draw it again).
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
const noop = () => undefined
const part = (text: string, done = true) => ({ type: 'text', text, state: done ? 'done' : 'streaming' })
const tool = { type: 'tool-set_progress', toolCallId: 'x1', state: 'output-available', input: {}, output: {} }
const msg = (id: string, parts: unknown[]): UIMessage => ({ id, role: 'assistant', parts, metadata: { runId: 'r1' } }) as unknown as UIMessage
const user: UIMessage = { id: 'u1', role: 'user', parts: [part('Compare the shops')] } as UIMessage

const LIST = 'Here is what each shop sells it for:\n\n' + Array.from({ length: 8 }, (_, i) => `${i + 1}. Fernhill Coffee item ${i + 1}, free delivery over twenty dollars`).join('\n')
const NARRATION = 'I will check the three shops.'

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
const bubbles = (c: HTMLElement) => [...c.querySelectorAll('.ap-bubble--agent')]
const answerMd = (c: HTMLElement) => [...c.querySelectorAll('.ap-bubble--agent .ap-md')].at(-1) as HTMLElement | undefined
const draw = (r: ReturnType<typeof view>, messages: UIMessage[], streaming = true) => r.rerender(<Messages chatId="c1" messages={messages} streaming={streaming} pending={false} onRunAgain={noop} />)

describe('an answer the person has started to read does not disappear', () => {
  it('the list stays when the next tool step lands, a repeat of it takes its place in the same node and never shrinks it, a longer one continues it', () => {
    ingestEvents([state(1, 'running')])
    const r = view()
    draw(r, [user, msg('m1', [part(NARRATION), tool, part(LIST)])])
    const node = answerMd(r.container)!
    expect(node.textContent).toContain('Fernhill Coffee item 8')
    ingestEvents([step(2)]) // the model's next tool step lands after its list
    draw(r, [user, msg('m1', [part(NARRATION), tool, part(LIST), tool])])
    expect(answerMd(r.container)).toBe(node)
    expect(node.textContent).toContain('Fernhill Coffee item 8') // still there, in full
    // the second turn of the run begins (another message) and writes the same list again, word by word
    for (const n of [12, 40, LIST.length - 1]) {
      draw(r, [user, msg('m1', [part(NARRATION), tool, part(LIST), tool]), msg('m2', [part(LIST.slice(0, n), false)])])
      expect(answerMd(r.container)).toBe(node)
      expect(node.textContent).toContain('Fernhill Coffee item 8') // never shorter than what was read
    }
    draw(r, [user, msg('m1', [part(NARRATION), tool, part(LIST), tool]), msg('m2', [part(LIST + '\n\nThe cheapest is Fernhill.')])])
    expect(answerMd(r.container)).toBe(node)
    expect(node.textContent).toContain('The cheapest is Fernhill')
    expect(bubbles(r.container)).toHaveLength(1) // one answer bubble, never a second one
  })
  // 22 Dec 2026 (the drawing): a finished answer stands above the one line of everything it did, as it did while the run worked: nothing changes sides
  it('the run ends: the same node stays where it is above the work block (it is not drawn again), and holds the final text only', () => {
    ingestEvents([state(1, 'running')])
    const r = view()
    const all = [user, msg('m1', [part(NARRATION), tool, part(LIST), tool]), msg('m2', [part(LIST + '\n\nThe cheapest is Fernhill.')])]
    draw(r, [user, msg('m1', [part(NARRATION), tool, part(LIST), tool])])
    ingestEvents([step(2)])
    draw(r, all)
    const node = answerMd(r.container)!
    expect(r.container.querySelector('.ap-run ~ .ap-bubble--agent')).toBeNull() // while it works the answer stands above the block
    ingestEvents([state(3, 'done')])
    draw(r, all, false)
    expect(answerMd(r.container)).toBe(node)
    expect(r.container.querySelector('.ap-run ~ .ap-bubble--agent')).toBeNull() // still above it
    expect(node.textContent).toContain('The cheapest is Fernhill')
    expect(node.textContent).not.toContain('I will check') // the opening words are not part of the answer
  })
  it('a really different later text waits for the end of the run: the earlier one stays where it is while the run works', () => {
    ingestEvents([state(1, 'running')])
    const r = view()
    draw(r, [user, msg('m1', [part(NARRATION), tool, part(LIST), tool])])
    ingestEvents([step(2)])
    const node = answerMd(r.container)!
    const other = 'I could not open the second shop, so the table above is for two of the three shops only; ask me to try that one again later if you need it.'
    draw(r, [user, msg('m1', [part(NARRATION), tool, part(LIST), tool]), msg('m2', [part(other)])])
    expect(answerMd(r.container)).toBe(node)
    expect(node.textContent).toContain('Fernhill Coffee item 8')
    expect(node.textContent).not.toContain('could not open')
    ingestEvents([state(3, 'done')])
    draw(r, [user, msg('m1', [part(NARRATION), tool, part(LIST), tool]), msg('m2', [part(other)])], false)
    expect(answerMd(r.container)).toBe(node)
    expect(node.textContent).toContain('could not open') // the finished turn shows the final text only
  })
  it('a short narration followed by a step still makes way for the live line (as before)', () => {
    ingestEvents([state(1, 'running')])
    const r = view()
    draw(r, [user, msg('m1', [part(NARRATION)])])
    draw(r, [user, msg('m1', [part(NARRATION), tool, part('Opening the second shop.')])])
    ingestEvents([step(2)])
    draw(r, [user, msg('m1', [part(NARRATION), tool, part('Opening the second shop.'), tool])])
    expect(bubbles(r.container)).toHaveLength(1) // only the kept first words
    expect(bubbles(r.container)[0]!.textContent).toContain('I will check the three shops.')
    expect(bubbles(r.container)[0]!.textContent).not.toContain('Opening the second shop')
  })
})
