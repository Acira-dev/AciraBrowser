// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// agent review (OPEN-1): pin and archive are ONE stored setting ("chats.marks") written by every view of the panel (each window's side panel, each chat page, the All chats view). A view wrote back its own old
// picture of the whole setting, so a view that had read it earlier erased another view's pins and archives, and a toggle decided from a stale picture could do the opposite of what the person pressed.
// Now a toggle changes the view at once (from its own picture), then reads the stored marks, applies the person's INTENT to them (pin this chat, archive this chat), writes, and reads back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcClient } from '../ipc/client'

const KEY = 'chats.marks'
let settings: Record<string, unknown>
let sets: number
let failGets: boolean
const tick = (ms = 0) => new Promise(r => setTimeout(r, ms))

function backend(): IpcClient {
  return {
    available: true,
    invoke: (async (name: string, payload?: { key?: string; value?: unknown }) => {
      if (name === 'settings.get') { await tick(); if (failGets) throw new Error('offline'); return structuredClone(settings[payload!.key!]) }
      if (name === 'settings.set') { await tick(); sets++; settings[payload!.key!] = structuredClone(payload!.value); return { ok: true } }
      return undefined
    }) as unknown as IpcClient['invoke'],
    onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined,
  }
}
/** One more view of the panel: its own copy of the modules, the same stored settings. */
async function aView() {
  vi.resetModules()
  const client = await import('../ipc/client')
  client.setIpcForTests(backend())
  const marks = await import('./marks')
  marks.marksStore.set(() => ({ pinned: [], archived: [] }))
  return marks
}
const stored = () => (settings[KEY] ?? { pinned: [], archived: [] }) as { pinned: string[]; archived: string[] }

beforeEach(() => { settings = {}; sets = 0; failGets = false })
afterEach(async () => { (await import('../ipc/client')).setIpcForTests(undefined) })

describe('pin and archive keep what other views stored', () => {
  it('a view with an old picture pins a chat: the other view\'s pins and archives stay stored', async () => {
    const a = await aView(); const b = await aView() // b never read the setting
    settings[KEY] = { pinned: ['p1'], archived: ['z1', 'z2'] } // a stored them
    b.togglePin('c9')
    await tick(30)
    expect(stored()).toEqual({ pinned: ['p1', 'c9'], archived: ['z1', 'z2'] })
    expect(b.marksStore.get()).toEqual({ pinned: ['p1', 'c9'], archived: ['z1', 'z2'] }) // the view shows the merged result
    void a
  })

  it('the view changes at once, before the stored marks are read', async () => {
    const b = await aView()
    b.togglePin('c1')
    expect(b.marksStore.get().pinned).toEqual(['c1'])
    await tick(30)
  })

  it('the person\'s intent decides, not a flip of whatever is stored: a chat another view already pinned stays pinned when this view (which showed it unpinned) pins it', async () => {
    const b = await aView()
    settings[KEY] = { pinned: ['c1'], archived: [] }
    b.togglePin('c1') // b's picture: not pinned -> the person means "pin"
    await tick(30)
    expect(stored().pinned).toEqual(['c1'])
  })

  it('archiving unpins and keeps the others; unarchiving brings the chat back plain', async () => {
    const b = await aView()
    settings[KEY] = { pinned: ['c1', 'c2'], archived: ['z'] }
    b.toggleArchive('c1')
    await tick(30)
    expect(stored()).toEqual({ pinned: ['c2'], archived: ['z', 'c1'] })
    b.toggleArchive('c1')
    await tick(30)
    expect(stored()).toEqual({ pinned: ['c2'], archived: ['z'] })
  })

  it('a deleted chat leaves no mark behind, also one that only another view had stored', async () => {
    const b = await aView()
    settings[KEY] = { pinned: ['gone', 'keep'], archived: ['gone', 'z'] }
    b.forgetChat('gone') // b's own picture is empty
    await tick(30)
    expect(stored()).toEqual({ pinned: ['keep'], archived: ['z'] })
  })

  it('two presses in a row in one view end in order: pin, then pin again = pinned, then unpinned', async () => {
    const b = await aView()
    b.togglePin('c1'); b.togglePin('c1')
    await tick(60)
    expect(stored().pinned).toEqual([])
    expect(b.marksStore.get().pinned).toEqual([])
  })

  it('two views toggling at the same moment keep both changes', async () => {
    const a = await aView(); const b = await aView()
    a.togglePin('ca'); b.toggleArchive('cb')
    await tick(80)
    expect(stored()).toEqual({ pinned: ['ca'], archived: ['cb'] })
  })

  it('the setting cannot be read (offline): the view\'s own picture is saved, and nothing throws', async () => {
    const b = await aView()
    failGets = true
    b.togglePin('c1')
    await tick(30)
    expect(stored().pinned).toEqual(['c1'])
    expect(b.marksStore.get().pinned).toEqual(['c1'])
  })

  it('what is stored is read again through the same checks: a wrong shape is no marks, and the list keeps its cap', async () => {
    const b = await aView()
    settings[KEY] = { pinned: 'oops', archived: [1, null, '', 'ok'] }
    b.togglePin('c1')
    await tick(30)
    expect(stored()).toEqual({ pinned: ['c1'], archived: ['ok'] })
  })

  it('nothing is written when nothing changes (forgetting a chat that has no mark)', async () => {
    const b = await aView()
    settings[KEY] = { pinned: ['x'], archived: [] }
    b.forgetChat('nobody')
    await tick(30)
    expect(sets).toBe(0)
  })
})
