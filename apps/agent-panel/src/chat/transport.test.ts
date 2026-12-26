// SPDX-License-Identifier: AGPL-3.0-only
import type { UIMessage, UIMessageChunk } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunEvent, RunState } from '@contracts'
import type { IpcClient } from '../ipc/client'
import type { ChunkEnvelope } from '../ipc/types'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { ChunkRouter, IpcChatTransport } from './transport'

function fakeIpc(invoke: (name: string, payload?: unknown) => unknown): IpcClient & { calls: Array<[string, unknown]> } {
  const calls: Array<[string, unknown]> = []
  return {
    calls,
    available: true,
    invoke: (async (name: string, payload?: unknown) => { calls.push([name, payload]); return invoke(name, payload) }) as IpcClient['invoke'],
    onChunk: () => () => undefined,
    onEvent: () => () => undefined,
    onShell: () => () => undefined,
  }
}

const env = (runId: string, seq: number, chunk: UIMessageChunk): ChunkEnvelope => ({ chatId: 'c1', runId, seq, chunk })
const text = (id: string, delta: string): UIMessageChunk => ({ type: 'text-delta', id, delta }) as UIMessageChunk
const userMsg = (t: string): UIMessage => ({ id: 'u1', role: 'user', parts: [{ type: 'text', text: t }] }) as UIMessage

async function drain(stream: ReadableStream<UIMessageChunk>): Promise<UIMessageChunk[]> {
  const out: UIMessageChunk[] = []
  const reader = stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return out
    out.push(value)
  }
}

const stateEvent = (runId: string, seq: number, state: RunState): RunEvent =>
  ({ type: 'run.state', runId, chatId: 'c1', seq, at: Date.now(), state }) as RunEvent

beforeEach(() => resetRunsForTests())
/** The run ends: the stream closes shortly after (grace for trailing chunks). */
const endRun = (runId: string) => ingestEvents([stateEvent(runId, 1, 'running'), stateEvent(runId, 2, 'done')])
afterEach(() => vi.useRealTimers())

