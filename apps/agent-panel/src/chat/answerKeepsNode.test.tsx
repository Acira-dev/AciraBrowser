// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13c (REAL51, the real-AI tester on live62): the answer being written vanished and was written again, 3 s before the end of the task. The chat replaces a message's id when the run's second turn starts in the same stream (and
// again when the saved messages arrive); the words' keys held that id, so the answer was drawn again from its first word and the narration kept at the top was dropped. The words are named by their place in the turn.
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UIMessage } from 'ai'
import type { RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { initialSnapshot } from '../features/account/model'
import { resetGateForTests, setGateSnapshot } from '../features/account/gate'
import { appStore } from '../state/app'
import { finishOnboarding } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { setIpcForTests } from '../ipc/client'
import { forgetPlacesForTests, Messages } from './Messages'

const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
const msg = (id: string, role: 'user' | 'assistant', texts: string[], runId?: string): UIMessage => ({ id, role, parts: texts.map(text => ({ type: 'text', text })), ...(runId ? { metadata: { runId } } : {}) }) as UIMessage
const noop = () => undefined

beforeEach(() => {
  resetRunsForTests(); resetGateForTests(); setGateSnapshot(initialSnapshot(), false)
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: (async () => ({ ok: true })) as never, onShell: (() => () => undefined) as never } as never)
  appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', surface: 'side' }))
  finishOnboarding(); forgetPlacesForTests()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); resetGateForTests(); setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('an answer keeps its place in the page when its message gets another id', () => {
  it('while the answer is written (the second turn of the run starts in the same stream): the same node, not drawn again', () => {
    ingestEvents([state(1, 'running')])
    const first = [msg('u1', 'user', ['Compare the shops']), msg('m_turn1', 'assistant', ['All three shops sell it. Three helpers can check them.'], 'r1')]
    const { container, rerender } = render(<Messages chatId="c1" messages={first} streaming pending={false} onRunAgain={noop} />)
    const node = container.querySelector('.ap-bubble--agent .ap-md')
    expect(node).toBeTruthy()
    rerender(<Messages chatId="c1" messages={[first[0]!, msg('m_turn2', 'assistant', ['All three shops sell it. Three helpers can check them.', 'Fernhill is the cheapest.'], 'r1')]} streaming pending={false} onRunAgain={noop} />)
    expect(container.querySelector('.ap-bubble--agent .ap-md')).toBe(node)
  })
  it('at the end (the saved messages arrive with their own ids): the same node', () => {
    ingestEvents([state(1, 'running'), state(2, 'done')])
    const streamed = [msg('u1', 'user', ['Compare the shops']), msg('tmp_a', 'assistant', ['Fernhill is the cheapest.'], 'r1')]
    const { container, rerender } = render(<Messages chatId="c1" messages={streamed} streaming={false} pending={false} onRunAgain={noop} />)
    const node = container.querySelector('.ap-bubble--agent .ap-md')
    expect(node).toBeTruthy()
    rerender(<Messages chatId="c1" messages={[msg('u1', 'user', ['Compare the shops']), msg('msg_saved', 'assistant', ['Fernhill is the cheapest.'], 'r1')]} streaming={false} pending={false} onRunAgain={noop} />)
    expect(container.querySelector('.ap-bubble--agent .ap-md')).toBe(node)
  })
})
