// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 E6: the tray above the composer survives a panel reload or a tab switch. It is stored per chat (setting "chats.queue"), comes back when the chat opens,
// and an entry goes only when it is sent or removed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore, defaultPrefs, patchPrefs, prefsOf } from './app'
import { cleanQueues, installQueuePersistence, QUEUE_KEY, resetQueueForTests, restoreQueue } from './queue'

let settings: Record<string, unknown>
let invoke: ReturnType<typeof vi.fn>
const tick = () => new Promise(r => setTimeout(r, 0))
const lastSaved = () => (invoke.mock.calls.filter(c => c[0] === 'settings.set').at(-1)?.[1] as { key: string; value: Record<string, Array<{ id: string; text: string }>> } | undefined)

beforeEach(() => {
  settings = {}
  invoke = vi.fn(async (name: string, payload?: { key?: string; value?: unknown }) => {
    if (name === 'settings.get') return settings[payload!.key!]
    if (name === 'settings.set') { settings[payload!.key!] = payload!.value; return { ok: true } }
    return undefined
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  resetQueueForTests()
  appStore.set(s => ({ ...s, prefs: {} }))
})
afterEach(() => setIpcForTests(undefined))

describe('the queue tray is stored per chat', () => {
  it('a message typed while a task works is stored; Send now (sent) and Remove clear it, nothing else does', async () => {
    const off = installQueuePersistence()
    patchPrefs('c1', { ...defaultPrefs() })
    patchPrefs('c1', p => ({ queued: [...p.queued, { id: 'q1', text: 'also check store C', at: 1 }, { id: 'q2', text: 'and the shipping' }] }))
    await tick()
    expect(lastSaved()!.key).toBe(QUEUE_KEY)
    expect(lastSaved()!.value.c1!.map(q => q.id)).toEqual(['q1', 'q2'])
    // handed over with Send now: it is main's now, never stored
    patchPrefs('c1', p => ({ queued: p.queued.map(q => (q.id === 'q1' ? { ...q, sent: true } : q)) }))
    await tick()
    expect(lastSaved()!.value.c1!.map(q => q.id)).toEqual(['q2'])
    // removed: the chat's entry goes altogether
    patchPrefs('c1', p => ({ queued: p.queued.filter(q => q.id !== 'q2') }))
    await tick()
    expect(lastSaved()!.value.c1).toBeUndefined()
    off()
  })

  it('a reload (a fresh view with an empty store) gets the tray back when the chat opens; nothing is sent by coming back', async () => {
    settings[QUEUE_KEY] = { c1: [{ id: 'q1', text: 'also check store C', at: 5 }] }
    const off = installQueuePersistence()
    patchPrefs('c1', { draft: 'typing' }) // the chat's prefs exist before its tray is restored
    await tick()
    expect(prefsOf(appStore.get(), 'c1').queued).toEqual([])
    expect(invoke.mock.calls.some(c => c[0] === 'settings.set')).toBe(false) // an empty tray not yet restored is not "removed"
    await restoreQueue('c1')
    expect(prefsOf(appStore.get(), 'c1').queued.map(q => q.text)).toEqual(['also check store C'])
    await tick()
    expect(invoke.mock.calls.some(c => c[0] === 'send')).toBe(false)
    expect((settings[QUEUE_KEY] as Record<string, unknown[]>).c1).toHaveLength(1) // still stored until it is sent or removed
    off()
  })

  it('coming back twice does not duplicate a message the view already holds; another chat\'s tray is left alone', async () => {
    settings[QUEUE_KEY] = { c1: [{ id: 'q1', text: 'one' }], c2: [{ id: 'q9', text: 'other chat' }] }
    await restoreQueue('c1')
    await restoreQueue('c1')
    expect(prefsOf(appStore.get(), 'c1').queued).toHaveLength(1)
    expect(prefsOf(appStore.get(), 'c2').queued).toHaveLength(0)
    const off = installQueuePersistence()
    patchPrefs('c1', p => ({ queued: p.queued.filter(q => q.id !== 'q1') }))
    await tick()
    expect(lastSaved()!.value.c2!.map(q => q.id)).toEqual(['q9']) // c2's entry was written back untouched
    expect(lastSaved()!.value.c1).toBeUndefined()
    off()
  })

  it('what comes back from storage is checked: wrong shapes, empty texts and oversize attachments are dropped', () => {
    const big = 'x'.repeat(1_600_000)
    const out = cleanQueues({
      c1: [{ id: 'a', text: 'ok' }, { id: '', text: 'no id' }, { id: 'b', text: '' }, 'junk', { id: 'c', text: 'files', files: [{ id: 'f', name: 'n', mediaType: 'text/plain', size: 3, dataUrl: 'data:text/plain;base64,QQ==' }, { id: 'g', name: 'big', mediaType: 'x/y', size: 1, dataUrl: big }] }],
      c2: 'not a list', '': [{ id: 'z', text: 'no chat' }],
    })
    expect(Object.keys(out)).toEqual(['c1'])
    expect(out.c1!.map(q => q.id)).toEqual(['a', 'c'])
    expect(out.c1![1]!.files).toHaveLength(1)
  })

  it('a message whose attachments are too big for a setting stays in memory only; the text-only ones are stored', async () => {
    const off = installQueuePersistence()
    patchPrefs('c1', { ...defaultPrefs() })
    const huge = { id: 'f', name: 'big.bin', mediaType: 'application/octet-stream', size: 2_000_000, dataUrl: 'd'.repeat(1_700_000) }
    patchPrefs('c1', p => ({ queued: [...p.queued, { id: 'q1', text: 'with a big file', files: [huge] }, { id: 'q2', text: 'plain' }] }))
    await tick()
    expect(lastSaved()!.value.c1!.map(q => q.id)).toEqual(['q2'])
    expect(prefsOf(appStore.get(), 'c1').queued).toHaveLength(2) // both are still in the tray
    off()
  })
})
