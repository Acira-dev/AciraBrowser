// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.10: 350 ms after a run ends the conversation is replaced by its stored copy (useAgentChat), whose messages carry other ids. The turn was keyed by the person's message id, so React
// dropped it and drew it again: the answer's summary faded in a second time, "Tabs ... used" (it loads its list) was gone for a frame and the answer jumped up and back. The turn keeps its key.
import { cleanup, render } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { resetRunsForTests } from '../state/runs'
import { forgetPlacesForTests, keepTurnKeys, Messages, type Turn } from './Messages'

const msg = (id: string, role: 'user' | 'assistant', text: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }] }) as UIMessage
beforeEach(() => { forgetPlacesForTests(); setRegistryForTests(buildRegistry({})); resetRunsForTests(); setIpcForTests({ invoke: (async () => undefined) as never }) })
afterEach(() => { cleanup(); setRegistryForTests(undefined); setIpcForTests(undefined) })

const view = (chatId: string, messages: UIMessage[]) => <Messages chatId={chatId} messages={messages} streaming={false} onRunAgain={() => undefined} />

describe('the stored copy after a run keeps the turns on screen', () => {
  it('the same conversation with new ids is the same turn element (no remount)', () => {
    const live = [msg('client-u1', 'user', 'Find the braided cables'), msg('client-a1', 'assistant', 'The shop sells three braided cables.')]
    const stored = [msg('store-u1', 'user', 'Find the braided cables'), msg('store-a1', 'assistant', 'The shop sells three braided cables.')]
    const r = render(view('c-keys', live))
    const turn = r.container.querySelector('.ap-turn')
    expect(turn).not.toBeNull()
    r.rerender(view('c-keys', stored))
    expect(r.container.querySelector('.ap-turn')).toBe(turn) // was: a new element
    // and it stays the same through the next renders and a follow-up message
    r.rerender(view('c-keys', [...stored, msg('client-u2', 'user', 'And the price?')]))
    expect(r.container.querySelectorAll('.ap-turn')[0]).toBe(turn)
    expect(r.container.querySelectorAll('.ap-turn')).toHaveLength(2)
  })

  it('other words at the same place are another turn; another chat starts afresh', () => {
    const r = render(view('c-a', [msg('u1', 'user', 'One thing')]))
    const turn = r.container.querySelector('.ap-turn')
    r.rerender(view('c-a', [msg('u9', 'user', 'Something else')]))
    expect(r.container.querySelector('.ap-turn')).not.toBe(turn)
  })

  it('keepTurnKeys: keys follow the turn on screen, never two turns with one key', () => {
    const alias = new Map<string, string>()
    const shown: Turn[] = [{ key: 'a', user: msg('a', 'user', 'x'), assistants: [] }, { key: 'b', user: msg('b', 'user', 'y'), assistants: [] }]
    const next: Turn[] = [{ key: 'A', user: msg('A', 'user', 'x'), assistants: [] }, { key: 'b', user: msg('b', 'user', 'y'), assistants: [] }, { key: 'C', user: msg('C', 'user', 'z'), assistants: [] }]
    expect(keepTurnKeys(next, shown, alias).map(t => t.key)).toEqual(['a', 'b', 'C'])
    expect(keepTurnKeys(next, [], alias).map(t => t.key)).toEqual(['a', 'b', 'C']) // the alias holds on later renders
    // a run's own turn (no message of the person yet) keeps its key when the same run comes back under another key
    expect(keepTurnKeys([{ key: 'm1', assistants: [], runId: 'r1' }], [{ key: 'run-r1', assistants: [], runId: 'r1' }], new Map()).map(t => t.key)).toEqual(['run-r1'])
  })
})
