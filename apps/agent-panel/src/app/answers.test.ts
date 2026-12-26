// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.10 (architecture review, an earlier pass): an answer the core refused ({ok: false}) settles no card; one it took settles the card of the chat on screen
import { afterEach, describe, expect, it } from 'vitest'
import { createMockBridge } from '../ipc/mock'
import { ipc, setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { installAnswerTracking } from './answers'

afterEach(() => { setIpcForTests(undefined); delete (window as { aciraAgent?: unknown }).aciraAgent })

describe('answer tracking', () => {
  it('a refused answer leaves the card pinned', async () => {
    resetRunsForTests()
    const bridge = createMockBridge({ speed: 1 })
    const plain = bridge.invoke.bind(bridge)
    bridge.invoke = (async (channel: string, payload: unknown) => (channel.endsWith('memory.answer') ? { ok: false, code: 'stale' } : plain(channel, payload))) as typeof bridge.invoke
    window.aciraAgent = bridge
    setIpcForTests(undefined)
    appStore.set(s => ({ ...s, chatId: 'c1' }))
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'run.state', state: 'running' }, { runId: 'r1', chatId: 'c1', seq: 2, at: 2, type: 'memory.proposed', id: 'm1', text: 'a', tainted: false } as never])
    const off = installAnswerTracking()
    await ipc().invoke('memory.answer', { id: 'other', accept: true }).catch(() => undefined)
    expect(runsStore.get().runs.r1!.pendingCards).toHaveLength(1)
    off()
  })
})
