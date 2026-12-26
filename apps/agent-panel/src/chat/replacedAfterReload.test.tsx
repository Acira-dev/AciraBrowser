// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PENCIL3 (history mark): after a reload the panel has no memory of the edit, but the core's own mark on the old message says it: the old turn is still ONE quiet line, and the message that stands after it is the edited one.
// An old turn without the mark is drawn as it always was (nothing is hidden on a guess).
import { cleanup, render, screen } from '@testing-library/react'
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

const ev = (runId: string, seq: number, s: string): RunEvent => ({ runId, chatId: 'c1', seq, at: 1000 + seq * 1000, type: 'run.state', state: s } as RunEvent)
const msg = (id: string, role: 'user' | 'assistant', text: string, meta: Record<string, unknown>): UIMessage => ({ id, role, parts: [{ type: 'text', text }], metadata: meta }) as UIMessage
const noop = () => undefined

beforeEach(() => {
  resetRunsForTests(); resetGateForTests(); setGateSnapshot(initialSnapshot(), false)
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: (async () => ({ ok: true })) as never, onShell: (() => () => undefined) as never } as never)
  appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', surface: 'side' }))
  finishOnboarding(); forgetPlacesForTests()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  ingestEvents([ev('r1', 1, 'running'), ev('r1', 2, 'stopped'), ev('r2', 1, 'running'), ev('r2', 2, 'done')])
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); resetGateForTests(); setIpcForTests(undefined); setRegistryForTests(undefined) })

const turns = (oldMeta: Record<string, unknown>): UIMessage[] => [
  msg('u1', 'user', 'Order my usual coffee from the shop', { runId: 'r1', ...oldMeta }),
  msg('u2', 'user', 'Order my usual tea from the shop', { runId: 'r2' }),
  msg('a2', 'assistant', 'Done: one tea.', { runId: 'r2' }),
]

describe('PENCIL3: the old turn after a reload', () => {
  it('with the core\'s mark: ONE quiet line, no old message; the edited message stands', () => {
    const { container } = render(<Messages chatId="c1" messages={turns({ replacedBy: true })} streaming={false} pending={false} onRunAgain={noop} />)
    expect(screen.getByTestId('edited-divider')).toHaveTextContent('You changed this task before it started.')
    const bubbles = [...container.querySelectorAll('.ap-bubble--user')].map(b => b.textContent ?? '')
    expect(bubbles.some(t => t.includes('coffee'))).toBe(false)
    expect(bubbles.some(t => t.includes('tea'))).toBe(true)
  })
  it('without the mark: drawn as it always was', () => {
    render(<Messages chatId="c1" messages={turns({})} streaming={false} pending={false} onRunAgain={noop} />)
    expect(screen.queryByTestId('edited-divider')).toBeNull()
  })
})
