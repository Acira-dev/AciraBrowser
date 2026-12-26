// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// agent review: the trays of ALL chats are ONE setting ("chats.queue"), written by every view of the panel (a tab's side panel, the other window's side panel, a chat page).
// Each view used to write back its own picture of the whole setting, so a second view that had read it earlier erased the first view's trays, and a chat opened later never got a tray the other view stored.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcClient } from '../ipc/client'

const QUEUE_KEY = 'chats.queue'
let settings: Record<string, unknown>
let sets: number
const tick = (ms = 0) => new Promise(r => setTimeout(r, ms))

function backend(): IpcClient {
  return {
    available: true,
    invoke: (async (name: string, payload?: { key?: string; value?: unknown }) => {
      if (name === 'settings.get') { await tick(); return structuredClone(settings[payload!.key!]) }
      if (name === 'settings.set') { await tick(); sets++; settings[payload!.key!] = structuredClone(payload!.value); return { ok: true } }
      return undefined
    }) as unknown as IpcClient['invoke'],
    onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined,
  }
}

/** One more view of the panel: its own copy of every module (each web view has its own), all talking to the same stored settings. */
async function aView() {
  vi.resetModules()
  const client = await import('../ipc/client')
  client.setIpcForTests(backend())
  const app = await import('./app')
  const queue = await import('./queue')
  queue.resetQueueForTests()
  app.appStore.set(s => ({ ...s, prefs: {} }))
  return { app, queue }
}

beforeEach(() => { settings = {}; sets = 0 })
afterEach(async () => { const client = await import('../ipc/client'); client.setIpcForTests(undefined) })

const saved = () => (settings[QUEUE_KEY] ?? {}) as Record<string, Array<{ id: string; text: string }>>

describe('the stored trays belong to every view, not to the last one that wrote', () => {
  it('a view that read the setting before another view stored a tray does not erase that tray when it stores its own', async () => {
    const a = await aView()
    const b = await aView() // b is the newest instance of the modules; a keeps its own
    // (vi.resetModules gives each view fresh modules; `a` holds the earlier ones)
    await b.queue.restoreQueue('c2') // b reads the stored trays now: there are none
    const offA = a.queue.installQueuePersistence()
    a.app.patchPrefs('c1', { ...a.app.defaultPrefs() })
    a.app.patchPrefs('c1', p => ({ queued: [...p.queued, { id: 'q1', text: 'tray of the first window' }] }))
    await tick(40)
    expect(saved().c1?.map(q => q.id)).toEqual(['q1'])
    const offB = b.queue.installQueuePersistence()
    b.app.patchPrefs('c2', { ...b.app.defaultPrefs() })
    b.app.patchPrefs('c2', p => ({ queued: [...p.queued, { id: 'q2', text: 'tray of the second window' }] }))
    await tick(40)
    expect(saved().c2?.map(q => q.id)).toEqual(['q2'])
    expect(saved().c1?.map(q => q.id)).toEqual(['q1']) // the first window's tray is still stored
    offA(); offB()
  })

  it('two views that store at the same moment keep both trays', async () => {
    const a = await aView()
    const b = await aView()
    await Promise.all([a.queue.restoreQueue('c1'), b.queue.restoreQueue('c2')])
    const offA = a.queue.installQueuePersistence(), offB = b.queue.installQueuePersistence()
    a.app.patchPrefs('c1', { ...a.app.defaultPrefs() }); b.app.patchPrefs('c2', { ...b.app.defaultPrefs() })
    a.app.patchPrefs('c1', p => ({ queued: [...p.queued, { id: 'q1', text: 'one' }] }))
    b.app.patchPrefs('c2', p => ({ queued: [...p.queued, { id: 'q2', text: 'two' }] }))
    await tick(80)
    expect(Object.keys(saved()).sort()).toEqual(['c1', 'c2'])
    offA(); offB()
  })

  it('a chat opened later in a view that started earlier gets the tray another view stored for it', async () => {
    const a = await aView()
    const b = await aView()
    await b.queue.restoreQueue('c9') // b has read the setting once, long ago: it held nothing
    const offA = a.queue.installQueuePersistence()
    a.app.patchPrefs('c1', { ...a.app.defaultPrefs() })
    a.app.patchPrefs('c1', p => ({ queued: [...p.queued, { id: 'q1', text: 'typed while the task worked' }] }))
    await tick(40)
    await b.queue.restoreQueue('c1') // the person opens that chat in the other view
    expect(b.app.prefsOf(b.app.appStore.get(), 'c1').queued.map(q => q.text)).toEqual(['typed while the task worked'])
    offA()
  })

  it('a tray removed in one view is removed from the store without touching the other view\'s trays', async () => {
    const a = await aView()
    const b = await aView()
    await Promise.all([a.queue.restoreQueue('c1'), b.queue.restoreQueue('c2')])
    const offA = a.queue.installQueuePersistence(), offB = b.queue.installQueuePersistence()
    a.app.patchPrefs('c1', { ...a.app.defaultPrefs() }); b.app.patchPrefs('c2', { ...b.app.defaultPrefs() })
    a.app.patchPrefs('c1', p => ({ queued: [...p.queued, { id: 'q1', text: 'one' }] }))
    await tick(60)
    b.app.patchPrefs('c2', p => ({ queued: [...p.queued, { id: 'q2', text: 'two' }] }))
    await tick(60)
    a.app.patchPrefs('c1', { queued: [] }) // the first window's person removes theirs
    await tick(60)
    expect(Object.keys(saved())).toEqual(['c2'])
    expect(saved().c2!.map(q => q.id)).toEqual(['q2'])
    offA(); offB()
  })
})

describe('what is stored reads back the same, so a quiet view writes once', () => {
  it('a message with a selection (whose tab id is not known) is written once, not rewritten by the read-back check', async () => {
    const a = await aView()
    const off = a.queue.installQueuePersistence()
    a.app.patchPrefs('c1', { ...a.app.defaultPrefs() })
    a.app.patchPrefs('c1', p => ({ queued: [...p.queued, { id: 'q1', text: 'about this', selection: { text: 'the quick fox', tabId: null, url: '' } }] }))
    await tick(80)
    expect(sets).toBe(1)
    expect(saved().c1!.map(q => q.id)).toEqual(['q1'])
    off()
  })
})