describe('IpcChatTransport', () => {
  it('sends over IPC and assembles the run stream, adding the runId to the start chunk metadata', async () => {
    const router = new ChunkRouter()
    const ipc = fakeIpc(() => ({ chatId: 'c1', runId: 'r1' }))
    const t = new IpcChatTransport({ ipc, router, getSendContext: () => ({ posture: 'ask_first', providerId: 'p1', attachments: [{ tabId: 't1', allowActions: true }] }) })
    const stream = await t.sendMessages({ trigger: 'submit-message', chatId: 'c1', messageId: undefined, messages: [userMsg('Order coffee')], abortSignal: undefined })
    expect(ipc.calls[0]).toEqual(['send', { chatId: 'c1', text: 'Order coffee', posture: 'ask_first', providerId: 'p1', attachments: [{ tabId: 't1', allowActions: true }] }])
    router.push(env('r1', 1, { type: 'start', messageId: 'm1' } as UIMessageChunk))
    router.push(env('r1', 2, { type: 'text-start', id: 'a' } as UIMessageChunk))
    router.push(env('r1', 3, text('a', 'Hel')))
    router.push(env('r1', 4, text('a', 'lo')))
    router.push(env('r1', 5, { type: 'finish' } as UIMessageChunk))
    endRun('r1')
    const chunks = await drain(stream)
    expect(chunks.map(c => c.type)).toEqual(['start', 'text-start', 'text-delta', 'text-delta', 'finish'])
    expect((chunks[0] as { messageMetadata?: { runId?: string } }).messageMetadata?.runId).toBe('r1')
    expect(runsStore.get().runByMessage.m1).toBe('r1')
  })

  it('keeps chunks that arrive before the stream is attached and drops duplicates', async () => {
    const router = new ChunkRouter()
    router.push(env('r2', 1, { type: 'start', messageId: 'm2' } as UIMessageChunk))
    router.push(env('r2', 2, text('a', 'x')))
    router.push(env('r2', 2, text('a', 'x'))) // duplicate seq
    const ipc = fakeIpc(() => ({ chatId: 'c1', runId: 'r2' }))
    const t = new IpcChatTransport({ ipc, router, getSendContext: () => ({ posture: 'ask_first' }) })
    const stream = await t.sendMessages({ trigger: 'submit-message', chatId: 'c1', messageId: undefined, messages: [userMsg('hi')], abortSignal: undefined })
    router.push(env('r2', 3, { type: 'finish' } as UIMessageChunk))
    endRun('r2')
    const chunks = await drain(stream)
    expect(chunks.map(c => c.type)).toEqual(['start', 'text-delta', 'finish'])
  })

  it('reconnects by seq: seeds the buffered chunks of the active run and replays from the first chunk', async () => {
    const router = new ChunkRouter()
    const buffered = [env('r3', 1, { type: 'start', messageId: 'm3' } as UIMessageChunk), env('r3', 2, text('a', 'part'))]
    const ipc = fakeIpc(() => ({ activeRunId: 'r3', buffered, messages: [], events: [], chat: {} }))
    const t = new IpcChatTransport({ ipc, router, getSendContext: () => ({ posture: 'ask_first' }) })
    expect(t.resumeStreamIsReplay).toBe(true)
    const stream = await t.reconnectToStream({ chatId: 'c1' })
    expect(stream).not.toBeNull()
    router.push(env('r3', 3, text('a', 'ial')))
    router.push(env('r3', 4, { type: 'finish' } as UIMessageChunk))
    endRun('r3')
    const chunks = await drain(stream!)
    expect(chunks.map(c => c.type)).toEqual(['start', 'text-delta', 'text-delta', 'finish'])
  })

  it('returns null when no run is active', async () => {
    const t = new IpcChatTransport({ ipc: fakeIpc(() => ({ messages: [], events: [], chat: {} })), router: new ChunkRouter(), getSendContext: () => ({ posture: 'ask_first' }) })
    expect(await t.reconnectToStream({ chatId: 'c1' })).toBeNull()
  })

  it('an aborted signal ends the local stream but never stops the run (Stop is an explicit user action)', async () => {
    const router = new ChunkRouter()
    const ipc = fakeIpc(() => ({ chatId: 'c1', runId: 'r4' }))
    const ac = new AbortController()
    const t = new IpcChatTransport({ ipc, router, getSendContext: () => ({ posture: 'ask_first' }) })
    const stream = await t.sendMessages({ trigger: 'submit-message', chatId: 'c1', messageId: undefined, messages: [userMsg('x')], abortSignal: ac.signal })
    router.push(env('r4', 1, { type: 'start', messageId: 'm4' } as UIMessageChunk))
    ac.abort()
    const chunks = await drain(stream)
    expect(chunks.at(-1)?.type).toBe('abort')
    expect(ipc.calls.map(c => c[0])).toEqual(['send'])
  })

  it('keeps the stream open across a finish chunk while the run lives (a queued message starts another turn)', async () => {
    const router = new ChunkRouter()
    const t = new IpcChatTransport({ ipc: fakeIpc(() => ({ chatId: 'c1', runId: 'r6' })), router, getSendContext: () => ({ posture: 'ask_first' }) })
    const stream = await t.sendMessages({ trigger: 'submit-message', chatId: 'c1', messageId: undefined, messages: [userMsg('x')], abortSignal: undefined })
    const done = drain(stream)
    router.push(env('r6', 1, { type: 'start', messageId: 'm6' } as UIMessageChunk))
    router.push(env('r6', 2, { type: 'finish' } as UIMessageChunk))
    ingestEvents([stateEvent('r6', 1, 'running')])
    await new Promise(r => setTimeout(r, 600))
    router.push(env('r6', 3, { type: 'start', messageId: 'm7' } as UIMessageChunk))
    router.push(env('r6', 4, { type: 'finish' } as UIMessageChunk))
    ingestEvents([stateEvent('r6', 2, 'done')])
    expect((await done).map(c => c.type)).toEqual(['start', 'finish', 'start', 'finish'])
  })

  it('closes the stream when the run reaches a terminal state without a finish chunk', async () => {
    vi.useFakeTimers()
    const router = new ChunkRouter()
    const ipc = fakeIpc(() => ({ chatId: 'c1', runId: 'r5' }))
    const t = new IpcChatTransport({ ipc, router, getSendContext: () => ({ posture: 'ask_first' }) })
    const stream = await t.sendMessages({ trigger: 'submit-message', chatId: 'c1', messageId: undefined, messages: [userMsg('x')], abortSignal: undefined })
    const done = drain(stream)
    router.push(env('r5', 1, { type: 'start', messageId: 'm5' } as UIMessageChunk))
    ingestEvents([stateEvent('r5', 1, 'running'), stateEvent('r5', 2, 'stopped')])
    await vi.advanceTimersByTimeAsync(500)
    const chunks = await done
    expect(chunks.map(c => c.type)).toEqual(['start', 'abort'])
  })
})
